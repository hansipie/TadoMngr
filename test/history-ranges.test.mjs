import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../renderer/history.js', import.meta.url), 'utf8');

/* Today's chart is loaded once; the thresholds are Tado° Manager's own record, written by the pilot afterwards.
   The minute tick must read them again (without any tado° request), not wait for the "Charger" button. */
function openToday(recorded) {
  const now = new Date(2026, 11, 4, 12, 0).getTime();
  const elements = new Map(), requests = [], intervals = [], timers = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', min: '', max: '', hidden: false, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      setAttribute() {},
    });
    return elements.get(id);
  }
  const room = { id: 7, temperature: [], target: [], heat: [], humidity: [], ranges: [] };
  const context = vm.createContext({
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    $: element, window: element('window'), activeHome: { id: 1, generation: 'CLASSIC' },
    setInterval(callback) { intervals.push(callback); },
    setTimeout(callback) { timers.push(callback); return timers.length; },
    run: work => work(), t: key => key, locale: () => 'en', say() {}, updateCosts() {}, pullLive() {},
    async call(method, ...args) {
      requests.push(method);
      if (method === 'history') return [room];
      if (method === 'historyRanges') return recorded.value;
      throw new Error('unexpected ' + method);
    },
  });
  vm.runInContext(source + '\nrenderHistory = () => {};', context);
  return {
    requests, timers, room, tick: intervals[0], open: element('tab-history').listeners.click,
    async settle() { for (let i = 0; i < 5; i++) await Promise.resolve(); },
  };
}

test('a threshold recorded after today was loaded shows at the next tick, without a tado° request', async () => {
  const recorded = { value: {} };
  const view = openToday(recorded);
  view.open();
  await view.settle();
  assert.equal(view.room.ranges.length, 0);
  recorded.value = { 7: [{ from: 1000, to: 2000, min: 19, max: 21 }] };
  view.tick();
  await view.settle();
  assert.equal(JSON.stringify(view.room.ranges), JSON.stringify([{ from: 1000, to: 2000, min: 19, max: 21 }]));
  assert.deepEqual(view.requests.filter(m => m === 'history'), ['history'], 'no second tado° read');
  assert.equal(view.timers.length, 1, 'a redraw is scheduled');
});

test('a band the live feed added beyond the record is kept when the record is read again', async () => {
  const recorded = { value: { 7: [{ from: 1000, to: 2000, min: 19, max: 21 }] } };
  const view = openToday(recorded);
  view.open();
  await view.settle();
  view.room.ranges = [{ from: 1000, to: 2000, min: 19, max: 21 }, { from: 2500, to: 3000, min: 19, max: 21 }];
  view.tick();
  await view.settle();
  assert.equal(view.room.ranges.length, 2);
});

test('a recorded band the live feed has stretched is not cut back to the record', async () => {
  const recorded = { value: { 7: [{ from: 1000, to: 2000, min: 19, max: 21 }] } };
  const view = openToday(recorded);
  view.open();
  await view.settle();
  view.room.ranges = [{ from: 1000, to: 3000, min: 19, max: 21 }];
  view.tick();
  await view.settle();
  assert.equal(JSON.stringify(view.room.ranges), JSON.stringify([{ from: 1000, to: 3000, min: 19, max: 21 }]));
});
