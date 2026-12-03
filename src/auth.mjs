import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ProtocolError } from './transport.mjs';

// Web flow: the public client of tado°'s own web app (authorization code + PKCE). Kept as an opt-in
// fallback only; it is not the flow tado° offers to third-party applications.
export const OAUTH = Object.freeze({
  clientId: 'af44f89e-ae86-4ebe-905f-6bf759cf6473',
  authorize: 'https://login.tado.com/oauth2/authorize',
  token: 'https://login.tado.com/oauth2/token',
  redirect: 'https://app.tado.com/fr/auth/authorize',
  scope: 'home.user offline_access',
});

// Device code flow (RFC 8628): the flow and public client that tado° documents for third-party,
// hobbyist and open-source applications (help.tado.com, article 8565472, 2025-03-04). Default.
export const DEVICE = Object.freeze({
  clientId: '1bb50063-6b0c-4d11-bd99-387f4a91cc46',
  authorize: 'https://login.tado.com/oauth2/device_authorize',
  token: 'https://login.tado.com/oauth2/token',
  verification: 'https://login.tado.com/oauth2/device',
  scope: 'offline_access',
});
const ME = 'https://my.tado.com/api/v2/me';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function same(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class Auth {
  #token = null;
  #pending = null;
  #refresh = null;
  #device = null;
  #homes = null;
  #epoch = 0;

  /* onToken: called with { refresh, method } each time tado° issues a refresh token (login, rotation), and with
     null when tado° rejects the session. Lets the caller keep "stay signed in" up to date. */
  constructor(transport, { now = Date.now, random = randomBytes, sleep = wait, onToken = null } = {}) {
    this.transport = transport;
    this.onToken = onToken;
    this.now = now;
    this.random = random;
    this.sleep = sleep;
  }

  get connected() { return this.#token !== null; }
  get method() { return this.#token?.method ?? null; }

  /* Device code flow, step 1: ask tado° for a user code. Nothing secret is shown: the device code
     stays in memory; only the short user code and the fixed tado° verification page are returned. */
  async deviceBegin() {
    this.logout();
    const epoch = this.#epoch;
    // tado° documents these two parameters in the query string of the POST.
    const url = new URL(DEVICE.authorize);
    url.search = new URLSearchParams({ client_id: DEVICE.clientId, scope: DEVICE.scope }).toString();
    const raw = await this.transport.send(url.href, { method: 'POST' });
    if (epoch !== this.#epoch) throw new ProtocolError('SESSION_CHANGED');
    let complete;
    try { complete = new URL(raw?.verification_uri_complete); } catch { complete = null; }
    const verification = new URL(DEVICE.verification);
    if (!raw || typeof raw.device_code !== 'string' || !raw.device_code || raw.device_code.length > 512
      || typeof raw.user_code !== 'string' || !/^[A-Z0-9-]{4,16}$/i.test(raw.user_code)
      || !Number.isFinite(raw.expires_in) || raw.expires_in <= 0
      // The page to open must be tado°'s own verification page, never a server-chosen URL.
      || !complete || complete.origin !== verification.origin || complete.pathname !== verification.pathname
      || complete.searchParams.get('user_code') !== raw.user_code) {
      throw new ProtocolError('INVALID_DEVICE_RESPONSE');
    }
    const interval = Number.isFinite(raw.interval) ? Math.min(Math.max(raw.interval, 5), 60) : 5;
    const expiresIn = Math.min(raw.expires_in, 1800);
    this.#device = { code: raw.device_code, epoch, interval, expiresAt: this.now() + expiresIn * 1000 };
    const page = new URL(DEVICE.verification);
    page.searchParams.set('user_code', raw.user_code);
    return { userCode: raw.user_code, verificationUri: DEVICE.verification,
      verificationUriComplete: page.href, expiresIn, interval };
  }

  /* Device code flow, step 2: poll the token endpoint until the user approves, denies, the code
     expires or the session is cancelled (logout). Single use. */
  async deviceWait() {
    const device = this.#device;
    if (!device || device.epoch !== this.#epoch) throw new ProtocolError('LOGIN_CANCELLED');
    try {
      for (;;) {
        await this.sleep(device.interval * 1000);
        if (device.epoch !== this.#epoch || this.#device !== device) throw new ProtocolError('LOGIN_CANCELLED');
        if (this.now() >= device.expiresAt) throw new ProtocolError('LOGIN_TIMEOUT');
        let token;
        try {
          token = await this.#exchange({ client_id: DEVICE.clientId, device_code: device.code, grant_type: DEVICE_GRANT });
        } catch (error) {
          if (error.oauth === 'authorization_pending') continue;
          if (error.oauth === 'slow_down' || error.status === 429) { device.interval = Math.min(device.interval + 5, 60); continue; }
          if (error.oauth === 'access_denied') throw new ProtocolError('LOGIN_DENIED');
          if (error.oauth === 'expired_token') throw new ProtocolError('LOGIN_TIMEOUT');
          throw error;
        }
        this.#save(token, device.epoch, undefined, 'device');
        return;
      }
    } finally {
      if (this.#device === device) this.#device = null;
    }
  }

  begin() {
    this.logout();
    const verifier = this.random(96).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = this.random(32).toString('base64url');
    this.#pending = { verifier, state, created: this.now(), epoch: this.#epoch };
    const url = new URL(OAUTH.authorize);
    url.search = new URLSearchParams({
      client_id: OAUTH.clientId, response_type: 'code', state,
      code_challenge: challenge, code_challenge_method: 'S256',
      scope: OAUTH.scope, redirect_uri: OAUTH.redirect,
    }).toString();
    return url.href;
  }

  async complete(callback) {
    let url;
    try { url = new URL(callback); }
    catch { throw new ProtocolError('INVALID_CALLBACK'); }
    const redirect = new URL(OAUTH.redirect);
    const pending = this.#pending;
    if (url.origin !== redirect.origin || url.pathname !== redirect.pathname || url.hash
      || !pending || this.now() - pending.created > 300000
      || url.searchParams.getAll('state').length !== 1
      || !same(url.searchParams.get('state') ?? '', pending.state)) {
      throw new ProtocolError('INVALID_CALLBACK');
    }
    this.#pending = null; // State and code are single-use, even on failure.
    if (url.searchParams.has('error')) throw new ProtocolError('LOGIN_DENIED');
    if (url.searchParams.getAll('code').length !== 1 || !url.searchParams.get('code')) {
      throw new ProtocolError('INVALID_CALLBACK');
    }
    const token = await this.#exchange({
      client_id: OAUTH.clientId, grant_type: 'authorization_code', scope: OAUTH.scope,
      code: url.searchParams.get('code'), code_verifier: pending.verifier,
      redirect_uri: OAUTH.redirect,
    });
    this.#save(token, pending.epoch, undefined, 'web');
  }

  async #exchange(params) {
    return this.transport.send(OAUTH.token, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
  }

  #save(token, epoch, oldRefresh, method) {
    if (epoch !== this.#epoch) throw new ProtocolError('SESSION_CHANGED');
    if (!token || typeof token.access_token !== 'string' || !token.access_token
      || !Number.isFinite(token.expires_in) || token.expires_in <= 0
      || token.token_type?.toLowerCase() !== 'bearer') {
      throw new ProtocolError('INVALID_TOKEN');
    }
    this.#token = {
      access: token.access_token,
      refresh: typeof token.refresh_token === 'string' && token.refresh_token
        ? token.refresh_token : oldRefresh,
      expiresAt: this.now() + token.expires_in * 1000,
      method,
    };
    if (this.#token.refresh) this.#notify({ refresh: this.#token.refresh, method });
  }
  #notify(value) {
    try { Promise.resolve(this.onToken?.(value)).catch(() => {}); } catch { /* the session itself is fine */ }
  }

  /* Session kept from a previous run: only the refresh token. The first request exchanges it for an access token
     (and tado° rotates it); a rejection signs out. */
  restore({ refresh, method }) {
    if (typeof refresh !== 'string' || !refresh || !['device', 'web'].includes(method)) throw new ProtocolError('INVALID_TOKEN');
    this.logout();
    this.#token = { access: null, refresh, expiresAt: 0, method };
  }

  async access() {
    if (!this.#token) throw new ProtocolError('NOT_CONNECTED');
    if (this.now() + 30000 >= this.#token.expiresAt) await this.refresh();
    if (!this.#token) throw new ProtocolError('NOT_CONNECTED');
    return this.#token.access;
  }

  async refresh(rejectedAccess) {
    if (!this.#token?.refresh) throw new ProtocolError('LOGIN_REQUIRED');
    // Another request may already have refreshed the rejected token.
    if (rejectedAccess && rejectedAccess !== this.#token.access) return;
    if (this.#refresh) return this.#refresh;
    const epoch = this.#epoch, oldRefresh = this.#token.refresh, method = this.#token.method;
    const operation = (async () => {
      try {
        // A refresh token is bound to the client that obtained it. Rotation revokes the old one.
        const token = await this.#exchange({
          client_id: method === 'device' ? DEVICE.clientId : OAUTH.clientId,
          grant_type: 'refresh_token', refresh_token: oldRefresh,
        });
        this.#save(token, epoch, oldRefresh, method);
      } catch (error) {
        if (epoch === this.#epoch && [400, 401].includes(error.status)) { this.logout(); this.#notify(null); }
        throw error;
      }
    })();
    this.#refresh = operation;
    try { await operation; }
    finally { if (this.#refresh === operation) this.#refresh = null; }
  }

  async homeIds() {
    const access = await this.access();
    const valid = list => [...new Set(list.map(h => h?.id).filter(id => Number.isSafeInteger(id) && id > 0))];
    let claims = null;
    try { claims = JSON.parse(Buffer.from(access.split('.')[1], 'base64url').toString('utf8')); } catch { /* opaque */ }
    if (Array.isArray(claims?.tado_homes)) return valid(claims.tado_homes);
    // Tokens without a tado_homes claim (not guaranteed for the device flow): ask the account once
    // per session. The list only narrows what this client requests; the server still authorizes.
    const epoch = this.#epoch;
    if (this.#homes?.epoch === epoch) return this.#homes.ids;
    const send = token => this.transport.send(ME, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
    let me;
    try { me = await send(access); } catch (error) {
      if (error.status !== 401) throw error;
      await this.refresh(access);
      me = await send(await this.access());
    }
    if (epoch !== this.#epoch) throw new ProtocolError('SESSION_CHANGED');
    if (!Array.isArray(me?.homes)) throw new ProtocolError('INVALID_HOME_CLAIMS');
    this.#homes = { epoch, ids: valid(me.homes) };
    return this.#homes.ids;
  }

  logout() {
    this.#epoch++;
    this.#token = null;
    this.#pending = null;
    this.#refresh = null;
    this.#device = null;
    this.#homes = null;
  }
}
