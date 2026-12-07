// Every JavaScript file in the repo parses (node --check on each one), and the portal's own code
// has no way out to the network and no HTML sinks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { assertNoNetwork } from './nonet.mjs';
import { repoFiles, rel } from './repo.mjs';

test('node --check passes on every .js and .mjs file', () => {
  const files = repoFiles().filter((f) => /\.(m?js)$/.test(f));
  assert.ok(files.length >= 10, `found ${files.length} files`);
  for (const file of files) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }), rel(file));
  }
});

test('the portal itself has no way out and no HTML sinks (lib/ and functions/)', () => {
  const files = repoFiles().filter((f) => /^(lib|functions)\//.test(rel(f)));
  assert.ok(files.length >= 5);
  const banned = /\bfetch\s*\(|WebSocket|EventSource|connect\(|node:(http|https|net|tls|dgram|dns)|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/;
  for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), banned, rel(file));
});

test('only the query helper, the kill switch, the audit writer and the migrator touch the database', () => {
  const allowed = ['lib/audit.mjs', 'lib/killswitch.mjs', 'lib/migrations.mjs', 'lib/tenancy.mjs'];
  const touching = repoFiles()
    .filter((f) => /^(lib|functions)\//.test(rel(f)))
    .filter((f) => /\.(prepare|batch|exec)\s*\(|\.dump\s*\(/.test(fs.readFileSync(f, 'utf8')))
    .map(rel);
  assert.deepEqual(touching.sort(), allowed);
});

assertNoNetwork();
