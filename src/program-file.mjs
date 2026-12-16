import { readFile, stat, writeFile } from 'node:fs/promises';
import { roomProgram } from './room-program.mjs';
import { ProtocolError } from './transport.mjs';

/* A room's weekly schedule in a file of its own, to keep it or copy it to another room. Readable JSON: the slots and the
   time zone they were written in, nothing about the home, the room or the account. Times are clock times: they are
   taken as they are in the home that imports them. */
const TYPE = 'tadomngr-room-program', VERSION = 1, MAX_BYTES = 64 * 1024;

export const programText = program => JSON.stringify({ type: TYPE, version: VERSION, ...roomProgram(program) }, null, 2) + '\n';

export function programSlots(text) {
  try {
    const { type, version, timeZone, slots } = JSON.parse(text);
    if (type !== TYPE || version !== VERSION) throw new Error();
    // A file edited by hand may leave the margin out: a fixed setpoint.
    return roomProgram({ timeZone, slots: slots.map(slot => ({ ...slot, delta: slot.delta ?? null })) }).slots;
  } catch { throw new ProtocolError('PROGRAM_FILE_INVALID'); }
}

export async function writeProgram(file, program) {
  const text = programText(program);
  try { await writeFile(file, text); } catch { throw new ProtocolError('PROGRAM_FILE_WRITE'); }
}
export async function readProgram(file) {
  let text;
  try {
    if ((await stat(file)).size > MAX_BYTES) throw new ProtocolError('PROGRAM_FILE_INVALID');
    text = await readFile(file, 'utf8');
  } catch (error) { throw error instanceof ProtocolError ? error : new ProtocolError('PROGRAM_FILE_READ'); }
  return programSlots(text);
}
// The name offered for the file; a room's name can hold characters a file name cannot.
export const programFileName = (prefix, room) =>
  [prefix, String(room ?? '').normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase()].filter(Boolean).join('-') + '.json';
