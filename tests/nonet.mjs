// No network in the portal's tests. Every test file imports this first. It replaces every way out
// of the process with a stub that throws: fetch, WebSocket and EventSource (the globals), the
// http, https, http2, net, tls, dgram and dns clients. The portal's own tests never need a socket
// (they call handle() with a Request directly), so nothing is allowed, not even loopback.
// Any attempt is recorded, and assertNoNetwork() (each file's last test) fails if there was one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';

const attempts = [];

function refused(what) {
  attempts.push(what);
  return new Error(`No network in the portal's tests (${what}).`);
}
const refuse = (what) => () => { throw refused(what); };

const refuseFetch = refuse('fetch');
globalThis.fetch = async (...args) => refuseFetch(...args);
globalThis.WebSocket = class WebSocket { constructor() { throw refused('WebSocket'); } };
globalThis.EventSource = class EventSource { constructor() { throw refused('EventSource'); } };

for (const [mod, prefix, names] of [
  [http, 'http', ['request', 'get']],
  [https, 'https', ['request', 'get']],
  [http2, 'http2', ['connect']],
  [net, 'net', ['connect', 'createConnection']],
  [tls, 'tls', ['connect']],
  [dgram, 'dgram', ['createSocket']],
]) {
  for (const name of names) mod[name] = refuse(`${prefix}.${name}`);
}
net.Socket.prototype.connect = refuse('net.Socket#connect');
http.ClientRequest = function ClientRequest() { throw refused('http.ClientRequest'); };

function stubDns(target, prefix) {
  for (const name of Object.getOwnPropertyNames(target)) {
    if (!/^(lookup|lookupService|resolve.*|reverse|setServers)$/.test(name)) continue;
    if (typeof Object.getOwnPropertyDescriptor(target, name).value === 'function') target[name] = refuse(`${prefix}.${name}`);
  }
}
stubDns(dns, 'dns');
stubDns(dnsPromises, 'dns.promises');
stubDns(dns.Resolver.prototype, 'dns.Resolver');
stubDns(dnsPromises.Resolver.prototype, 'dns.promises.Resolver');

syncBuiltinESMExports();

/** The attempts so far, and forget them (only the stub's own self-test uses this). */
export function takeAttempts() {
  return attempts.splice(0, attempts.length);
}

/** Registers a last test in the calling file: nothing tried to reach the network. */
export function assertNoNetwork() {
  test('no outbound network call was attempted', () => {
    assert.deepEqual(attempts, [], 'something in the portal tried to reach the network');
  });
}
