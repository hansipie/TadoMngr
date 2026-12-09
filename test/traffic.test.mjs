import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { HAP, HomeKitLink } from '../src/homekit.mjs';
import { Traffic } from '../src/traffic.mjs';
import { Transport } from '../src/transport.mjs';

const answer = (body, status = 200) => async () => new Response(body === null ? null : JSON.stringify(body), { status });

test('cloud exchanges are listed with their content, never with a credential', async () => {
  let now = 1000;
  const traffic = new Traffic({ now: () => now });
  const transport = new Transport({ traffic, fetchImpl: async () => { now += 120; return answer({ zone: 7, ownerEmail: 'a@b.c' })(); } });
  await transport.send('https://my.tado.com/api/v2/homes/42/zones/7/overlay?x=1', { method: 'PUT',
    headers: { Authorization: 'Bearer SECRET' }, body: JSON.stringify({ setting: { power: 'ON' } }) });
  const [entry] = traffic.list();
  assert.deepEqual([entry.channel, entry.operation, entry.target, entry.ok, entry.status, entry.ms, entry.content],
    ['cloud', 'PUT', 'my.tado.com/api/v2/homes/42/zones/7/overlay?x=1', true, 200, 120, true]);
  assert.equal('sent' in entry, false);
  assert.deepEqual(JSON.parse(traffic.detail(entry.id).sent), { setting: { power: 'ON' } });
  assert.deepEqual(JSON.parse(traffic.detail(entry.id).received), { zone: 7, ownerEmail: '•••' });

  transport.fetchImpl = answer({ access_token: 'SECRET', name: 'SECRET' });
  await transport.send('https://login.tado.com/oauth2/token?code=SECRET', { method: 'POST', body: 'refresh_token=SECRET' });
  await transport.send('https://my.tado.com/api/v2/me');
  for (const { id } of traffic.list().slice(0, 2)) assert.deepEqual(traffic.detail(id), { sent: null, received: null });
  assert.equal(traffic.list()[1].target, 'login.tado.com/oauth2/token');

  transport.fetchImpl = answer({}, 503);
  await assert.rejects(transport.send('https://my.tado.com/api/v2/homes/42'));
  assert.deepEqual([traffic.list()[0].ok, traffic.list()[0].status, traffic.list()[0].error], [false, 503, 'HTTP_ERROR']);
  transport.fetchImpl = async () => { throw new TypeError('SECRET'); };
  await assert.rejects(transport.send('https://my.tado.com/api/v2/homes/42'));
  assert.equal(traffic.list()[0].error, 'NETWORK_ERROR');
  assert.equal(JSON.stringify([traffic.list(), traffic.list().map(e => traffic.detail(e.id))]).includes('SECRET'), false);
  traffic.clear();
  assert.deepEqual(traffic.list(), []);
});

test('each cloud exchange gives the quota it used, measured from what tado° says is left', async () => {
  const traffic = new Traffic();
  const transport = new Transport({ traffic });
  const send = async (left, { status = 200, url = 'https://my.tado.com/api/v2/homes/42' } = {}) => {
    transport.fetchImpl = async () => {
      if (left === 'network') throw new TypeError('down');
      return new Response('{}', { status, headers: left === null ? {} : { ratelimit: `"perday";r=${left}`, 'ratelimit-policy': '"perday";q=100' } });
    };
    await transport.send(url).catch(() => {});
    const { used, estimated, others, remaining } = traffic.list()[0].quota;
    return [used, estimated, others, remaining];
  };
  assert.deepEqual(await send(90), [1, true, 0, 90], 'nothing to compare the first figure with');
  assert.equal(traffic.list()[0].quota.limit, 100);
  assert.deepEqual(await send(89), [1, false, 0, 89]);
  assert.deepEqual(await send(86), [1, false, 2, 86], 'two more used by other apps');
  assert.deepEqual(await send(86), [0, false, 0, 86], 'not counted by tado°');
  assert.deepEqual(await send('network'), [1, true, 0, null]);
  assert.deepEqual(await send(84), [1, false, 0, 84], 'the request without an answer explains the other unit');
  assert.deepEqual(await send(100), [1, true, 0, 100], 'refilled');
  assert.deepEqual(await send(null), [1, true, 0, null]);
  assert.deepEqual(await send(0, { status: 429 }), [0, false, 0, 0]);
  assert.deepEqual(await send(null, { url: 'https://login.tado.com/oauth2/token' }), [0, false, 0, null]);
  await traffic.probe('my.tado.com', async () => true);
  assert.equal(traffic.list()[0].quota.used, 0);
  traffic.start('homekit', 'read', {})({ ok: true });
  assert.equal(traffic.list()[0].quota, null);
});

test('frequent exchanges do not push the others out', async () => {
  const traffic = new Traffic();
  traffic.start('cloud', 'GET', {})({ ok: true });
  for (let i = 0; i < 600; i++) traffic.start('homekit', 'event', {})({ ok: true });
  assert.equal(await traffic.probe('my.tado.com', async () => false), false);
  const list = traffic.list();
  assert.equal(list.length, 502);
  assert.equal(list.filter(e => e.channel === 'cloud').length, 2);
  assert.equal(list[0].ok, false);
});

test('HomeKit exchanges name the thermostats and the values; pairing has no content', async () => {
  const full = id => `000000${id.padStart(2, '0')}-0000-1000-8000-0026BB765291`;
  let device, refuse = false;
  class HttpClient extends EventEmitter {
    constructor() { super(); device = this; }
    async getAccessories() {
      return { accessories: [{ aid: 2, services: [
        { type: full('3E'), characteristics: [{ type: full('30'), iid: 2, value: 'RU1234567890', perms: ['pr'] }] },
        { type: full('4A'), characteristics: [
          { type: full('35'), iid: 10, value: 20, perms: ['pr', 'pw', 'ev'] },
          { type: full('33'), iid: 11, value: 3, perms: ['pr', 'pw', 'ev'] }] }] }] };
    }
    async getCharacteristics() { return { characteristics: [{ aid: 2, iid: 10, value: 20.5 }] }; }
    async subscribeCharacteristics() {}
    async setCharacteristics() { return refuse ? { characteristics: [{ aid: 2, iid: 10, status: -70402 }] } : undefined; }
    async pairSetup() { throw new Error('031-45-154'); }
    async close() {}
  }
  const traffic = new Traffic();
  const link = new HomeKitLink({ lib: { HttpClient }, traffic });
  await link.connect({ bridge: { id: 'AA:BB:CC:DD:EE:FF', address: '192.168.1.20', port: 80 }, pairingData: { key: 'PRIVATE' } });
  await link.subscribe();
  await link.read();
  await link.write(2, [[HAP.targetTemp, 21]]);
  refuse = true;
  await assert.rejects(link.write(2, [[HAP.targetTemp, 22]]));
  device.emit('event', { characteristics: [{ aid: 2, iid: 10, value: 21 }] });
  await assert.rejects(link.pair({ address: '192.168.1.20', port: 80 }, '031-45-154'));
  const list = traffic.list().reverse();
  assert.deepEqual(list.map(e => [e.operation, e.ok, e.incoming]), [['accessories', true, false], ['subscribe', true, false],
    ['read', true, false], ['write', true, false], ['write', false, false], ['event', true, true], ['pair', false, false]]);
  assert.equal(list[0].target, '192.168.1.20:80');
  assert.deepEqual(JSON.parse(traffic.detail(list[2].id).received), { RU1234567890: { targetTemp: 20.5 } });
  assert.deepEqual(JSON.parse(traffic.detail(list[3].id).sent), { RU1234567890: { targetTemp: 21 } });
  assert.deepEqual(JSON.parse(traffic.detail(list[5].id).received), { RU1234567890: { targetTemp: 21 } });
  assert.equal(/PRIVATE|031-45-154/.test(JSON.stringify(list.map(e => [e, traffic.detail(e.id)]))), false);
  await link.close();
});
