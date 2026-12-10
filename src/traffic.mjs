import { parseRateLimit } from './quota.mjs';

/* What Tado° Manager exchanges with the tado° cloud and with the bridge, for the "Communications" window.
   The list in memory is cleared on sign-out; finished exchanges are also handed to an optional `log` (CommLog: one file
   per day, kept 30 days), which keeps them, without the home's address and position. Never any credential: headers are not recorded,
   sign-in exchanges and the account's profile keep their address only, pairing exchanges have no content, and
   sensitive fields are masked in the rest. */
const KEEP = 500;
const MAX_TEXT = 8000;
const API_HOSTS = new Set(['my.tado.com', 'hops.tado.com']);
const SENSITIVE = /token|secret|password|authkey|e-?mail|phone|username/i;
/* Where the home is and who to contact (the home's own answer): shown in the window, but never written to disk, whole
   objects included. */
const PRIVATE = /^(address(Line\d*)?|geolocation|latitude|longitude|zipCode|city|street|contactDetails)$/i;

function content(value, { onDisk = false } = {}) {
  if (value === null || value === undefined) return null;
  const text = JSON.stringify(value, (key, v) => {
    if (onDisk && PRIVATE.test(key) && v !== null && v !== undefined) return '•••';
    return SENSITIVE.test(key) && v !== null && typeof v !== 'object' ? '•••' : v;
  }, 2);
  if (typeof text !== 'string') return null;
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n…' : text;
}
const FREE = Object.freeze({ used: 0, estimated: false, others: 0, remaining: null, limit: null });
const parse = text => { try { return JSON.parse(text); } catch { return null; } };

export class Traffic {
  #id = 0;
  // Kept apart, so that frequent exchanges (bridge events, internet checks) do not push the others out.
  #lists = { cloud: [], homekit: [], probe: [] };
  // The quota left at the last answer that gave it, and the API requests sent since.
  #left = null;
  #limit = null;
  #since = 0;
  constructor({ now = () => Date.now(), log = null } = {}) { this.now = now; this.log = log; }

  /* Records an exchange being sent; the returned function records its end, once: { ok, status, error, received }. */
  start(list, operation, { target = '', sent = null, incoming = false } = {}) {
    const entry = { id: ++this.#id, at: this.now(), channel: list === 'homekit' ? 'homekit' : 'cloud', operation, target, incoming,
      ok: null, status: null, error: null, ms: null, quota: null, sent: content(sent), received: null };
    const sentOnDisk = () => content(sent, { onDisk: true });
    const entries = this.#lists[list];
    entries.push(entry);
    if (entries.length > KEEP) entries.shift();
    return ({ ok, status = null, error = null, received = null, quota = null }) => {
      if (entry.ok !== null) return;
      Object.assign(entry, { ok, status, error, quota, ms: this.now() - entry.at, received: content(received) });
      // The file is a copy: a failure there never reaches the exchange.
      // The home's address and position are masked there as well.
      try { if (this.log) this.log.add({ ...entry, sent: sentOnDisk(), received: content(received, { onDisk: true }) }); }
      catch { /* ignored */ }
    };
  }
  // A cloud request. Only the API's own exchanges keep their content.
  request(url, method, body) {
    const { host, pathname, search } = new URL(url);
    const api = API_HOSTS.has(host);
    const open = api && !/\/me$/.test(pathname);
    if (api) this.#since++;
    const end = this.start('cloud', method, { target: host + pathname + (open ? search : ''),
      sent: open && typeof body === 'string' ? parse(body) : null });
    return ({ received, headers, ...result }) => end({ ...result, received: open ? received : null,
      quota: api ? this.#cost(headers, result.status) : FREE });
  }
  /* Daily quota units an API request used: { used, estimated, others, remaining, limit }. tado° gives what is left with
     its answers, for every client of the account: the drop since the previous answer tells whether this request was
     counted, and what exceeds our own requests was used by other apps. Without that figure, a request counts for one. */
  #cost(headers, status) {
    const left = parseRateLimit(headers?.get?.('ratelimit'))?.r;
    const limit = parseRateLimit(headers?.get?.('ratelimit-policy'))?.q;
    if (limit > 0) this.#limit = limit;
    // No answer, or no figure: the request may have been counted.
    if (!Number.isInteger(left)) return { ...FREE, used: status === 429 ? 0 : 1, estimated: status !== 429 };
    const drop = this.#left === null ? null : this.#left - left, own = this.#since;
    this.#left = left;
    this.#since = 0;
    const known = { others: 0, remaining: left, limit: this.#limit };
    if (status === 429 || drop === 0) return { ...known, used: 0, estimated: false };
    // First figure, quota refilled, or several of our requests for a smaller drop: not measurable.
    if (drop === null || drop < own) return { ...known, used: 1, estimated: true };
    return { ...known, used: 1, estimated: false, others: drop - own };
  }
  // The internet check: a TLS handshake, without any request.
  async probe(host, check) {
    const end = this.start('probe', 'TLS', { target: host });
    let ok = false;
    try { ok = await check(); return ok; } finally { end({ ok: !!ok, quota: FREE }); }
  }

  // Most recent first, without the contents: they are asked for one at a time.
  list() {
    return Object.values(this.#lists).flat().sort((a, b) => b.id - a.id)
      .map(({ sent, received, ...entry }) => ({ ...entry, content: !!(sent || received) }));
  }
  detail(id) {
    const entry = Object.values(this.#lists).flat().find(e => e.id === id);
    return entry ? { sent: entry.sent, received: entry.received } : null;
  }
  clear() {
    for (const entries of Object.values(this.#lists)) entries.length = 0;
    this.#left = null; this.#limit = null; this.#since = 0;
  }
}
