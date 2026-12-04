import test from 'node:test';
import assert from 'node:assert/strict';
import { quotaLine, summary } from '../src/dashboard.mjs';

const NOW = 1_800_000_000_000;
const cloudRoom = (over = {}) => ({ id: 1, name: 'Salon', type: 'HEATING', online: true, current: 20.5, humidity: 48,
  target: 21, power: 'ON', heatingPower: 30, manual: false, away: false, ...over });
const reading = (rooms, over = {}) => ({ homeId: 7, generation: 'CLASSIC', name: 'Chez nous', mode: 'cloud', at: NOW - 120000, rooms, ...over });

test('nothing read yet: an empty summary, never an invented room', () => {
  const s = summary({ reading: null, mode: null, status: 'Non connecté', now: NOW });
  assert.equal(s.ready, false);
  assert.deepEqual(s.rooms, []);
  assert.equal(s.home, null);
  assert.equal(s.quota, null);
});

test('a cloud reading is summarised as read, with presence and heating', () => {
  const s = summary({ reading: reading([cloudRoom(), cloudRoom({ id: 2, name: 'Chambre', heatingPower: 0, power: 'OFF', target: null })]),
    mode: 'cloud', status: 'Mode cloud tado°', now: NOW });
  assert.equal(s.ready, true);
  assert.equal(s.home, 'Chez nous');
  assert.equal(s.presence, 'home');
  assert.equal(s.readAt, NOW - 120000);
  assert.deepEqual(s.rooms.map(r => [r.name, r.current, r.target, r.power, r.heating]),
    [['Salon', 20.5, 21, 'ON', true], ['Chambre', 20.5, null, 'OFF', false]]);
  assert.deepEqual(s.alerts, []);
  assert.equal(summary({ reading: reading([cloudRoom({ away: true })]), now: NOW }).presence, 'away');
  assert.equal(summary({ reading: reading([cloudRoom({ away: null })]), now: NOW }).presence, null);
});

test('bridge values update a cloud reading, but never with an empty or offline value', () => {
  const live = { source: 'events', updatedAt: NOW - 5000, rooms: [
    { id: 1, online: true, current: 21.2, humidity: null, target: 21, power: 'ON', heating: false, lowBattery: true },
    { id: 2, online: false, current: null, humidity: null, target: null, power: null, heating: null, lowBattery: null },
  ] };
  const s = summary({ reading: reading([cloudRoom(), cloudRoom({ id: 2, name: 'Chambre', current: 18 })]), live, mode: 'cloud', now: NOW });
  assert.deepEqual(s.live, { source: 'events', updatedAt: NOW - 5000 });
  assert.equal(s.rooms[0].current, 21.2);
  assert.equal(s.rooms[0].humidity, 48);
  assert.equal(s.rooms[0].heating, false);
  assert.equal(s.rooms[1].current, 18);
  assert.equal(s.rooms[1].online, true);
  assert.deepEqual(s.alerts, ['Pile faible : Salon']);
});

test('right after a command, the bridge’s old power and setpoint do not undo the cloud’s', () => {
  const live = { source: 'poll', updatedAt: NOW, rooms: [{ id: 1, online: true, current: 19, target: 18, power: 'ON', heating: true }] };
  const settle = new Map([['7:1', NOW + 60000]]);
  const held = summary({ reading: reading([cloudRoom({ power: 'OFF', target: null, heatingPower: 0 })]), live, settle, now: NOW });
  assert.deepEqual([held.rooms[0].current, held.rooms[0].power, held.rooms[0].target, held.rooms[0].heating], [19, 'OFF', null, false]);
  const later = summary({ reading: reading([cloudRoom({ power: 'OFF', target: null })]), live, settle, now: NOW + 120000 });
  assert.equal(later.rooms[0].power, 'ON');
});

test('in local mode the bridge is the reference, offline rooms included', () => {
  const room = { id: 1, name: 'Salon', type: 'HEATING', local: true, online: true, current: 20, humidity: 40, target: 20,
    power: 'ON', heating: true, lowBattery: false };
  const live = { source: 'events', updatedAt: NOW, rooms: [{ id: 1, online: false, current: null, humidity: null, target: null,
    power: null, heating: null, lowBattery: null }] };
  const s = summary({ reading: reading([room], { mode: 'local' }), live, mode: 'local', now: NOW });
  assert.equal(s.rooms[0].online, false);
  assert.equal(s.rooms[0].current, null);
  assert.deepEqual(s.alerts, ['Hors ligne : Salon']);
  assert.equal(s.quota, null);
});

test('the quota is shown in cloud mode only, with an alert when exhausted or down to the reserve', () => {
  assert.equal(quotaLine(null), null);
  assert.deepEqual(quotaLine({ remaining: 812, reserve: 10 }, NOW), { text: 'Quota tado° : 812 requêtes restantes aujourd’hui', level: 'ok', alert: false });
  assert.equal(quotaLine({ remaining: 1, reserve: 10 }, NOW).text, 'Quota tado° : 1 requête restante aujourd’hui');
  assert.equal(quotaLine({ remaining: 8, reserve: 10, estimated: true }, NOW).level, 'low');
  assert.equal(quotaLine({ remaining: 0, reserve: 10, blockedUntil: NOW + 3600000 }, NOW).level, 'out');
  assert.equal(quotaLine({ remaining: null, reserve: 10 }, NOW).alert, false);
  const s = summary({ reading: reading([cloudRoom()]), mode: 'cloud', quota: { remaining: 5, reserve: 10 }, now: NOW });
  assert.deepEqual(s.alerts, ['Quota tado° : 5 requêtes restantes aujourd’hui']);
  assert.equal(summary({ reading: reading([cloudRoom()]), mode: 'local', quota: { remaining: 5, reserve: 10 }, now: NOW }).quota, null);
});
