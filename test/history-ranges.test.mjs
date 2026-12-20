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
    run: work => work(), t: (key, values) => key + (values ? JSON.stringify(values) : ''), locale: () => 'en', say() {}, updateCosts() {}, pullLive() {},
    async call(method, ...args) {
      requests.push(method);
      if (method === 'history') return [room];
      if (method === 'historyRanges') {
        if (recorded.error) throw recorded.error;
        return recorded.value;
      }
      if (method === 'historyPower') return recorded.power ?? {};
      throw new Error('unexpected ' + method);
    },
  });
  vm.runInContext(source + '\nrenderHistory = () => {};', context);
  return {
    requests, timers, room, tick: intervals[0], open: element('tab-history').listeners.click,
    eval: code => vm.runInContext(code, context),
    async settle() { for (let i = 0; i < 10; i++) await Promise.resolve(); },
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

test('a heating power recorded after today was loaded shows at the next tick, even if the thresholds cannot be read', async () => {
  const recorded = { value: {} };
  const view = openToday(recorded);
  view.open();
  await view.settle();
  recorded.error = new Error('unreadable');
  recorded.power = { 7: [[1000, 42]] };
  view.tick();
  await view.settle();
  assert.equal(JSON.stringify(view.room.power), '[[1000,42]]');
  assert.equal(view.timers.length, 1, 'a redraw is scheduled');
  view.tick();
  await view.settle();
  assert.equal(view.requests.filter(m => m === 'history').length, 1, 'no second tado° read');
});

test('the heating power completes the level, with the readings of the same interval only', () => {
  const view = openToday({ value: {} }), MIN = 60000;
  view.eval(`t = (key, v) => ({ 'history.power': v?.value + ' %', 'history.powerRange': v?.min + '-' + v?.max + ' %',
    'history.levelPower': v?.level + ' (' + v?.power + ')', 'history.heatBlock': v?.level })[key] ?? key.split('.').at(-1)`);
  const room = { heat: [{ from: 0, to: 30 * MIN, value: 2 }, { from: 30 * MIN, to: 60 * MIN, value: 0 }, { from: 60 * MIN, to: 90 * MIN, value: 1 }],
    power: [[10 * MIN, 35], [28 * MIN, 48], [100 * MIN, 0]] };
  const at = minute => view.eval(`heatAt(${JSON.stringify(room)}, ${minute * MIN})`);
  assert.equal(at(12), '2 (35 %)');
  assert.equal(at(31), '0', 'the reading before the change of level is left out');
  assert.equal(at(70), '1', 'no reading');
  assert.equal(at(95), '0 %', 'no level');
  assert.equal(at(200), '—');
  assert.equal(view.eval(`heatBlocks(${JSON.stringify(room)}).map(b => b.title).join('|')`), '2 (35-48 %)|1');
});
