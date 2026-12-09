import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';

/* Journal of every heating change made locally (by the autopilot or by hand in local mode).
   It is what the reconciliation will show when internet comes back. One JSON object per line;
   no credential and no address, only home, room, reason and setting. Trimmed to its last entries. */

const REASONS = new Set(['programme', 'absence', 'fenetre', 'hors-gel', 'seuils', 'manuel']);
const MAX_LINES = 5000;

export class Journal {
  #lines = null;
  constructor({ file, now = () => Date.now() }) { this.file = file; this.now = now; }

  async #load() {
    if (this.#lines) return this.#lines;
    let text = '';
    try { text = await readFile(this.file, 'utf8'); } catch { /* none yet */ }
    this.#lines = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter(e => e && Number.isFinite(e.at));
    return this.#lines;
  }

  async add({ home, room, name = '', reason, power, celsius = null, ok = true, error = null }) {
    if (!REASONS.has(reason) || !['ON', 'OFF'].includes(power)) throw new TypeError('Invalid journal entry');
    const entry = { at: this.now(), home, room, name: String(name).slice(0, 120), reason, power,
      celsius: power === 'ON' && Number.isFinite(celsius) ? celsius : null, ok: ok === true,
      ...(error ? { error: String(error).slice(0, 60) } : {}) };
    const lines = await this.#load();
    lines.push(entry);
    if (lines.length > MAX_LINES) {
      lines.splice(0, lines.length - MAX_LINES);
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, lines.map(l => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
      await rename(temporary, this.file);
    } else await appendFile(this.file, JSON.stringify(entry) + '\n', { mode: 0o600 });
    return entry;
  }

  // Most recent first; `since` keeps only what happened after a moment (e.g. the loss of internet).
  async list({ limit = 50, since = null } = {}) {
    const lines = await this.#load();
    return lines.filter(e => since === null || e.at >= since).slice(-Math.max(1, Math.min(limit, 500))).reverse();
  }
}

/* Changes made locally during a period, one line per room: the last setting sent, how many changes,
   and whether some failed (a failed write may still have reached the bridge). */
export async function changesSince(journal, since, until = null) {
  const entries = (await journal.list({ limit: 500, since })).filter(e => until === null || e.at <= until).reverse();
  const rooms = new Map();
  for (const e of entries) {
    const key = `${e.home}:${e.room}`;
    const room = rooms.get(key) ?? { home: e.home, room: e.room, name: e.name, count: 0, failed: 0 };
    room.count++; if (!e.ok) room.failed++;
    room.name = e.name || room.name;
    room.last = { at: e.at, power: e.power, celsius: e.celsius, reason: e.reason, ok: e.ok };
    rooms.set(key, room);
  }
  return [...rooms.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}
