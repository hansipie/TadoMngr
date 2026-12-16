import assert from 'node:assert/strict';
import test from 'node:test';
import { activeRoomSlot, roomProgram, slotLeaseSeconds } from '../src/room-program.mjs';
import { validSettings } from '../src/autopilot.mjs';

const slot = (days, start, end, celsius = 20, delta = null) => ({ days, start, end, celsius, delta });
const utc = text => Date.parse(text + 'Z');
test('weekly overnight slots include the next day, and never leak at the boundary', () => {
  const p = roomProgram({ timeZone: 'Europe/Athens', slots: [slot([6], '22:00', '07:00', 17), slot([0], '07:00', '12:00', 20.5, 0.5)] });
  assert.equal(activeRoomSlot(p, utc('2026-12-19T23:00:00')).celsius, 17);
  assert.equal(activeRoomSlot(p, utc('2026-12-20T05:00:00')).delta, 0.5);
  assert.equal(activeRoomSlot(p, utc('2026-12-20T10:00:00')), null);
});
test('overlap through midnight, invalid inputs and out-of-bounds thresholds are refused', () => {
  const p = slots => roomProgram({ timeZone: 'Europe/Athens', slots });
  const rejects = [
    [slot([6], '22:00', '07:00'), slot([0], '06:00', '07:00')],
    [slot([], '22:00', '07:00')], [slot([1], '22:00', '22:00')], [slot([1], '22:00', '07:00', 5, 0.5)], [null],
  ];
  for (const slots of rejects) assert.throws(() => p(slots), { code: 'INVALID_ROOM_PROGRAM' });
  assert.deepEqual(validSettings({ programs: { '42:7': { generation: 'CLASSIC', timeZone: 'bad', slots: rejects[0] } } }).programs, {});
});
test('a clock advancing for daylight saving cannot make a command outlast its slot', () => {
  const p = roomProgram({ timeZone: 'Europe/Paris', slots: [slot([0], '01:00', '03:30')] });
  const at = utc('2026-03-29T00:45:00');
  const current = activeRoomSlot(p, at);
  assert.equal(slotLeaseSeconds(p, at, current.key, 5400), 2700);
});
