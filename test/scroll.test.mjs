import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// The renderer scripts are plain browser scripts: pull keepScroll out of the source and run it on a fake window
// whose scroll position is clamped to the page height, as a browser does while a container is emptied.
async function keepScrollOf(file) {
  const source = await readFile(new URL('../renderer/' + file, import.meta.url), 'utf8');
  const match = source.match(/function keepScroll\([\s\S]*?\n}\n/);
  assert.ok(match, file + ' defines keepScroll');
  const page = { height: 3000, x: 0, y: 0 };
  const window = {
    get scrollX() { return page.x; }, get scrollY() { return page.y; },
    scrollTo(x, y) { page.x = Math.min(x, 0); page.y = Math.min(y, Math.max(page.height - 800, 0)); },
  };
  const context = vm.createContext({ window });
  vm.runInContext(match[0] + '\nthis.keepScroll = keepScroll;', context);
  return { keepScroll: context.keepScroll, page, window };
}

for (const file of ['app.js', 'dashboard.js']) {
  test(file + ': a redraw that empties the page keeps the scroll position', async () => {
    const { keepScroll, page, window } = await keepScrollOf(file);
    page.y = 1200;
    keepScroll(() => { page.height = 0; window.scrollTo(0, window.scrollY); page.height = 3000; });
    assert.equal(page.y, 1200);
  });
}

test('app.js: a scrolling element inside the page keeps its position too, even when the redraw throws', async () => {
  const { keepScroll, page } = await keepScrollOf('app.js');
  const journal = { scrollTop: 90 };
  page.y = 500;
  assert.throws(() => keepScroll(() => { journal.scrollTop = 0; page.y = 0; throw new Error('boom'); }, journal, null), /boom/);
  assert.equal(journal.scrollTop, 90);
  assert.equal(page.y, 500);
});

test('every automatic redraw goes through keepScroll', async () => {
  const read = f => readFile(new URL('../renderer/' + f, import.meta.url), 'utf8');
  assert.match(await read('history.js'), /function renderHistory\(\) \{ keepScroll\(/);
  assert.match(await read('dashboard.js'), /function render\(s = current\) \{ keepScroll\(/);
  const app = await read('app.js');
  for (const name of ['renderRooms', 'renderDevices', 'renderAutopilot', 'renderLocal'])
    assert.match(app, new RegExp('function ' + name + '\\([^)]*\\) \\{ keepScroll\\('));
});
