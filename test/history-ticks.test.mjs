import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

/* The time axis of the history charts: its marks fall on round hours of the local clock. Checked in a time zone with
   daylight saving, in a child process (the zone of a running process cannot be changed reliably). */
const source = await readFile(new URL('../renderer/history.js', import.meta.url), 'utf8');
const body = source.match(/\nfunction hourTicks[\s\S]*?\n}\n/)[0];

test('history marks fall on round hours, even when tado° starts the day before midnight', () => {
  const script = `
    const vm = require('node:vm');
    const context = vm.createContext({});
    vm.runInContext(${JSON.stringify(body)}, context);
    const show = ticks => ticks.map(t => { const d = new Date(t); return d.getDate() + ' ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); });
    const day = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
    console.log(JSON.stringify([
      show(context.hourTicks(day(2026, 12, 8, 23, 45), day(2026, 12, 10, 0, 0))),
      show(context.hourTicks(day(2026, 3, 29), day(2026, 3, 30))),
      show(context.hourTicks(day(2026, 10, 25), day(2026, 10, 26))),
      show(context.hourTicks(day(2026, 12, 9, 14, 37), day(2026, 12, 9, 20, 10))),
    ]));`;
  const [normal, spring, autumn, part] = JSON.parse(execFileSync(process.execPath, ['-e', script],
    { env: { ...process.env, TZ: 'Europe/Helsinki' }, encoding: 'utf8' }));
  assert.deepEqual(normal, ['9 0:00', '9 3:00', '9 6:00', '9 9:00', '9 12:00', '9 15:00', '9 18:00', '9 21:00', '10 0:00']);
  // 29 March: 03:00 does not exist (clocks go from 3 to 4); 25 October: 03:00 happens twice.
  assert.deepEqual(spring, ['29 0:00', '29 6:00', '29 9:00', '29 12:00', '29 15:00', '29 18:00', '29 21:00', '30 0:00']);
  assert.deepEqual(autumn, ['25 0:00', '25 3:00', '25 3:00', '25 6:00', '25 9:00', '25 12:00', '25 15:00', '25 18:00', '25 21:00', '26 0:00']);
  assert.deepEqual(part, ['9 15:00', '9 18:00']);
});
