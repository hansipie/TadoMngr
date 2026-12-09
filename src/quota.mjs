import { ProtocolError } from './transport.mjs';

/* Daily API quota bookkeeping.
   Source of truth: the `ratelimit` response header documented by tado° (help.tado.com, article
   12165739): `"perday";r=<remaining>` and, once exhausted, `;t=<seconds until refill>`. It counts
   every client on the account (other apps included). The local counters only describe Tado° Manager's own
   requests since start-up; they are a fallback, not the quota. Nothing is persisted. */

export const KINDS = Object.freeze(['connexion', 'pieces', 'historique', 'commandes', 'autres']);
const API_HOSTS = new Set(['my.tado.com', 'hops.tado.com']);
const AUTH_HOSTS = new Set(['login.tado.com']);
export const RESERVE = Object.freeze({ min: 0, max: 50, default: 10 });

// Parses one Structured Field item `"perday";r=87;t=3600` (case-insensitive name, integer params).
export function parseRateLimit(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  for (const item of value.split(',')) {
    const [name, ...params] = item.split(';').map(part => part.trim());
    if (name.replace(/^"|"$/g, '').toLowerCase() !== 'perday') continue;
    const out = {};
    for (const param of params) {
      const match = /^([a-z]+)=(\d{1,9})$/i.exec(param);
      if (match) out[match[1].toLowerCase()] = Number(match[2]);
    }
    return out;
  }
  return null;
}

export class Quota {
  #kind = 'autres';
  #remaining = null;
  #estimated = false;
  #limit = null;
  #observedAt = null;
  #blocked = { api: 0, auth: 0 };
  #counts = Object.fromEntries(KINDS.map(k => [k, 0]));
  #auth = 0;

  constructor({ now = Date.now, reserve = RESERVE.default } = {}) {
    this.now = now;
    this.reserve = reserve;
  }

  #scope(url) {
    let host;
    try { host = new URL(url).hostname; } catch { return null; }
    return API_HOSTS.has(host) ? 'api' : AUTH_HOSTS.has(host) ? 'auth' : null;
  }

  // The kind of operation in progress; the main process runs one operation at a time.
  begin(kind) { this.#kind = KINDS.includes(kind) ? kind : 'autres'; }
  end() { this.#kind = 'autres'; }

  // The server-observed figure belongs to an account: forget it when the session ends.
  forgetServer() { this.#remaining = null; this.#estimated = false; this.#limit = null; this.#observedAt = null; }

  setReserve(value) {
    if (!Number.isInteger(value) || value < RESERVE.min || value > RESERVE.max) throw new ProtocolError('INVALID_RESERVE');
    this.reserve = value;
  }

  // Called by the transport before any network I/O: nothing leaves while the quota is exhausted.
  guard(url) {
    const scope = this.#scope(url);
    if (!scope) return;
    const wait = this.#blocked[scope] - this.now();
    if (wait > 0) throw new ProtocolError('RATE_LIMITED', 429, Math.ceil(wait / 1000));
  }

  record(url) {
    const scope = this.#scope(url);
    if (scope === 'auth') { this.#auth++; return; }
    if (scope !== 'api') return;
    this.#counts[this.#kind]++;
    // Until the response says otherwise, assume this request consumed one unit.
    if (this.#remaining !== null) { this.#remaining = Math.max(0, this.#remaining - 1); this.#estimated = true; }
  }

  observe(url, status, headers, retryAfter = null) {
    const scope = this.#scope(url);
    if (!scope) return;
    const limit = parseRateLimit(headers?.get?.('ratelimit'));
    if (scope === 'api') {
      this.#expireApi(this.now());
      if (Number.isInteger(limit?.r)) {
        this.#remaining = limit.r; this.#estimated = false; this.#observedAt = this.now();
      }
      const policy = parseRateLimit(headers?.get?.('ratelimit-policy'));
      if (Number.isInteger(policy?.q) && policy.q > 0) this.#limit = policy.q;
      if (Number.isInteger(limit?.t) && limit.r === 0) this.#blocked.api = this.now() + limit.t * 1000;
    }
    if (status === 429) {
      const seconds = retryAfter ?? limit?.t ?? 3600;
      this.#blocked[scope] = Math.max(this.#blocked[scope], this.now() + seconds * 1000);
      if (scope === 'api') { this.#remaining = 0; this.#estimated = false; }
    }
  }

  /* Budget decision before an operation. Throws when it cannot fit; returns { reserve: true } when a
     read would dip into the share kept for heating commands (the caller asks the user). */
  check({ requests, atLeast }, { command = false } = {}) {
    const now = this.now();
    this.#expireApi(now);
    if (this.#blocked.api > now) {
      throw new ProtocolError('QUOTA_EXHAUSTED', 429, Math.ceil((this.#blocked.api - now) / 1000));
    }
    if (this.#remaining === null || requests === 0) return { reserve: false };
    if (requests > this.#remaining) throw new ProtocolError('QUOTA_INSUFFICIENT');
    if (!command && this.#remaining - requests < this.reserve) return { reserve: true, atLeast };
    return { reserve: false };
  }

  status() {
    const now = this.now();
    this.#expireApi(now);
    return {
      remaining: this.#remaining, estimated: this.#estimated, limit: this.#limit, observedAt: this.#observedAt,
      blockedUntil: this.#blocked.api > now ? this.#blocked.api : null,
      authBlockedUntil: this.#blocked.auth > now ? this.#blocked.auth : null,
      reserve: this.reserve, counts: { ...this.#counts },
      total: Object.values(this.#counts).reduce((a, b) => a + b, 0), auth: this.#auth,
    };
  }

  #expireApi(now) {
    if (this.#blocked.api > now) return;
    if (this.#blocked.api || (this.#observedAt !== null && now - this.#observedAt >= 24 * 3600000)) {
      this.#blocked.api = 0;
      this.#remaining = null;
      this.#estimated = false;
      this.#observedAt = null;
    }
  }
}
