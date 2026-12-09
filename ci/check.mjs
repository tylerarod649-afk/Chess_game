// Static checks for the single-file chess game.
// Run locally with:  node ci/check.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const GAME_FILE = 'chess_game (2).html';
const BUILD_DIR = 'build';
const OUT_DIR = 'test-results';

const lines = [];
let failed = 0;
const pass = (msg) => lines.push(`PASS  ${msg}`);
const fail = (msg) => { failed += 1; lines.push(`FAIL  ${msg}`); };

let html = '';
try {
  html = readFileSync(GAME_FILE, 'utf8');
  pass(`found ${GAME_FILE} (${html.length} chars)`);
} catch (err) {
  fail(`cannot read ${GAME_FILE}: ${err.message}`);
}

if (html) {
  // 1. Every inline <script> must parse. This catches the syntax errors that a
  //    read-through cannot: a missing brace 2,000 lines in, a stray backtick, etc.
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1])
    .filter((src) => src.trim().length > 0);

  if (blocks.length === 0) {
    fail('no inline <script> block found');
  } else {
    pass(`${blocks.length} inline script block(s)`);
    mkdirSync(BUILD_DIR, { recursive: true });
    blocks.forEach((src, i) => {
      const file = `${BUILD_DIR}/script-${i}.js`;
      writeFileSync(file, src);
      try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
        pass(`syntax OK: inline script #${i + 1} (${src.split('\n').length} lines)`);
      } catch (err) {
        const detail = String(err.stderr || err.message)
          .split('\n')
          .slice(0, 12)
          .join('\n      ');
        fail(`syntax error in inline script #${i + 1}:\n      ${detail}`);
      }
    });
  }

  // 2. The version constant and the badge in the header must agree.
  const declared = html.match(/GAME_VERSION\s*=\s*'([^']+)'/);
  const badge = html.match(/id="patch-version"[^>]*>\s*(v[\d.]+)\s*</);
  if (!declared) fail('GAME_VERSION constant not found');
  else if (!badge) fail('header badge with id="patch-version" not found');
  else if (declared[1] !== badge[1]) fail(`version mismatch: constant ${declared[1]} vs badge ${badge[1]}`);
  else pass(`version consistent: ${declared[1]}`);

  // 3. Regression sentinels for the "illegal answer to check" bug: a turn-ending
  //    ability must never be offered or executed while the mover is in check.
  const sentinels = [
    ['bot computes botInCheck before defensive abilities', /const botInCheck = isKingInCheck\(board, turn\)/],
    ['fortify trigger is check-gated', /if \(!botInCheck && p && p\.color === turn && p\.type === 'r'/],
    ['mahoraga trigger is check-gated', /if \(!botInCheck && queen && isQueenAbilityReady\(turn, 'mahoraga'\)/],
    ['search never offers fortify while in check', /if \(!inCheck\) \{\n\s*const simF = cloneBoard\(b\);/],
    ['search never offers reinforcements while in check', /if \(!inCheck\) \{\n\s*for \(const t of getAbilityTargets\(b, r, c, 'reinforce'/],
  ];
  for (const [name, pattern] of sentinels) {
    if (pattern.test(html)) pass(name);
    else fail(`missing guard: ${name}`);
  }
}

mkdirSync(OUT_DIR, { recursive: true });
const summary = [
  failed === 0 ? 'RESULT: ALL CHECKS PASSED' : `RESULT: ${failed} CHECK(S) FAILED`,
  '',
  ...lines,
].join('\n');
writeFileSync(`${OUT_DIR}/detail.txt`, `${summary}\n`);
console.log(summary);
process.exit(failed === 0 ? 0 : 1);
