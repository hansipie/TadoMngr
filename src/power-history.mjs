import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { ProtocolError } from './transport.mjs';
import { localDate } from './client.mjs';
import { HistoryHealth } from './history-health.mjs';

/* Power history: the exact heating power (0-100 %) tado° gives in the live state of the rooms, one file per home and
   day. tado°'s day reports only keep a level (none, low, medium, high), so the percentage is recorded here, each time
   Tado° Manager reads the rooms from the cloud anyway: no request is made for it, and the readings can be far apart.
   Kept apart from the local history, whose samples also stand for the temperature, the setpoint and the heating. */

const EVERY = 5 * 60000;
const KEEP_DAYS = 400;
const valid = p => Number.isFinite(p) && p >= 0 && p <= 100;

export class PowerHistory {
  #last = new Map();
  health = new HistoryHealth();
  constructor({ directory }) { this.directory = directory; }

  #file(homeId, day) { return path.join(this.directory, `${homeId}-${day}.jsonl`); }

  // rooms: a cloud reading (TadoClient). An offline room has no current value: left out.
  async record(homeId, rooms, at = Date.now()) {
    if (!Number.isSafeInteger(homeId) || homeId < 0) return false;
    const r = rooms.filter(room => room.type === 'HEATING' && room.online && Number.isSafeInteger(room.id) && valid(room.heatingPower))
      .map(room => ({ i: room.id, p: room.heatingPower }));
    if (!r.length) { this.health.idle(); return false; }
    const key = JSON.stringify(r);
    const last = this.#last.get(homeId);
    if (last && last.key === key && at - last.at < EVERY) return false;
    this.#last.set(homeId, { key, at });
    try {
      await this.health.write(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await appendFile(this.#file(homeId, localDate(new Date(at))), JSON.stringify({ at, r }) + '\n', { mode: 0o600 });
      });
    } catch (error) {
      // Not written: the next reading tries again.
      if (last) this.#last.set(homeId, last); else this.#last.delete(homeId);
      throw error;
    }
    return true;
  }

  async prune(now = Date.now()) {
    const oldest = localDate(new Date(now - KEEP_DAYS * 86400000));
    let names = [];
    try { names = await readdir(this.directory); } catch { return; }
    for (const name of names) {
      const match = /^\d+-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (match && match[1] < oldest) await rm(path.join(this.directory, name), { force: true });
    }
  }

  // { roomId: [[at, percent]] } for a day, oldest first. Each value is a single reading: nothing is known in between.
  async day(homeId, date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ProtocolError('INVALID_DATE');
    const text = await this.health.read(date, () => readFile(this.#file(homeId, date), 'utf8'));
    const samples = text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(s => s && Number.isFinite(s.at) && Array.isArray(s.r)).sort((a, b) => a.at - b.at);
    const rooms = {};
    for (const s of samples) {
      for (const v of s.r) if (Number.isSafeInteger(v?.i) && valid(v.p)) (rooms[v.i] ??= []).push([s.at, v.p]);
    }
    return rooms;
  }
}
