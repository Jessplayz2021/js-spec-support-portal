// The fake D1 behaves like D1 where the portal relies on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork, takeAttempts } from './nonet.mjs';
import { FakeD1, withSwitch } from './fake-d1.mjs';
import http from 'node:http';
import net from 'node:net';

test('first, all, run and raw', async () => {
  const db = new FakeD1();
  await db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)');
  const r = await db.prepare('INSERT INTO t (id, n) VALUES (?, ?)').bind('a', 1).run();
  assert.equal(r.meta.changes, 1);
  await db.prepare('INSERT INTO t (id, n) VALUES (?, ?)').bind('b', true).run();
  assert.deepEqual(await db.prepare('SELECT * FROM t WHERE id = ?').bind('b').first(), { id: 'b', n: 1 });
  assert.equal(await db.prepare('SELECT n FROM t WHERE id = ?').bind('a').first('n'), 1);
  assert.equal(await db.prepare('SELECT * FROM t WHERE id = ?').bind('zz').first(), null);
  assert.equal((await db.prepare('SELECT * FROM t ORDER BY id').all()).results.length, 2);
  assert.deepEqual(await db.prepare('SELECT id, n FROM t ORDER BY id').raw(), [['a', 1], ['b', 1]]);
  assert.throws(() => db.prepare('SELECT ?').bind(undefined), /undefined/);
});

test('bind never changes the statement it was called on', async () => {
  const db = withSwitch(0);
  const stmt = db.prepare('SELECT ? AS v');
  assert.equal(await stmt.bind(1).first('v'), 1);
  assert.equal(await stmt.bind(2).first('v'), 2);
});

test('batch is all or nothing', async () => {
  const db = new FakeD1();
  await db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await assert.rejects(db.batch([
    db.prepare('INSERT INTO t (id) VALUES (?)').bind('a'),
    db.prepare('INSERT INTO t (id) VALUES (?)').bind('a'),
  ]));
  assert.equal((await db.prepare('SELECT * FROM t').all()).results.length, 0);
});

test('failure injection, hanging and the log', async () => {
  const db = withSwitch(0);
  db.failWith(() => { throw new Error('boom'); });
  await assert.rejects(db.prepare('SELECT 1').first(), /boom/);
  db.failWith(null);
  db.hang();
  const winner = await Promise.race([db.prepare('SELECT 1').first(), new Promise((r) => setTimeout(r, 20, 'timeout'))]);
  assert.equal(winner, 'timeout');
  assert.ok(db.log.length >= 1);
});

test('the network stubs refuse everything', async () => {
  await assert.rejects(fetch('http://127.0.0.1:9/never'), /No network/);
  const httpRequest = http.request;
  const netConnect = net.connect;
  assert.throws(() => httpRequest({ hostname: '192.0.2.1', port: 9 }), /No network/);
  assert.throws(() => netConnect({ host: '192.0.2.1', port: 9 }), /No network/);
  assert.equal(takeAttempts().length, 3);
});

assertNoNetwork();
