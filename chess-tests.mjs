// Behaviour tests: boots chess_game (2).html in jsdom and exercises the real
// engine functions, so the checks fail on broken behaviour and not just on syntax.
// Run locally with:  npm install jsdom@25 --no-save --no-package-lock && node ci/chess-tests.mjs
import { readFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const GAME_FILE = 'chess_game (2).html';
const OUT_DIR = 'test-results';

const lines = [];
let failed = 0;
let passed = 0;
const pass = (name, extra = '') => { passed += 1; lines.push(`PASS  ${name}${extra ? ` (${extra})` : ''}`); };
const fail = (name, extra = '') => { failed += 1; lines.push(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); };
const oneLine = (v) => String(v).replace(/\s+/g, ' ').slice(0, 300);

const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} did not finish within ${ms}ms`)), ms)),
  ]);

// ---------------------------------------------------------------- boot the page
const pageErrors = [];
let win = null;

try {
  const html = readFileSync(GAME_FILE, 'utf8');
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => pageErrors.push(err && err.message ? err.message : String(err)));

  const dom = new JSDOM(html, {
    url: 'https://chess.local/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      // Stubs for APIs jsdom does not implement. None of them affect game rules.
      const noop = () => {};
      window.matchMedia = window.matchMedia || ((query) => ({
        matches: false, media: query, onchange: null,
        addListener: noop, removeListener: noop,
        addEventListener: noop, removeEventListener: noop,
        dispatchEvent: () => false,
      }));
      window.scrollTo = noop;
      window.alert = noop;
      window.confirm = () => true;
      window.HTMLMediaElement.prototype.play = () => Promise.resolve();
      window.HTMLMediaElement.prototype.pause = noop;
      window.HTMLMediaElement.prototype.load = noop;
    },
  });

  win = dom.window;
  await withTimeout(
    new Promise((resolve) => {
      if (win.document.readyState === 'complete') return resolve();
      win.addEventListener('load', resolve);
    }),
    15000,
    'page load'
  );
  await new Promise((r) => setTimeout(r, 400)); // let window.onload settle
  pass('page boots without throwing');
} catch (err) {
  fail('page boots without throwing', oneLine(err.message));
}

if (win) {
  const evalInPage = (code) => win.eval(code);

  if (pageErrors.length) fail('no uncaught page errors', oneLine(pageErrors.slice(0, 3).join(' | ')));
  else pass('no uncaught page errors');

  // ------------------------------------------------------- the version badge
  try {
    const badge = win.document.getElementById('patch-version');
    const text = badge ? badge.textContent.trim() : '(missing badge)';
    if (/^v\d+\.\d+\.\d+$/.test(text)) pass('version badge rendered', text);
    else fail('version badge rendered', `got "${text}"`);
  } catch (err) {
    fail('version badge rendered', oneLine(err.message));
  }

  // ------------------------------------------------- engine is actually loaded
  try {
    const loaded = evalInPage(`({
      legal: typeof getLegalMoves,
      evalFn: typeof evaluateBoard,
      minimax: typeof minimax,
      greedy: typeof executeBotAbilitiesGreedy,
      pieces: typeof board !== 'undefined' ? board.flat().filter(Boolean).length : -1
    })`);
    if (loaded.legal === 'function' && loaded.evalFn === 'function' && loaded.minimax === 'function') {
      pass('engine functions present', `${loaded.pieces} pieces on the live board`);
    } else {
      fail('engine functions present', JSON.stringify(loaded));
    }
  } catch (err) {
    fail('engine functions present', oneLine(err.message));
  }

  // ------------------------------------------------ Levy registration (v1.2+)
  try {
    const levy = evalInPage(`({
      rating: String(BOTS.levy && BOTS.levy.rating),
      desc: BOTS.levy && BOTS.levy.desc,
      allAbilities: !!(BOTS.levy && BOTS.levy.allAbilities),
      queenAbilities: getQueenAbilityList('w').length,
      options: Array.from(document.querySelectorAll('option')).map(o => o.textContent).join('|')
    })`);
    if (levy.rating === '∞' && levy.allAbilities && levy.queenAbilities === 3
        && /Levy Rozman/.test(levy.options) && /grandmaster hunter/i.test(levy.desc || '')) {
      pass('Levy Rozman registered', `rating ${levy.rating}, ${levy.queenAbilities} ultimates, in the dropdown`);
    } else {
      fail('Levy Rozman registered', oneLine(JSON.stringify(levy)));
    }
  } catch (err) {
    fail('Levy Rozman registered', oneLine(err.message));
  }

  // ---------------------------------------------------------------------------
  // THE BUG: a bot in check that has an attacked rook used to spend its turn on
  // Fortify (a no-op) instead of answering the check.
  // Position: white Ke1 checked by the black rook on e8, white Ra1 attacked by a
  // black rook on a3 - exactly the shape that used to trigger Fortify.
  // ---------------------------------------------------------------------------
  const inCheckPosition = `
    const P = (type, color, uid) => ({ type, color, uid, cd: 0, disabled: 0, fortified: 0 });
    const makePosition = () => {
      const b = Array.from({ length: 8 }, () => Array(8).fill(null));
      b[0][4] = P('k', 'w', 1);   // White king, e1
      b[0][0] = P('r', 'w', 2);   // White rook, a1 (attacked)
      b[7][4] = P('r', 'b', 3);   // Black rook, e8 (gives check)
      b[5][0] = P('r', 'b', 4);   // Black rook, a3 (attacks the a1 rook)
      b[7][7] = P('k', 'b', 5);   // Black king, h8
      return b;
    };
  `;

  try {
    const probe = evalInPage(`(() => {
      ${inCheckPosition}
      const b = makePosition();
      return {
        inCheck: isKingInCheck(b, 'w'),
        rookAttacked: isSquareAttacked(b, 0, 0, 'b'),
        abilities: getAbilityActions(b, 'w', makeSearchUsage()).map(a => a.ability),
        legalMoves: getLegalMoves(b, 'w', true).length
      };
    })()`);

    if (!probe.inCheck) {
      fail('ability search refuses no-op abilities while in check', 'test position invalid: white is not in check');
    } else if (!probe.rookAttacked) {
      fail('ability search refuses no-op abilities while in check', 'test position invalid: the a1 rook is not attacked');
    } else {
      const forbidden = ['fortify', 'mahoraga', 'shrine', 'hollow', 'reinforce'];
      const offered = probe.abilities.filter((a) => forbidden.includes(a));
      if (offered.length === 0) {
        pass('ability search refuses no-op abilities while in check',
          `${probe.legalMoves} legal replies, abilities offered: [${probe.abilities.join(', ') || 'none'}]`);
      } else {
        fail('ability search refuses no-op abilities while in check', `offered ${offered.join(', ')}`);
      }
    }
  } catch (err) {
    fail('ability search refuses no-op abilities while in check', oneLine(err.message));
  }

  // ------------------------------------------------- the greedy bot, in check
  try {
    const greedy = await withTimeout(
      evalInPage(`(async () => {
        ${inCheckPosition}
        const fresh = makePosition();
        for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) board[r][c] = fresh[r][c];
        turn = 'w'; botDifficulty = 'levy'; gameOver = false; isThinking = false;
        const acted = await executeBotAbilitiesGreedy();
        return { acted, stillInCheck: isKingInCheck(board, 'w'), boardChanged: board.flat().filter(Boolean).length };
      })()`),
      20000,
      'executeBotAbilitiesGreedy'
    );

    if (greedy.acted === false) {
      pass('bot does not spend a check on an ability', 'greedy declined and left the move search to answer the check');
    } else {
      fail('bot does not spend a check on an ability', `greedy executed an ability while in check (${oneLine(JSON.stringify(greedy))})`);
    }
  } catch (err) {
    fail('bot does not spend a check on an ability', oneLine(err.message));
  }

  // ------------------------------------- move generator never self-checks
  try {
    const invariant = evalInPage(`(() => {
      const P = (type, color, uid) => ({ type, color, uid, cd: 0, disabled: 0, fortified: 0 });
      const b = Array.from({ length: 8 }, () => Array(8).fill(null));
      b[0][4] = P('k', 'w', 1); b[7][4] = P('k', 'b', 2);
      b[1][4] = P('p', 'w', 3); b[6][4] = P('p', 'b', 4);
      b[0][0] = P('r', 'w', 5); b[7][0] = P('r', 'b', 6);
      b[0][7] = P('b', 'w', 7); b[7][7] = P('b', 'b', 8);
      b[0][3] = P('q', 'w', 9); b[7][3] = P('q', 'b', 10);
      const moves = getLegalMoves(b, 'w', true);
      let illegal = 0;
      for (const m of moves) {
        const sim = cloneBoard(b);
        applyMove(sim, m);
        if (isKingInCheck(sim, 'w')) illegal += 1;
      }
      return { moves: moves.length, illegal };
    })()`);
    if (invariant.moves > 0 && invariant.illegal === 0) {
      pass('every generated legal move leaves the king safe', `${invariant.moves} moves checked`);
    } else {
      fail('every generated legal move leaves the king safe', oneLine(JSON.stringify(invariant)));
    }
  } catch (err) {
    fail('every generated legal move leaves the king safe', oneLine(err.message));
  }
}

// ------------------------------------------------------------------- reporting
mkdirSync(OUT_DIR, { recursive: true });
const summary = [
  '',
  '--- behaviour tests (ci/chess-tests.mjs) ---',
  failed === 0 ? `RESULT: ALL ${passed} BEHAVIOUR TESTS PASSED` : `RESULT: ${failed} BEHAVIOUR TEST(S) FAILED (${passed} passed)`,
  '',
  ...lines,
].join('\n');

appendFileSync(`${OUT_DIR}/detail.txt`, `${summary}\n`);
console.log(summary);
process.exit(failed === 0 ? 0 : 1);
