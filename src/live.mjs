import { EventEmitter } from 'node:events';

/* Real-time room values from the bridge over HomeKit, without any tado° request or quota.
   Works whenever the HomeKit session is open: in local mode (session opened by the failover), and in cloud mode
   where `start()` opens it read-only beside the tado° session (writes keep going through the cloud there).

   - On every opened session: subscribe to HomeKit events, then one full reading. With events, the bridge pushes
     each change; a slow safety reading still runs. Without events (refused, or none offered), values are read
     periodically instead. When the bridge drops the event connection, Tado° Manager reads periodically and subscribes
     again a little later.
   - Bursts of changes are merged into one 'update' event.
   Events: 'update' (new values or a change of source, read them with status() and LocalClient.liveRooms). */
export class LiveFeed extends EventEmitter {
  #wanted = false;
  #source = null;            // 'events' | 'polling' | null
  #poll = null;
  #retry = null;
  #flush = null;
  #attaching = null;
  #updatedAt = null;
  #error = null;
  #pushed = false;           // values pushed by the bridge since the last flush: fresh, whatever the last reading
  constructor({ link, local, now = () => Date.now(), pollMs = 30000, safetyMs = 300000, retryMs = 60000, settleMs = 250 }) {
    super();
    Object.assign(this, { link, local, now, pollMs, safetyMs, retryMs, settleMs });
    link.on('connected', () => { void this.#attach(); });
    link.on('closed', () => this.#detach());
    link.on('change', () => { this.#pushed = true; this.#changed(); });
    link.on('lost', () => {
      this.#source = 'polling';
      this.#schedulePoll();
      this.#later(() => this.#attach());
      this.#changed();
    });
  }

  status() { return { source: this.#source, updatedAt: this.#updatedAt, error: this.#error }; }

  /* Cloud mode: open the HomeKit session if it is not already, and keep trying while the bridge is unreachable.
     Local mode needs nothing: the session opened by the failover is followed by itself. */
  async start() {
    this.#wanted = true;
    clearTimeout(this.#retry); this.#retry = null;
    if (this.link.connected) { if (!this.#source) await this.#attach(); return; }
    try { await this.local.open(); }
    catch (error) {
      this.#error = error?.code ?? 'LOCAL_UNREACHABLE';
      this.#later(() => (this.#wanted && !this.link.connected ? this.start() : undefined));
      this.#changed();
    }
  }
  // No more reopening by itself; the session itself is closed by its owner (sign-out, failover).
  stop() {
    this.#wanted = false;
    clearTimeout(this.#retry); this.#retry = null;
  }

  async #attach() {
    if (this.#attaching) return this.#attaching;
    this.#attaching = (async () => {
      clearTimeout(this.#retry); this.#retry = null;
      if (!this.link.connected) return;
      let events = false;
      try { events = await this.link.subscribe(); } catch { /* read periodically instead */ }
      if (!this.link.connected) return;
      this.#source = events ? 'events' : 'polling';
      this.#schedulePoll();
      await this.#read();
    })();
    try { await this.#attaching; } finally { this.#attaching = null; }
    return undefined;
  }
  #detach() {
    clearInterval(this.#poll); this.#poll = null;
    clearTimeout(this.#retry); this.#retry = null;
    /* Still wanted (cloud mode): the session was closed under the feed, e.g. by an internet cut whose local
       takeover then failed to reach the bridge. Reopen it later, as when it could not be opened at all. */
    if (this.#wanted) this.#later(() => (this.#wanted && !this.link.connected ? this.start() : undefined));
    if (this.#source === null) return;
    this.#source = null;
    this.#changed();
  }
  #schedulePoll() {
    clearInterval(this.#poll);
    this.#poll = setInterval(() => { void this.#read(); }, this.#source === 'events' ? this.safetyMs : this.pollMs);
    this.#poll.unref?.();
  }
  #later(work) {
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => { this.#retry = null; void work(); }, this.retryMs);
    this.#retry.unref?.();
  }
  async #read() {
    if (!this.link.connected) return;
    try { await this.local.poll(); this.#error = null; }
    catch (error) { this.#error = error?.code ?? 'LOCAL_UNREACHABLE'; }
    this.#changed();
  }
  #changed() {
    if (this.#flush) return;
    this.#flush = setTimeout(() => {
      this.#flush = null;
      /* Fresh values: a successful reading, or values pushed by the bridge. A failed safety reading must not hide
         the events that keep arriving (the time shown would stay at the last successful reading). */
      if (this.link.connected && (this.#error === null || this.#pushed)) this.#updatedAt = this.now();
      this.#pushed = false;
      this.emit('update');
    }, this.settleMs);
    this.#flush.unref?.();
  }
}
