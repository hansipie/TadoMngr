import { appendFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { localDate } from './client.mjs';

/* The "Communications" list, also kept on disk: one JSON line per finished exchange, in one file per day
   (`comm-YYYY-MM-DD.jsonl`, local date of the exchange), files older than 30 days deleted at start and at each change
   of day. Entries are written as Traffic records them, so with the same masking: never a header, a token or a password.
   Writing never blocks nor fails an exchange: lines are queued and appended in the background, and a disk error only
   drops them (the in-memory list is unaffected). */

const KEEP_DAYS = 30;
const MAX_PENDING = 2000;
const NAME = /^comm-(\d{4}-\d{2}-\d{2})\.jsonl$/;

export class CommLog {
  #pending = [];
  #writing = null;
  #prunedOn = null;
  constructor({ directory, keepDays = KEEP_DAYS, now = () => Date.now() }) {
    this.directory = directory; this.keepDays = keepDays; this.now = now;
  }

  #file(day) { return path.join(this.directory, `comm-${day}.jsonl`); }

  // Queues one entry; returns at once. Writes are serialised so that lines never interleave.
  add(entry) {
    let line;
    try { line = JSON.stringify(entry); } catch { return; }
    if (typeof line !== 'string') return;
    // A disk that does not keep up: the oldest waiting lines are dropped rather than memory growing without bound.
    if (this.#pending.length >= MAX_PENDING) this.#pending.shift();
    this.#pending.push({ day: localDate(new Date(Number.isFinite(entry?.at) ? entry.at : this.now())), line });
    this.#kick();
  }

  #kick() {
    if (this.#writing) return;
    // Lines queued just as the last batch ended are picked up by a new round.
    this.#writing = this.#drain().finally(() => { this.#writing = null; if (this.#pending.length) this.#kick(); });
  }

  // Resolves once everything queued so far is written (or dropped on error).
  async flush() { while (this.#writing) await this.#writing; }

  async #drain() {
    while (this.#pending.length) {
      const batch = this.#pending.splice(0);
      const today = localDate(new Date(this.now()));
      if (this.#prunedOn !== today) { this.#prunedOn = today; await this.prune().catch(() => {}); }
      const byDay = new Map();
      for (const { day, line } of batch) byDay.set(day, (byDay.get(day) ?? '') + line + '\n');
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        for (const [day, text] of byDay) await appendFile(this.#file(day), text, { mode: 0o600 });
      } catch { /* disk error: these lines are lost, the next ones are tried again */ }
    }
  }

  async prune(now = this.now()) {
    this.#prunedOn = localDate(new Date(now));
    const oldest = localDate(new Date(now - this.keepDays * 86400000));
    let names = [];
    try { names = await readdir(this.directory); } catch { return; }
    for (const name of names) {
      const match = NAME.exec(name);
      if (match && match[1] < oldest) await rm(path.join(this.directory, name), { force: true }).catch(() => {});
    }
  }
}
