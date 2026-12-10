import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommLog } from '../src/comm-log.mjs';
import { Traffic } from '../src/traffic.mjs';
import { Transport } from '../src/transport.mjs';
import { localDate } from '../src/client.mjs';

const DAY = 86400000;
const lines = async file => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));

test('finished exchanges are written to one file per day, without any credential', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'comm-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date(2026, 11, 10, 12).getTime();
  const log = new CommLog({ directory: path.join(directory, 'comm-log'), now: () => now });
  const traffic = new Traffic({ now: () => now, log });
  const transport = new Transport({ traffic, fetchImpl: async () => new Response(JSON.stringify({ zone: 7, ownerEmail: 'a@b.c' })) });
  await transport.send('https://my.tado.com/api/v2/homes/42/zones/7/overlay', { method: 'PUT',
    headers: { Authorization: 'Bearer SECRET' }, body: JSON.stringify({ setting: { power: 'ON' }, password: 'SECRET' }) });
  await transport.send('https://login.tado.com/oauth2/token?code=SECRET', { method: 'POST', body: 'refresh_token=SECRET' });
  // Still waiting for its answer: not written yet.
  const pending = traffic.start('homekit', 'read', { target: '10.0.0.2:80' });
  now += DAY;
  traffic.start('homekit', 'event', { target: '10.0.0.2:80', incoming: true })({ ok: true, received: { value: 21 } });
  await log.flush();

  const dir = path.join(directory, 'comm-log');
  assert.deepEqual((await readdir(dir)).sort(), ['comm-2026-12-10.jsonl', 'comm-2026-12-11.jsonl']);
  const [put, token] = await lines(path.join(dir, 'comm-2026-12-10.jsonl'));
  assert.deepEqual([put.channel, put.operation, put.target, put.ok, put.status], ['cloud', 'PUT', 'my.tado.com/api/v2/homes/42/zones/7/overlay', true, 200]);
  assert.deepEqual(JSON.parse(put.sent), { setting: { power: 'ON' }, password: '•••' });
  assert.deepEqual(JSON.parse(put.received), { zone: 7, ownerEmail: '•••' });
  assert.deepEqual([token.target, token.sent, token.received], ['login.tado.com/oauth2/token', null, null]);
  const [event] = await lines(path.join(dir, 'comm-2026-12-11.jsonl'));
  assert.deepEqual([event.channel, event.operation, event.incoming], ['homekit', 'event', true]);
  const all = (await readFile(path.join(dir, 'comm-2026-12-10.jsonl'), 'utf8')) + (await readFile(path.join(dir, 'comm-2026-12-11.jsonl'), 'utf8'));
  assert.equal(all.includes('SECRET') || all.includes('a@b.c') || all.includes('Bearer'), false);
  if (process.platform !== 'win32') assert.equal((await stat(path.join(dir, 'comm-2026-12-10.jsonl'))).mode & 0o777, 0o600);

  pending({ ok: true });
  await log.flush();
  assert.equal((await lines(path.join(dir, 'comm-2026-12-10.jsonl'))).length, 3);
  // The list in memory is unchanged, and clearing it leaves the files.
  assert.equal(traffic.list().length, 4);
  traffic.clear();
  assert.equal((await readdir(dir)).length, 2);
});

test("the home's address and position are shown in the window but never written to disk", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'comm-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = { id: 42, name: 'Maison', address: { addressLine1: '12 rue Secrète', zipCode: '75000', city: 'Paris' },
    geolocation: { latitude: 48.85, longitude: 2.35 }, contactDetails: { name: 'Camille', email: 'a@b.c' } };
  const log = new CommLog({ directory });
  const traffic = new Traffic({ log });
  const transport = new Transport({ traffic, fetchImpl: async () => new Response(JSON.stringify(home)) });
  await transport.send('https://my.tado.com/api/v2/homes/42');
  await log.flush();

  const [name] = await readdir(directory);
  const [entry] = await lines(path.join(directory, name));
  assert.deepEqual(JSON.parse(entry.received), { id: 42, name: 'Maison', address: '•••', geolocation: '•••', contactDetails: '•••' });
  const text = await readFile(path.join(directory, name), 'utf8');
  for (const value of ['Secrète', '75000', 'Paris', '48.85', 'Camille', 'a@b.c']) assert.equal(text.includes(value), false, value);
  // The window still shows them (but never the e-mail).
  const shown = JSON.parse(traffic.detail(traffic.list()[0].id).received);
  assert.equal(shown.address.city, 'Paris');
  assert.equal(shown.contactDetails.email, '•••');
});

test('files older than 30 days are deleted at start and when the day changes', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'comm-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date(2026, 11, 10, 23, 59).getTime();
  const day = offset => localDate(new Date(now - offset * DAY));
  for (const offset of [0, 30, 31, 45]) await writeFile(path.join(directory, `comm-${day(offset)}.jsonl`), '{}\n');
  await writeFile(path.join(directory, 'other.txt'), 'kept');
  const log = new CommLog({ directory, now: () => now });
  await log.prune();
  assert.deepEqual((await readdir(directory)).sort(), [`comm-${day(30)}.jsonl`, `comm-${day(0)}.jsonl`, 'other.txt'].sort());

  // Next day: the first write prunes again, once.
  now += 2 * 60000;
  log.add({ at: now, operation: 'TLS' });
  await log.flush();
  const names = (await readdir(directory)).sort();
  assert.equal(names.includes(`comm-${localDate(new Date(now - 31 * DAY))}.jsonl`), false);
  assert.equal(names.includes(`comm-${localDate(new Date(now))}.jsonl`), true);
});

test('a disk error never reaches the exchange nor stops the next writes', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'comm-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // A file where the folder should be: every write fails.
  const blocked = path.join(directory, 'blocked');
  await writeFile(blocked, '');
  const log = new CommLog({ directory: blocked });
  const traffic = new Traffic({ log });
  const transport = new Transport({ traffic, fetchImpl: async () => new Response('{}') });
  await transport.send('https://my.tado.com/api/v2/homes/42');
  await log.flush();
  assert.equal(traffic.list()[0].ok, true);

  log.directory = path.join(directory, 'ok');
  await transport.send('https://my.tado.com/api/v2/homes/42');
  await log.flush();
  assert.equal((await readdir(log.directory)).length, 1);

  // A log that throws is ignored too.
  const broken = new Traffic({ log: { add() { throw new Error('disk'); } } });
  broken.start('probe', 'TLS', { target: 'x' })({ ok: true });
  assert.equal(broken.list()[0].ok, true);
});
