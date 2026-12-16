import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../renderer/program-view.js', import.meta.url), 'utf8') + '\nthis.programWeek = programWeek;', context);
const week = (...args) => JSON.parse(JSON.stringify(context.programWeek(...args)));
const slot = (days, start, end, celsius = 20, delta = null) => ({ days, start, end, celsius, delta });
const block = (dayType, start, end, celsius) => ({ dayType, start, end, power: celsius === null ? 'OFF' : 'ON', celsius });
const brief = parts => parts.map(p => [p.source, p.from, p.to, p.celsius]);

test('slots replace the tado° blocks they cover; tado° keeps the gaps', () => {
  const cloud = { timetable: 0, blocks: [block('MONDAY_TO_SUNDAY', '06:00', '22:00', 19), block('MONDAY_TO_SUNDAY', '00:00', '06:00', 16),
    block('MONDAY_TO_SUNDAY', '22:00', '00:00', null)] };
  const [weekdays, weekend, ...rest] = week([slot([1, 2, 3, 4, 5], '05:00', '09:00', 21, 0.5), slot([1, 2, 3, 4, 5], '17:00', '18:00')], cloud);
  assert.equal(rest.length, 0);
  assert.deepEqual(weekdays.days, [1, 2, 3, 4, 5]);
  assert.deepEqual(brief(weekdays.applied), [['cloud', 0, 300, 16], ['program', 300, 540, 21], ['cloud', 540, 1020, 19],
    ['program', 1020, 1080, 20], ['cloud', 1080, 1320, 19], ['cloud', 1320, 1440, null]]);
  assert.equal(weekdays.cloud.length, 3, 'the whole tado° day stays available for the background');
  assert.deepEqual(weekend.days, [6, 0]);
  assert.ok(weekend.applied.every(p => p.source === 'cloud'));
});

test('an overnight slot runs on into the next day, over the week boundary too', () => {
  const groups = week([slot([0, 6], '22:00', '07:00')], null);
  const of = day => brief(groups.find(g => g.days.includes(day)).applied);
  assert.deepEqual(of(6), [['program', 1320, 1440, 20]]);
  assert.deepEqual(of(0), [['program', 0, 420, 20], ['program', 1320, 1440, 20]]);
  assert.deepEqual(of(1), [['program', 0, 420, 20]]);
  assert.deepEqual(of(2), []);
  assert.deepEqual(brief(week([slot([1], '22:00', '00:00')], null)[0].applied), [['program', 1320, 1440, 20]], 'ending at midnight leaves nothing for the next day');
});

test('each day takes its own tado° blocks', () => {
  const cloud = { timetable: 1, blocks: [block('MONDAY_TO_FRIDAY', '00:00', '00:00', 18), block('SATURDAY', '00:00', '00:00', 19), block('SUNDAY', '00:00', '00:00', 20)] };
  assert.deepEqual(week([slot([0, 1, 2, 3, 4, 5, 6], '08:00', '09:00')], cloud).map(g => [g.days, g.cloud[0].celsius]),
    [[[1, 2, 3, 4, 5], 18], [[6], 19], [[0], 20]]);
});

test('the editor names the rows that cannot be saved', () => {
  vm.runInContext('this.programProblem = programProblem;', context);
  const problem = slots => JSON.parse(JSON.stringify(context.programProblem(slots)));
  assert.equal(problem([slot([1], '07:00', '09:00'), slot([1], '09:00', '10:00'), slot([2], '07:00', '09:00')]), null);
  assert.equal(problem([slot([0, 1, 2, 3, 4, 5, 6], '00:00', '00:00')]), null);
  assert.deepEqual(problem([slot([1], '07:00', '09:00'), slot([1, 2], '08:00', '10:00')]), { rows: [0, 1], reason: 'overlap' });
  assert.deepEqual(problem([slot([6], '22:00', '07:00'), slot([0], '06:00', '08:00')]), { rows: [0, 1], reason: 'overlap' });
  assert.deepEqual(problem([slot([], '07:00', '09:00')]), { rows: [0], reason: 'days' });
  assert.deepEqual(problem([slot([1], '07:00', '07:00')]), { rows: [0], reason: 'sameTime' });
  assert.deepEqual(problem([slot([1], '07:00', '07:01')]), { rows: [0], reason: 'short' });
});
