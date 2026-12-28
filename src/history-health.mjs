/* Whether a history store (local-history, range-history, power-history, weather-history) can write and read its files. A failure never stops the pilot:
   it is kept here for the page to say it, until the same operation succeeds again. Codes only (ENOSPC, EACCES…). */

const codeOf = error => (/^[A-Z][A-Z0-9_]{1,39}$/.test(error?.code ?? '') ? error.code : 'INTERNAL_ERROR');

export class HistoryHealth {
  #write = null;
  #reads = new Map(); // date → code

  async write(work) {
    try { await work(); this.#write = null; } catch (error) { this.#write = codeOf(error); throw error; }
  }
  // Nothing left to write: an earlier failure no longer matters.
  idle() { this.#write = null; }
  // The text of a day's file. No file is a day without data, not a failure; anything else is, and reads as empty.
  async read(date, work) {
    try {
      const text = await work();
      this.#reads.delete(date);
      return text;
    } catch (error) {
      if (error?.code === 'ENOENT') this.#reads.delete(date);
      else this.#reads.set(date, codeOf(error));
      return '';
    }
  }
  status(date) { return { write: this.#write, read: this.#reads.get(date) ?? null }; }
}
