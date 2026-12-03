import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Auth, DEVICE } from '../src/auth.mjs';
import { SessionStore } from '../src/session-store.mjs';
import { ProtocolError } from '../src/transport.mjs';

const cipher = (available = true) => ({ available: () => available,
  encrypt: t => Buffer.from(Buffer.from(t).map(b => b ^ 0x5a)), decrypt: d => Buffer.from(d.map(b => b ^ 0x5a)).toString() });

test('the kept session holds only the refresh token, encrypted, private, and is forgotten when unreadable', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-session-'));
  try {
    const file = path.join(dir, 'tado-session.bin');
    const store = new SessionStore({ file, cipher: cipher() });
    assert.equal(await store.load(), null);
    await store.save({ refresh: 'refresh-secret-1', method: 'device' });
    assert.ok(!(await readFile(file)).toString().includes('refresh-secret-1'), 'never in clear on disk');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await store.load(), { refresh: 'refresh-secret-1', method: 'device' });
    // Rotations in quick succession: the last one wins.
    await Promise.all([store.save({ refresh: 'r2', method: 'device' }), store.save({ refresh: 'r3', method: 'device' })]);
    assert.equal((await store.load()).refresh, 'r3');
    await assert.rejects(store.save({ refresh: 'x', method: 'password' }), ProtocolError);
    // Without a keyring: nothing written, nothing read.
    await assert.rejects(new SessionStore({ file, cipher: cipher(false) }).save({ refresh: 'x', method: 'web' }),
      e => e.code === 'LOCAL_STORAGE_UNAVAILABLE');
    assert.equal(await new SessionStore({ file, cipher: cipher(false) }).load(), null);
    // Tampered file: deleted rather than trusted.
    await writeFile(file, 'garbage');
    assert.equal(await store.load(), null);
    await assert.rejects(stat(file));
    await store.remove();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function tokenServer(responses) {
  const requests = [];
  return { requests, send: async (url, init) => {
    requests.push({ url, body: Object.fromEntries(new URLSearchParams(init?.body ?? '')) });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  } };
}
const issued = (access, refresh) => ({ access_token: access, refresh_token: refresh, expires_in: 600, token_type: 'Bearer' });

test('a kept session is exchanged at first use; each rotated token is handed over to be kept', async () => {
  const server = tokenServer([issued('access-1', 'refresh-2'), issued('access-2', 'refresh-3')]);
  const kept = [];
  let now = 1000;
  const auth = new Auth(server, { now: () => now, onToken: t => { kept.push(t); } });
  auth.restore({ refresh: 'refresh-1', method: 'device' });
  assert.equal(auth.connected, true);
  assert.equal(auth.method, 'device');
  assert.equal(await auth.access(), 'access-1');
  assert.deepEqual(server.requests[0].body, { client_id: DEVICE.clientId, grant_type: 'refresh_token', refresh_token: 'refresh-1' });
  now += 600000;
  assert.equal(await auth.access(), 'access-2');
  assert.deepEqual(kept, [{ refresh: 'refresh-2', method: 'device' }, { refresh: 'refresh-3', method: 'device' }]);
  assert.throws(() => auth.restore({ refresh: '', method: 'device' }), ProtocolError);
});

test('a kept session rejected by tado° signs out and asks to forget it; a network failure keeps it', async () => {
  const offline = Object.assign(new ProtocolError('NETWORK_ERROR'), { status: 0 });
  const rejected = Object.assign(new ProtocolError('HTTP_ERROR'), { status: 400 });
  const server = tokenServer([offline, rejected]);
  const kept = [];
  const auth = new Auth(server, { onToken: t => { kept.push(t); } });
  auth.restore({ refresh: 'refresh-1', method: 'web' });
  await assert.rejects(auth.access());
  assert.equal(auth.connected, true, 'no internet: the session stays, to be tried again');
  assert.deepEqual(kept, []);
  await assert.rejects(auth.access());
  assert.equal(auth.connected, false);
  assert.deepEqual(kept, [null]);
});
