import test from 'node:test';
import assert from 'node:assert/strict';
import { curveSpan, curves, gaps, quotaLine, summary } from '../src/dashboard.mjs';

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

test('curves: the recorded ranges of each room, across midnight and cut to the window', () => {
  const H = 3600000, from = NOW - 12 * H, to = NOW;
  const local = [[{ id: 1, temperature: [[NOW - H, 20]], target: [], heat: [] }]];
  const ranges = [{ 1: [{ from: from - 2 * H, to: from + H, min: 19, max: 21 }] },
    { 1: [{ from: NOW - 2 * H, to: NOW + H, min: 19.5, max: 20.5 }], 9: [{ from, to, min: 1, max: 2 }] }];
  const map = curves({ rooms: [{ id: 1 }], local, ranges, from, to });
  assert.deepEqual(map.get(1).ranges, [{ from, to: from + H, min: 19, max: 21 }, { from: NOW - 2 * H, to: NOW, min: 19.5, max: 20.5 }]);
  assert.equal(curves({ rooms: [{ id: 1 }], local, from, to }).get(1).ranges, undefined, 'no range, no key');
});

test('curves: the recorded history across midnight, cut to the window, the cloud report for a room without any', () => {
  const H = 3600000, from = NOW - 12 * H, to = NOW;
  const yesterday = [{ id: 1, temperature: [[from - H, 18], [from + H, 19]], target: [{ from: from - 2 * H, to: from + 2 * H, value: 20 }],
    heat: [{ from: from - H, to: from + H, value: 2 }, { from: from + H, to: from + 2 * H, value: 0 }] }];
  const today = [{ id: 1, temperature: [[NOW - H, 20.5]], target: [{ from: NOW - 2 * H, to: NOW + H, value: null }], heat: [] },
    { id: 2, temperature: [], target: [], heat: [] }];
  const cloud = [{ id: 2, temperature: [[NOW - 3 * H, 17]], target: [], heat: [{ from: NOW - 4 * H, to: NOW - 3 * H, value: 3 }] },
    { id: 3, error: 'HTTP_ERROR' }];
  const map = curves({ rooms: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], local: [yesterday, today], cloud: [[], cloud], from, to });
  assert.deepEqual(map.get(1), { source: 'bridge', temperature: [[from + H, 19], [NOW - H, 20.5]],
    target: [{ from, to: from + 2 * H, value: 20 }, { from: NOW - 2 * H, to: NOW, value: null }],
    heat: [{ from, to: from + H, value: 2 }] });
  assert.equal(map.get(2).source, 'cloud');
  assert.deepEqual(map.get(2).heat, [{ from: NOW - 4 * H, to: NOW - 3 * H, value: 3 }]);
  assert.equal(map.has(3), false);
  assert.equal(map.has(4), false);
  const s = summary({ reading: reading([cloudRoom(), cloudRoom({ id: 9, name: 'Cave' })]), curveMap: map, span: { from, to }, now: NOW });
  assert.equal(s.rooms[0].curve.source, 'bridge');
  assert.equal(s.rooms[1].curve, null);
  assert.deepEqual(s.span, { from, to });
});

test('a recording that has just started is not squeezed into the edge of a 12-hour axis', () => {
  const H = 3600000, M = 60000, span = { from: NOW - 12 * H, to: NOW };
  // The case seen for real: yesterday's history ends outside the window, today's recording started 3 minutes ago.
  const map = curves({ rooms: [{ id: 2 }, { id: 11 }], from: span.from, to: span.to, local: [
    [{ id: 2, temperature: [[span.from - 2 * H, 18.2]], target: [], heat: [] }],
    [{ id: 2, temperature: [[NOW - 3 * M, 18.3], [NOW - 2 * M, 18.3]], target: [], heat: [{ from: NOW - 3 * M, to: NOW, value: 2 }] },
      { id: 11, temperature: [[NOW - 2 * M, 18.9]], target: [], heat: [] }]] });
  assert.deepEqual(curveSpan(map, span), { from: NOW - H, to: NOW, partial: true, since: NOW - 3 * M });
  // Recorded for 5 hours: the axis starts with it.
  const five = curves({ rooms: [{ id: 2 }], from: span.from, to: span.to,
    local: [[{ id: 2, temperature: [[NOW - 5 * H, 18], [NOW - M, 19]], target: [], heat: [] }]] });
  assert.deepEqual(curveSpan(five, span), { from: NOW - 5 * H, to: NOW, partial: true, since: NOW - 5 * H });
  // Recorded over the whole window, or nothing at all: the asked window.
  const full = curves({ rooms: [{ id: 2 }], from: span.from, to: span.to,
    local: [[{ id: 2, temperature: [[span.from - H, 18], [span.from + M, 18.5], [NOW - M, 19]], target: [], heat: [] }]] });
  assert.deepEqual(curveSpan(full, span), { ...span, partial: false });
  assert.deepEqual(curveSpan(new Map(), span), { ...span, partial: false });
});

test('the cloud reports fill only the times the bridge did not record', () => {
  const H = 3600000, M = 60000, from = NOW - 12 * H, to = NOW;
  // Recorded every 5 minutes for the last 2 hours only; the bridge had no temperature for room 2 at all.
  const samples = Array.from({ length: 25 }, (_, n) => NOW - 2 * H + n * 5 * M);
  const local = [[{ id: 1, temperature: samples.map(t => [t, 19]), target: samples.map(t => ({ from: t, to: t + 5 * M, value: 19 })),
    heat: samples.map(t => ({ from: t, to: t + 5 * M, value: 0 })) }]];
  const cloud = [[{ id: 1, temperature: [[NOW - 6 * H, 17], [NOW - 3 * H, 18], [NOW - H, 25]],
    target: [{ from: NOW - 8 * H, to: NOW, value: 18 }], heat: [{ from: NOW - 4 * H, to: NOW - H, value: 2 }] },
  { id: 2, temperature: [[NOW - 5 * H, 16]], target: [], heat: [] }]];
  const map = curves({ rooms: [{ id: 1 }, { id: 2 }], local, cloud, from, to });
  const one = map.get(1);
  assert.equal(one.source, 'mixed');
  // The bridge's own value at NOW - H wins over the cloud's.
  assert.deepEqual(one.temperature.slice(0, 3), [[NOW - 6 * H, 17], [NOW - 3 * H, 18], [NOW - 2 * H, 19]]);
  assert.equal(one.temperature.some(([, v]) => v === 25), false);
  assert.deepEqual(one.heat, [{ from: NOW - 4 * H, to: NOW - 2 * H, value: 2 }]);
  assert.deepEqual(one.target[0], { from: NOW - 8 * H, to: NOW - 2 * H, value: 18 });
  assert.equal(one.target.filter(i => i.value === 18).length, 1);
  assert.equal(map.get(2).source, 'cloud');
  assert.deepEqual(curveSpan(map, { from, to }), { from: NOW - 6 * H, to, partial: true, since: NOW - 6 * H });
  // The gaps a report could fill: before the recording for room 1, the whole window for room 2.
  assert.deepEqual(gaps({ rooms: [{ id: 1 }], local, from, to }), [{ from, to: NOW - 2 * H }]);
  assert.deepEqual(gaps({ rooms: [{ id: 1 }, { id: 2 }], local, from, to }), [{ from, to }]);
  // A recording that stopped 20 minutes ago leaves a gap after its last value stands (15 minutes); a short one does not.
  const stopped = [[{ id: 1, temperature: [[NOW - 3 * H, 19], [NOW - 20 * M, 19]], target: [], heat: [] }]];
  assert.deepEqual(gaps({ rooms: [{ id: 1 }], local: stopped, from: NOW - 3 * H, to }),
    [{ from: NOW - 3 * H + 15 * M, to: NOW - 20 * M }]);
  assert.deepEqual(gaps({ rooms: [{ id: 1 }], local: stopped, from: NOW - 3 * H, to, min: 0 }).at(-1), { from: NOW - 5 * M, to });
});
