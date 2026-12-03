import { EventEmitter } from 'node:events';
import { connect } from 'node:tls';
import { readFile, rename, writeFile } from 'node:fs/promises';

/* Internet watch for the automatic switch between cloud and local mode.
   The probe opens a TLS connection to the tado° API host and closes it once the handshake succeeds:
   no HTTP request is sent, so it costs nothing on the tado° daily quota. */

export const PROBE_HOST = 'my.tado.com';

export function tlsProbe(host = PROBE_HOST, timeoutMs = 5000) {
  return new Promise(resolve => {
    let done = false;
    const finish = ok => { if (done) return; done = true; socket.destroy(); resolve(ok); };
    const socket = connect({ host, port: 443, servername: host, timeout: timeoutMs }, () => finish(socket.authorized));
    socket.on('error', () => finish(false));
    socket.on('timeout', () => finish(false));
  });
}

/* Online after one successful probe, offline after `failures` failures in a row (about a minute with the
   default timings: a failed probe is retried after 20 s instead of 60 s). Emits 'change' with { online }. */
export class Monitor extends EventEmitter {
  #timer = null;
  #checking = false;
  constructor({ probe = () => tlsProbe(), intervalMs = 60000, retryMs = 20000, failures = 3, now = () => Date.now() } = {}) {
    super();
    Object.assign(this, { probe, intervalMs, retryMs, failures, now });
    this.online = null; this.since = null; this.failed = 0;
  }
  get running() { return this.#timer !== null; }
  start() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {}, 0);
    void this.check();
  }
  stop() { clearTimeout(this.#timer); this.#timer = null; }
  // A network error seen on a real cloud request triggers an early check.
  report(code) { if (['NETWORK_ERROR', 'TIMEOUT'].includes(code) && this.#timer) void this.check(); }

  async check() {
    if (this.#checking) return this.online;
    this.#checking = true;
    let ok = false;
    try { ok = await this.probe(); } catch { ok = false; }
    finally { this.#checking = false; }
    this.failed = ok ? 0 : this.failed + 1;
    const online = ok ? true : this.failed >= this.failures ? false : this.online;
    if (online !== this.online && online !== null) {
      this.online = online; this.since = this.now();
      this.emit('change', { online });
    }
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => { void this.check(); }, ok ? this.intervalMs : this.retryMs);
      this.#timer.unref?.();
    }
    return this.online;
  }
}

/* Local period: from the moment Tado° Manager starts driving the bridge (outage or local mode chosen by hand)
   until a cloud session is back. What the journal holds for that period is offered for reconciliation. */
export class LocalPeriod {
  constructor({ file }) { this.file = file; }
  async get() {
    try {
      const v = JSON.parse(await readFile(this.file, 'utf8'));
      return Number.isFinite(v?.since) ? { since: v.since, until: Number.isFinite(v.until) ? v.until : null,
        cause: v.cause === 'outage' ? 'outage' : 'local' } : null;
    } catch { return null; }
  }
  async #save(value) {
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, this.file);
    return value;
  }
  // Opens a period, or reopens the last one if it has not been reconciled yet (two cuts in a row add up).
  async begin(at, cause) {
    const current = await this.get();
    if (current) return this.#save({ ...current, until: null, cause: current.cause === 'outage' ? 'outage' : cause });
    return this.#save({ since: at, until: null, cause });
  }
  async end(at) {
    const current = await this.get();
    return current && current.until === null ? this.#save({ ...current, until: at }) : current;
  }
  async clear() { await writeFile(this.file, '{}', { mode: 0o600 }); }
}
