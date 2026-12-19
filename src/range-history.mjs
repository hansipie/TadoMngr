import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { ProtocolError } from './transport.mjs';
import { localDate } from './client.mjs';
import { HistoryHealth } from './history-health.mjs';

/* Range history: the thresholds a pilot (HomeKit or cloud) actually applied, one file per home and day, so the charts
   can show the range in force at each moment rather than only the setpoint sent to tado°.
   A sample lists the rooms under a range; it stands until the next sample, and at most until its own `u` (the pilot's
   next pass plus a margin): when Tado° Manager stops, the band stops too. An empty sample ends the bands at once.
   Written when the ranges change, or every 5 minutes otherwise. */

const EVERY = 5 * 60000;
const KEEP_DAYS = 400;

export class RangeHistory {
  #last = new Map();
  health = new HistoryHealth();
  constructor({ directory }) { this.directory = directory; }

  #file(homeId, day) { return path.join(this.directory, `${homeId}-${day}.jsonl`); }

  // ranges: { roomId: { min, max } } applied at this pass. holdMs: how long the sample stands without a next one.
  async record(homeId, ranges, at = Date.now(), holdMs = EVERY) {
    if (!Number.isSafeInteger(homeId) || homeId < 0) return false;
    const r = Object.entries(ranges ?? {})
      .map(([id, range]) => ({ i: Number(id), lo: range?.min, hi: range?.max,
        ...(Number.isFinite(range?.until) ? { u: range.until } : {}) }))
      .filter(s => Number.isSafeInteger(s.i) && Number.isFinite(s.lo) && Number.isFinite(s.hi) && s.lo < s.hi)
      .sort((a, b) => a.i - b.i);
    const key = JSON.stringify(r);
    const last = this.#last.get(homeId);
    // Nothing to say: no range now and none before (or already closed).
    if (!r.length && (!last || last.key === key)) { this.health.idle(); return false; }
    if (last && last.key === key && at - last.at < EVERY) return false;
    this.#last.set(homeId, { key, at });
    try {
      await this.health.write(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await appendFile(this.#file(homeId, localDate(new Date(at))), JSON.stringify({ at, u: at + holdMs, r }) + '\n', { mode: 0o600 });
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

  // { roomId: [{ from, to, min, max }] } for a day, never beyond now; contiguous intervals with the same thresholds merge.
  async day(homeId, date, now = Date.now()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ProtocolError('INVALID_DATE');
    const text = await this.health.read(date, () => readFile(this.#file(homeId, date), 'utf8'));
    const samples = text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(s => s && Number.isFinite(s.at) && Number.isFinite(s.u) && Array.isArray(s.r)).sort((a, b) => a.at - b.at);
    const [y, m, d] = date.split('-').map(Number);
    const to = new Date(y, m - 1, d + 1).getTime();
    const rooms = {};
    samples.forEach((s, n) => {
      const end = Math.min(samples[n + 1]?.at ?? s.u, s.u, to, now);
      if (end <= s.at) return;
      for (const { i, lo, hi, u } of s.r) {
        const to = Number.isFinite(u) ? Math.min(end, u) : end;
        if (to <= s.at) continue;
        if (!Number.isSafeInteger(i) || !Number.isFinite(lo) || !Number.isFinite(hi)) continue;
        const list = rooms[i] ??= [];
        const prev = list.at(-1);
        if (prev && prev.to === s.at && prev.min === lo && prev.max === hi) prev.to = to;
        else list.push({ from: s.at, to, min: lo, max: hi });
      }
    });
    return rooms;
  }
}
