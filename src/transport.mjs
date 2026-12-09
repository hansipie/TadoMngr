export class ProtocolError extends Error {
  constructor(code, status = 0, retryAfter = null, oauth = null) {
    super(code);
    this.name = 'ProtocolError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
    this.oauth = oauth;
  }
}

// Standard OAuth error codes (RFC 6749 §5.2, RFC 8628 §3.5). Only these exact values are kept from an
// error body; nothing else from the response is ever exposed.
const OAUTH_ERRORS = new Set(['authorization_pending', 'slow_down', 'expired_token', 'access_denied',
  'invalid_grant', 'invalid_request', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope']);

// Injectable transport: all regression tests run without any network.
export class Transport {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = 15000, quota = null, traffic = null } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.quota = quota;
    this.traffic = traffic;
  }

  async send(url, { method = 'GET', headers = {}, body } = {}) {
    // Quota gate first: while tado° says the quota is exhausted, no request leaves this process.
    this.quota?.guard(url);
    this.quota?.record(url);
    const end = this.traffic?.request(url, method, body);
    let status = null, answered = null;
    try {
      const response = await this.fetchImpl(url, {
        method, headers, body, redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = response.status;
      answered = response.headers;
      const retry = response.headers.get('retry-after');
      const seconds = retry && /^\d{1,8}$/.test(retry) ? Number(retry) : null;
      this.quota?.observe(url, response.status, response.headers, seconds);
      if (!response.ok) {
        let oauth = null;
        if (response.status === 400 || response.status === 401) {
          try {
            const text = await response.text();
            const code = text.length < 4096 ? JSON.parse(text)?.error : null;
            if (OAUTH_ERRORS.has(code)) oauth = code;
          } catch { /* not an OAuth error body */ }
        }
        throw new ProtocolError(response.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR',
          response.status, seconds, oauth);
      }
      if (response.status === 204) { end?.({ ok: true, status, headers: answered }); return null; }
      const text = await response.text();
      if (!text.trim()) { end?.({ ok: true, status, headers: answered }); return null; }
      let received;
      try { received = JSON.parse(text); }
      catch { throw new ProtocolError('INVALID_JSON'); }
      end?.({ ok: true, status, headers: answered, received });
      return received;
    } catch (error) {
      const failure = error instanceof ProtocolError ? error
        : new ProtocolError(['TimeoutError', 'AbortError'].includes(error?.name) ? 'TIMEOUT' : 'NETWORK_ERROR');
      end?.({ ok: false, status, headers: answered, error: failure.code });
      throw failure;
    }
  }
}
