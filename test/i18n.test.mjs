import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { LANGUAGES, LanguageFile, languageOf, localeOf, translator, validLanguage } from '../src/i18n.mjs';

const tempFile = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'tadomngr-language-')), 'ui-language.json');

test('the language choice is kept, and none is stored until the user makes one', async () => {
  const file = await tempFile();
  assert.equal(await new LanguageFile({ file }).load(), null);
  for (const language of LANGUAGES) {
    assert.equal(await new LanguageFile({ file }).save(language), language);
    assert.equal(await new LanguageFile({ file }).load(), language);
  }
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { language: 'fr' });
});

test('an unknown or damaged language is ignored, and never saved', async () => {
  const file = await tempFile();
  await writeFile(file, '{"language":"de"}');
  assert.equal(await new LanguageFile({ file }).load(), null);
  await writeFile(file, 'not json');
  assert.equal(await new LanguageFile({ file }).load(), null);
  for (const bad of ['de', '', null, undefined, 1, {}]) {
    assert.throws(() => validLanguage(bad), { code: 'INVALID_PARAMETER' });
    await assert.rejects(new LanguageFile({ file }).save(bad), { code: 'INVALID_PARAMETER' });
  }
  assert.equal(await readFile(file, 'utf8'), 'not json');
});

test('without a choice, a French system locale gives French, any other English', () => {
  for (const locale of ['fr', 'fr-FR', 'fr-CA', 'FR-be']) assert.equal(languageOf(locale), 'fr');
  for (const locale of ['en-US', 'de-DE', 'fry', '', null, undefined]) assert.equal(languageOf(locale), 'en');
  assert.equal(localeOf('fr'), 'fr-FR');
  assert.equal(localeOf('en'), 'en-GB');
});

test('main-process texts: placeholders, plurals, and English for a missing text or language', () => {
  const fr = translator('fr'), en = translator('en');
  assert.equal(fr('where.home', { home: 'Chez nous' }), 'Maison : Chez nous');
  assert.equal(en('where.home', { home: 'Our flat' }), 'Home: Our flat');
  assert.equal(fr('quota.detail', { remaining: 1 }), 'Il reste 1 requête aujourd’hui sur ce compte tado° (tous appareils et applications confondus).');
  assert.equal(en('quota.detail', { remaining: 2 }), '2 requests left today on this tado° account (all devices and apps together).');
  assert.equal(translator('de')('tray.quit'), 'Quit Tado° Manager');
  assert.equal(fr('no.such.key'), 'no.such.key');
});

// Both dictionaries of a file must have the same keys, so that switching never shows a key or the other language.
async function pageDictionaries() {
  const code = await readFile(new URL('../renderer/i18n.js', import.meta.url), 'utf8');
  const storage = new Map();
  const context = {
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { language: 'fr-FR' },
    document: { documentElement: { lang: '' }, querySelectorAll: () => [] },
  };
  vm.createContext(context);
  vm.runInContext(code + '\n;globalThis.exported = { TEXT, t, lang, setLanguage, locale };', context);
  return context.exported;
}

test('the page follows the system locale, then the stored choice; both languages have the same texts', async () => {
  const page = await pageDictionaries();
  assert.equal(page.lang, 'fr');
  assert.deepEqual(Object.keys(page.TEXT.fr).sort(), Object.keys(page.TEXT.en).sort());
  assert.equal(page.t('room.name', { id: 3 }), 'Pièce 3');
  assert.equal(page.t('devices.count', { n: 1 }), '1 appareil');
  assert.equal(page.t('devices.count', { n: 2 }), '2 appareils');
  page.setLanguage('en');
  assert.equal(page.t('devices.count', { n: 0 }), '0 devices');
  assert.equal(page.t('devices.count', { n: 1 }), '1 device');
  assert.equal(page.locale(), 'en-GB');
  page.setLanguage('de');
  assert.equal(page.t('room.name', { id: 3 }), 'Room 3');
});

test('the main process has the same texts in both languages', async () => {
  const code = await readFile(new URL('../src/i18n.mjs', import.meta.url), 'utf8');
  const keys = language => [...code.slice(code.indexOf(`  ${language}: {`)).split('\n  },')[0].matchAll(/^    '([^']+)':/gm)].map(m => m[1]).sort();
  assert.ok(keys('fr').length > 50);
  assert.deepEqual(keys('fr'), keys('en'));
});

test('every text the main process names exists in both languages', async () => {
  const code = await readFile(new URL('../electron/main.mjs', import.meta.url), 'utf8');
  const keys = new Set([...code.matchAll(/(?<![\w.])t\(([^()]*)/g)].flatMap(([, args]) => [...args.matchAll(/'([a-zA-Z]+\.[\w.]+)'/g)].map(m => m[1])));
  assert.ok(keys.has('roomProgram.confirm') && keys.size > 30);
  for (const language of ['fr', 'en']) assert.deepEqual([...keys].filter(key => translator(language)(key) === key), [], language);
});
