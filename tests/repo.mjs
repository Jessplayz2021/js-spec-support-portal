// The repo's own files, for tests that read them all (syntax, fictional data). Skips .git,
// node_modules and anything *.local.* (local notes and commit messages never committed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.wrangler']);

export function repoFiles(dir = ROOT) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...repoFiles(path.join(dir, entry.name)));
    } else if (!/\.local(\.|$)/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out.sort();
}

export const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
