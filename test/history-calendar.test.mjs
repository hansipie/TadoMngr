import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../renderer/history.js', import.meta.url), 'utf8');

function openHistory() {
  let now = new Date(2026, 11, 4, 23, 59).getTime();
  const elements = new Map(), requests = [], intervals = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', min: '', max: '', hidden: false, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      setAttribute() {},
    });
    return elements.get(id);
  }
  const context = vm.createContext({
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
    },
    $: element, window: element('window'), activeHome: { id: 1, generation: 'CLASSIC' },
    setInterval(callback) { intervals.push(callback); },
    run: work => work(), t: key => key, locale: () => 'en', say() {}, updateCosts() {}, pullLive() {},
    async call(method, home, generation, day) {
      assert.equal(method, 'history');
      requests.push(day);
      return [];
    },
  });
  vm.runInContext(source + '\nrenderHistory = () => {};', context);
  return {
    day: element('day'), history: element('history'), requests,
    open: element('tab-history').listeners.click,
    next: element('day-next').listeners.click,
    focus: element('window').listeners.focus,
    tick: intervals[0],
    midnight() { now = new Date(2026, 11, 5, 0, 0).getTime(); },
    async settle() { await Promise.resolve(); },
  };
}

test('open history rolls over at midnight and loads the new day once', async () => {
  const view = openHistory();
  view.open();
  await view.settle();
  view.midnight();
  view.tick();
  await view.settle();
  view.tick();
  assert.equal(view.day.max, '2026-12-05');
  assert.equal(view.day.min, '2025-12-04');
  assert.equal(view.day.value, '2026-12-05');
  assert.deepEqual(view.requests, ['2026-12-04', '2026-12-05']);
});

test('returning to the history tab after midnight loads the new day', async () => {
  const view = openHistory();
  view.open();
  await view.settle();
  view.history.hidden = true;
  view.midnight();
  view.focus();
  assert.equal(view.day.max, '2026-12-05');
  assert.deepEqual(view.requests, ['2026-12-04']);
  view.open();
  assert.deepEqual(view.requests, ['2026-12-04', '2026-12-05']);
});

test('an older selection stays in place and the new day is reachable via next', () => {
  const view = openHistory();
  view.day.value = '2026-12-03';
  view.midnight();
  view.focus();
  assert.equal(view.day.value, '2026-12-03');
  assert.deepEqual(view.requests, []);
  view.next();
  view.next();
  assert.equal(view.day.value, '2026-12-05');
  assert.deepEqual(view.requests, ['2026-12-04', '2026-12-05']);
});
