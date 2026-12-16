import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { programFileName, programSlots, programText, readProgram, writeProgram } from '../src/program-file.mjs';

const program = { timeZone: 'Europe/Paris', slots: [
  { days: [1, 2, 3, 4, 5], start: '07:00', end: '09:00', celsius: 20, delta: 0.5 },
  { days: [0, 6], start: '22:00', end: '06:00', celsius: 17.5, delta: null },
] };
const invalid = { code: 'PROGRAM_FILE_INVALID' };

test('an exported schedule is read back as it was, and names neither the home nor the room', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tadomngr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'salon.json');
  await writeProgram(file, { ...program, generation: 'CLASSIC', room: 'Salon' });
  assert.deepEqual(Object.keys(JSON.parse(await readFile(file, 'utf8'))), ['type', 'version', 'timeZone', 'slots']);
  assert.deepEqual(await readProgram(file), program.slots);
  await assert.rejects(readProgram(path.join(dir, 'none.json')), { code: 'PROGRAM_FILE_READ' });
  await assert.rejects(writeProgram(path.join(dir, 'none', 'x.json'), program), { code: 'PROGRAM_FILE_WRITE' });
  await writeFile(file, ' '.repeat(70000));
  await assert.rejects(readProgram(file), invalid);
});

test('a file that is not a valid schedule is refused whole', () => {
  const change = patch => JSON.stringify({ ...JSON.parse(programText(program)), ...patch });
  for (const text of ['', 'null', '[]', '{"slots":[]}', change({ type: 'other' }), change({ version: 2 }), change({ slots: [] }), change({ slots: 'x' }), change({ slots: [null] }),
    change({ slots: [{ ...program.slots[0], celsius: 45 }] }), change({ slots: [{ ...program.slots[0], start: '7h' }] }),
    change({ slots: [program.slots[0], program.slots[0]] })]) assert.throws(() => programSlots(text), invalid, text);
  const { delta, ...bare } = program.slots[0];
  assert.equal(programSlots(change({ slots: [{ ...bare, extra: '<b>' }] }))[0].delta, null);
  assert.equal('extra' in programSlots(change({ slots: [{ ...bare, extra: 1 }] }))[0], false);
});

test('the file name offered holds no path', () => {
  assert.equal(programFileName('programmation', 'Chambre d’Élo / ../2'), 'programmation-chambre-d-élo-2.json');
  assert.equal(programFileName('schedule', null), 'schedule.json');
});
