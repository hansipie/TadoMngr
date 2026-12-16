import { EventEmitter } from 'node:events';
import { changesSince } from './journal.mjs';

/* Who drives the heating: the tado° cloud, Tado° Manager over HomeKit (local mode chosen by hand, or an internet cut),
   or nobody (signed out). Holds the switch between cloud and local and the reconciliation of the local period.
   No Electron here: the main process wires it to the window, the tray and the internet watch.

   - Internet cut, relay ("failover") on, not already local: the HomeKit session opens, a local period starts,
     the autopilot applies the copied programmes. If the bridge cannot be reached either, nothing changes.
   - Internet back: the cloud is the reference again. Local driving stops. With a tado° session in memory, Tado° Manager
     goes back to cloud mode and the period ends (reconciliation offered); without one, Tado° Manager is signed out and
     the period stays open until the next login.
   Events ('event'): 'outage', 'online', 'online-login'. */
export class Failover extends EventEmitter {
  // resources(): { local, autopilot, period, journal }, created lazily by the caller.
  constructor({ resources, cloudConnected, now = () => Date.now() }) {
    super();
    Object.assign(this, { resources, cloudConnected, now });
    this.mode = null;      // 'cloud' | 'local' | null
    this.outage = null;    // { since } while Tado° Manager drives because internet is cut
  }

  // Local mode chosen by hand (the cloud session is dropped by the caller).
  async startLocal(at = this.now()) {
    const { local, period, autopilot } = this.resources();
    await local.open();
    this.mode = 'local';
    await period.begin(at, 'local');
    await autopilot.start();
  }
  async leaveLocal() {
    const { local, autopilot } = this.resources();
    autopilot.stop(); autopilot.outage = false;
    this.outage = null;
    if (this.mode === 'local') this.mode = null;
    await local.close();
  }
  // A tado° login ends any local driving and closes the local period: it can now be reconciled.
  async cloudSession(at = this.now()) {
    if (this.mode === 'local') await this.leaveLocal();
    await this.resources().autopilot.clearFixed();
    this.mode = 'cloud';
    await this.resources().period.end(at);
  }
  async signOut() {
    await this.leaveLocal();
    this.mode = null;
  }

  // Reaction to a change seen by the internet watch. Returns what was done.
  async onConnectivity(online, at = this.now()) {
    if (!online && this.mode !== 'local' && (await this.resources().autopilot.load()).failover) {
      return (await this.enterOutage(at)) ? 'outage' : 'bridge-unreachable';
    }
    if (online && this.outage) return this.leaveOutage(at);
    return null;
  }
  async enterOutage(at = this.now()) {
    const { local, period, autopilot } = this.resources();
    try { await local.open(); } catch { return false; }
    this.mode = 'local'; this.outage = { since: at };
    await period.begin(at, 'outage');
    autopilot.outage = true;
    await autopilot.start();
    this.emit('event', 'outage');
    return true;
  }
  async leaveOutage(at = this.now()) {
    const { local, period, autopilot } = this.resources();
    autopilot.outage = false; autopilot.stop();
    this.outage = null;
    await local.close();
    await autopilot.clearFixed();
    if (this.cloudConnected()) {
      this.mode = 'cloud';
      await period.end(at);
      this.emit('event', 'online');
      return 'online';
    }
    this.mode = null;
    this.emit('event', 'online-login');
    return 'online-login';
  }

  /* At launch, before any login: relay on and the tado° host unreachable (two probes) → start in local mode. */
  async startup(probe) {
    if (this.mode) return { connected: true, mode: this.mode, outage: !!this.outage };
    if (!(await this.resources().autopilot.load()).failover) return { connected: false };
    if (await probe() || await probe()) return { connected: false };
    if (!(await this.enterOutage())) return { connected: false, bridgeUnreachable: true };
    return { connected: true, mode: 'local', outage: true };
  }

  /* Local changes of the last local period, room by room. Only offered once back on the cloud (or the period
     is over); an empty period is closed without asking. */
  async reconcile() {
    const { period, journal } = this.resources();
    const current = await period.get();
    if (!current || (current.until === null && this.mode !== 'cloud')) return { rooms: [] };
    const rooms = await changesSince(journal, current.since, current.until);
    if (!rooms.length) { await period.clear(); return { rooms: [] }; }
    return { since: current.since, until: current.until, cause: current.cause, rooms };
  }
  async reconcileDone() { await this.resources().period.clear(); }
}
