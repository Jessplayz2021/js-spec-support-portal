// This repo is public, so every email address and web address in it must be clearly made up or
// clearly public (design.md "Public repo rules"). Made-up addresses use the reserved .example,
// .test and .invalid endings; the web addresses below are public documentation or the portal's
// own published names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assertNoNetwork } from './nonet.mjs';
import { repoFiles, rel } from './repo.mjs';

const MADE_UP = /\.(example|test|invalid)$/i;
const PUBLIC_HOSTS = new Set([
  'support.jsspec.uk',
  'js-spec-support-portal-demo.pages.dev',
  'github.com',
  'nodejs.org',
  'developers.cloudflare.com',
  'ico.org.uk',
]);
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const URL_HOST = /\bhttps?:\/\/([A-Za-z0-9.-]+)/g;

const textFiles = () => repoFiles().filter((f) => !/\.(png|ico)$/i.test(f)).map((f) => [rel(f), fs.readFileSync(f, 'utf8')]);

test('every email address in the repo is made up (.example, .test or .invalid)', () => {
  for (const [file, text] of textFiles()) {
    for (const [, domain] of text.matchAll(EMAIL)) assert.match(domain, MADE_UP, `${file}: an email at ${domain}`);
  }
});

test('every web address is made up or on the public list', () => {
  for (const [file, text] of textFiles()) {
    for (const [, host] of text.matchAll(URL_HOST)) {
      const name = host.toLowerCase().replace(/\.$/, '');
      assert.ok(MADE_UP.test(name) || PUBLIC_HOSTS.has(name) || ['127.0.0.1', '192.0.2.1'].includes(name), `${file}: ${name}`);
    }
  }
});

assertNoNetwork();
