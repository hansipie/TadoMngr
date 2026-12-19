import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { ProtocolError } from './transport.mjs';
import { localDate } from './client.mjs';
import { HistoryHealth } from './history-health.mjs';

/* Local history: what the bridge reported, one file per home and day. Written by the autopilot in local mode, and from
   the real-time feed in cloud mode (for the dashboard's curves; the cloud "Historique" still reads tado°'s reports).
   Read back in the same shape as a tado° dayReport, so the "Historique" view works without internet.
   A sample is written when something changed, or every 5 minutes otherwise. */

const EVERY = 5 * 60000;
const KEEP_DAYS = 400;
const GAP = 15 * 60000;

const round = v => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

export class LocalHistory {
  #last = new Map();
  health = new HistoryHealth();
  constructor({ directory }) { this.directory = directory; }

  #file(homeId, day) { return path.join(this.directory, `${homeId}-${day}.jsonl`); }

  // flags: per room { away, window } from the autopilot.
  async record(homeId, rooms, flags = {}, at = Date.now()) {
    if (!Number.isSafeInteger(homeId) || homeId < 0) return false;
    const sample = rooms.map(r => ({ i: r.id, c: round(r.current), h: round(r.humidity),
      p: r.power === 'OFF' ? 0 : r.power === 'ON' ? 1 : null, t: round(r.target), x: r.heating === true ? 1 : 0,
      a: flags[r.id]?.away ? 1 : 0, w: flags[r.id]?.window ? 1 : 0 }));
    const key = JSON.stringify(sample);
    const last = this.#last.get(homeId);
    if (last && last.key === key && at - last.at < EVERY) return false;
    this.#last.set(homeId, { key, at });
    try {
      await this.health.write(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await appendFile(this.#file(homeId, localDate(new Date(at))), JSON.stringify({ at, r: sample }) + '\n', { mode: 0o600 });
      });
    } catch (error) {
      // Not written: the next pass tries again, rather than in 5 minutes.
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

  /* Rooms of a day, shaped like parseDayReport: points for measures, intervals for setpoint, heating and state.
     A sample stands until the next one, or for 15 minutes at most (no data beyond means a gap). */
  async day(homeId, date, rooms) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ProtocolError('INVALID_DATE');
    const text = await this.health.read(date, () => readFile(this.#file(homeId, date), 'utf8'));
    const samples = text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(s => s && Number.isFinite(s.at) && Array.isArray(s.r)).sort((a, b) => a.at - b.at);
    const [y, m, d] = date.split('-').map(Number);
    const from = new Date(y, m - 1, d).getTime(), to = new Date(y, m - 1, d + 1).getTime();
    return rooms.map(room => {
      const series = samples.map((s, n) => {
        const v = s.r.find(r => r.i === room.id);
        const end = Math.min(samples[n + 1]?.at ?? s.at + GAP, s.at + GAP, to);
        return v ? { at: s.at, end, v } : null;
      }).filter(Boolean);
      const intervals = value => series.map(s => ({ from: s.at, to: s.end, value: value(s.v) }))
        .filter(i => i.value !== undefined && i.to > i.from);
      return { id: room.id, name: room.name, from, to, hoursInDay: Math.round((to - from) / 3600000), local: true,
        temperature: series.filter(s => Number.isFinite(s.v.c)).map(s => [s.at, s.v.c]),
        humidity: series.filter(s => Number.isFinite(s.v.h)).map(s => [s.at, s.v.h]),
        target: intervals(v => (v.p === 0 ? null : Number.isFinite(v.t) ? v.t : undefined)),
        // HomeKit only says whether the room heats, not how strongly: shown as one level.
        heat: intervals(v => (v.x ? 2 : 0)),
        stripes: intervals(v => (v.w ? 'OPEN_WINDOW_DETECTED' : v.a ? 'AWAY' : undefined)),
        connected: intervals(v => (v.c === null ? false : undefined)),
        weather: { condition: [], sunny: [] } };
    });
  }
}
