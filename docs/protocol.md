# tado° protocol — reconstruction from version 10.12.0

## 1. Scope and level of evidence

This documentation describes the exchanges identified in the **embedded web application** of the tado° APK, not an officially guaranteed API. The Electron interface is an independent implementation. The native Android code and the radio link with the thermostats are not reproduced: Tado° Manager talks to the tado° cloud over HTTPS.

| Item | Identification |
| --- | --- |
| File provided | `tado°_10.12.0_APKPure.xapk` |
| Package and version declared in `manifest.json` | `com.tado`, `10.12.0`, code `1601012001` |
| SHA-256 of the XAPK | `9356bb7415f459a147797bd5a800d38d71773a4dbccaa09b9474ca466e80f292` |
| Base APK | `com.tado.apk` |
| SHA-256 of the base APK | `65abef3439c2a1d15790aff8f6894bdf41e97201385604f8ecd9e8d8d1243717` |
| Configuration analysed | `assets/www/en/configs/prod/config.js` |
| Bundle analysed | `assets/www/en/main-SMF5CJRG.js` |

**Observed statically:** OAuth parameters, URL construction, HTTP methods, setpoint transformation, classic/X distinction, retrieval of the homes from the token.

**Adapted or inferred:** direct access to `hops.tado.com` from the proxy prefix `/api/hops.tado.com`, interception of the OAuth callback in an Electron window, security and error-recovery choices.

**Not validated in real conditions:** acceptance of the OAuth client in Electron, possible browser restrictions, reachability of the direct services, complete response schemas, actual quotas and physical application of setpoints. No account sign-in, traffic capture or real command was performed. The test responses are synthetic.

### Provenance

The XAPK, then the base APK, were extracted, and the two selected JavaScript sources were analysed statically, without running the bundle.

The analysis is **partial**: 512 files not selected, a cap of 4,000 semantic nodes per file. An attempt to trace the token URL found no node in this partial graph; this result is not used as evidence of absence. No decompilation of the native Android code is claimed.

The targeted excerpts were then collected separately from the extracted text, without execution, with Python. These excerpts of the official app's code **are not versioned**: `scripts/extract-evidence.py` regenerates them locally in `docs/evidence/source-excerpts.json` (ignored by git), with their positions, sources and fingerprints. The SHA-256 fingerprints of the XAPK, the APK and the two analysed sources are kept in [`../test/fixtures/contracts.json`](../test/fixtures/contracts.json) (`provenance`); when the local file exists, the tests check that it matches. Positions are Python Unicode character indices, not DEX offsets or native addresses.

Reproducing the excerpts from the same XAPK:

```bash
python3 scripts/extract-evidence.py '/path/to/tado°_10.12.0_APKPure.xapk'
```

The script refuses any other fingerprint: a new version requires a new analysis, not an automatic update of the tests' expectations.

## 2. Transport and separation of services

| Service | Embedded configuration | URL used by Tado° Manager |
| --- | --- | --- |
| OAuth | `https://login.tado.com` | Same domain |
| Classic API | `/api/my.tado.com/api` and `https://my.tado.com/api` | `https://my.tado.com/api/v2` |
| tado° X API | `/api/hops.tado.com` | `https://hops.tado.com` (direct access inferred) |

The bundle also contains GraphQL endpoints and user, energy and diagnostic services. They are not needed for the heating scope implemented and are not reproduced.

Business calls use:

```http
Accept: application/json
Authorization: Bearer <access_token>
Content-Type: application/json
```

`Content-Type` is only sent when a JSON body is present. OAuth calls are encoded as `application/x-www-form-urlencoded`, not JSON. The bundle adds a telemetry header `X-Amzn-Trace-Id: tado=webapp-3926` or `webview-3926`; Tado° Manager deliberately leaves it out so as not to present itself as the official client. Whether the server needs it is not established.

Tado° Manager makes the requests in the Electron main process, not in the renderer. TLS stays verified; redirects of API requests are refused. No configurable proxy or arbitrary URL is exposed over IPC.

## 3. Authentication: two modes, device code by default

Tado° Manager offers two sign-in modes. The user chooses on the welcome screen; only this choice is remembered locally (`localStorage`), never a token.

### 3.1 Device code (default, recommended)

Source: **public tado° documentation**, not the APK — [How do I authenticate to access the REST API?](https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api) (4 March 2025), intended for “hobbyists and open-source projects”. OAuth 2.0 Device Authorization Grant flow (RFC 8628).

| Parameter | Value |
| --- | --- |
| Public third-party `client_id` | `1bb50063-6b0c-4d11-bd99-387f4a91cc46` |
| Start | `POST https://login.tado.com/oauth2/device_authorize?client_id=…&scope=offline_access` |
| Verification page | `https://login.tado.com/oauth2/device?user_code=<code>` |
| Polling | `POST https://login.tado.com/oauth2/token`, `grant_type=urn:ietf:params:oauth:grant-type:device_code` |
| Refresh | same endpoint, `grant_type=refresh_token`, **with the same `client_id`** |

Flow in Tado° Manager:

1. The main process requests a code. The response is validated: non-empty `device_code`, short alphanumeric `user_code`, positive `expires_in` (capped at 30 min), and `verification_uri_complete`, which must be exactly the `login.tado.com/oauth2/device` page with the same `user_code`. Otherwise: `INVALID_DEVICE_RESPONSE`.
2. The `device_code` stays in memory in the main process; the interface only receives the short code, the verification page and the duration.
3. An isolated window (throwaway partition, HTTPS only) opens on the verification page, **rebuilt from the fixed address** rather than taken from the response. The user can also confirm from another browser; closing the window therefore does not cancel.
4. Polling every `interval` seconds (5 by default, bounded between 5 and 60). `authorization_pending`: keep going; `slow_down` or HTTP 429: +5 s; `access_denied`: `LOGIN_DENIED`; `expired_token` or time elapsed: `LOGIN_TIMEOUT`. Signing out (the “Cancel sign-in” button) stops polling without any further request.

Encoding choice: the start follows the tado° documentation (parameters in the POST URL). Exchanges with the token endpoint are sent as `application/x-www-form-urlencoded`, as the official app does for that same endpoint, so that a refresh token is never placed in a URL. **Not validated on a real account.**

Only standard OAuth error codes (RFC 6749 §5.2, RFC 8628 §3.5) are extracted from an error body, against a closed list; the rest of the body is never read or passed on.

According to the tado° documentation, the refresh token is single-use (rotation) and valid for at most 30 days. The access token lifetime is inconsistent in the article (“10 minutes” in the text, `expires_in: 3599` in the example); Tado° Manager relies on `expires_in`.

### 3.2 Web sign-in (not recommended): OAuth 2 with PKCE

This mode reuses the identifier of tado°'s official web app and intercepts its redirect to `app.tado.com`. It is not intended for third-party apps and may stop working without notice. It remains available only by explicit choice.

Source: `endpoints` and `pkce` excerpts.

| Parameter | Value |
| --- | --- |
| Public `client_id` | `af44f89e-ae86-4ebe-905f-6bf759cf6473` |
| Authorization | `https://login.tado.com/oauth2/authorize` |
| Exchange / refresh | `https://login.tado.com/oauth2/token` |
| `scope` | `home.user offline_access` |
| `response_type` | `code` |
| PKCE | `S256` |
| Embedded callback | `https://app.tado.com/$LANG/auth/authorize` |
| Callback chosen by Tado° Manager | `https://app.tado.com/fr/auth/authorize` |

This is not a `grant_type=password` flow. No embedded client secret is needed in the observed flow.

### Sequence

1. Generate a random `code_verifier` of 128 allowed characters, then `code_challenge = BASE64URL(SHA256(verifier))`, without padding.
2. Generate an independent `state`. The bundle uses the challenge of a second PKCE pair as the state; Tado° Manager directly uses 32 random bytes encoded in base64url, with the same anti-CSRF purpose.
3. Open the authorization page in an isolated Electron window without Node, without preload and with an ephemeral session.
4. Intercept navigation to the callback's **exact origin and path** before it loads. Check `state`, the uniqueness of the parameters and the local five-minute delay. The callback and the code are single-use.
5. Exchange the code in the main process:

```http
POST /oauth2/token
Host: login.tado.com
Content-Type: application/x-www-form-urlencoded

client_id=af44f89e-ae86-4ebe-905f-6bf759cf6473&grant_type=authorization_code&scope=home.user%20offline_access&code=<code>&code_verifier=<verifier>&redirect_uri=https%3A%2F%2Fapp.tado.com%2Ffr%2Fauth%2Fauthorize
```

The space may be encoded as `+` by `URLSearchParams`, which is equivalent in this format.

Response fields read by the bundle: `access_token`, `refresh_token`, `expires_in`, `scope`, `token_type`. Tado° Manager requires a non-empty Bearer token and a positive lifetime. Expiry is computed from the moment of receipt.

### Refresh

```http
POST /oauth2/token
Host: login.tado.com
Content-Type: application/x-www-form-urlencoded

client_id=af44f89e-ae86-4ebe-905f-6bf759cf6473&grant_type=refresh_token&refresh_token=<refresh_token>
```

Tado° Manager refreshes 30 seconds before expiry and pools concurrent refreshes. It replaces the refresh token when a rotation is returned; keeping the old one if the field is missing is a robustness choice, not confirmed server behaviour. An HTTP 400/401 refusal during refresh clears the local session. Signing out during an exchange invalidates its result, which cannot restore the session.

**Storage:** private tokens in the main process's memory only, never in the interface, logs, `localStorage` or a file. You must sign in again after closing. Tado° Manager's sign-out is local: it does not revoke the tokens on the server and does not sign out other clients. The configuration reveals `/oauth2/logout` and `/api/logout`, but their contract has not been established and they are not called.

## 4. Homes and generation

Source: `homes`, `api-base` and `generation` excerpts.

The bundle reads the JWT claim `tado_homes`, each entry of which has an `id`:

```json
{"tado_homes": [{"id": 42}]}
```

If the token does not contain this claim (nothing guarantees it in device code mode), Tado° Manager reads `GET https://my.tado.com/api/v2/me` once per session and takes `homes[].id` (a field described by the community spec kritsel/tado-openapispec-v2). This costs one request from the daily quota.

This example is synthetic. Decoding the JWT locally is used for discovery; it is **not a cryptographic check nor a substitute for server authorization**. Tado° Manager only accepts positive integer identifiers present in this list.

For each home:

```http
GET https://my.tado.com/api/v2/homes/42
```

The bundle uses `generation === "LINE_X"` to choose the X generation. Other values are treated as classic, as in the observed code. Tado° Manager does not automatically try another backend after a refusal.

## 5. Classic API

Source: `classic`, `api-base` and `celsius` excerpts.

| Method | Path relative to `https://my.tado.com/api/v2` | Role |
| --- | --- | --- |
| GET | `/homes/{homeId}` | Home details |
| GET | `/homes/{homeId}/state` | Presence / home state, observed but not exposed in Tado° Manager |
| GET | `/homes/{homeId}/zones` | Rooms and types |
| GET | `/homes/{homeId}/zoneStates` | Grouped states, `zoneStates` object keyed by ID |
| GET | `/homes/{homeId}/zones/{zoneId}/state` | Individual state, observed but not used |
| GET | `/homes/{homeId}/zones/{zoneId}/capabilities` | Setpoint limits and step |
| PUT | `/homes/{homeId}/zones/{zoneId}/overlay` | Manual command |
| DELETE | `/homes/{homeId}/zones/{zoneId}/overlay` | Back to schedule |

Tado° Manager reads the sensors `sensorDataPoints.insideTemperature.celsius`, `humidity.percentage`, the setpoint `setting.temperature.celsius`, `setting.power`, `overlay` and `link.state`. Heating capabilities are read from `temperatures.celsius.{min,max,step}`. These responses are partly inferred from property accesses in the bundle and from the transformations; they do not make up an exhaustive server schema.

### Heating setpoint for one hour

```json
{
  "setting": {
    "type": "HEATING",
    "power": "ON",
    "temperature": {"celsius": 21.5}
  },
  "termination": {
    "typeSkillBasedApp": "TIMER",
    "durationInSeconds": 3600
  }
}
```

**Important detail of this version:** the embedded callers use `termination.typeSkillBasedApp` on the classic path. This field must not be replaced by `type` on the strength of older documentation.

Other terminations: `{"typeSkillBasedApp":"MANUAL"}` until cancelled, or `{"typeSkillBasedApp":"NEXT_TIME_BLOCK"}` until the next time block. No `durationInSeconds` is added in these two cases.

Turning off:

```json
{
  "setting": {"type": "HEATING", "power": "OFF"},
  "termination": {"typeSkillBasedApp": "MANUAL"}
}
```

The temperature is absent, not `0`. Back to schedule: `DELETE .../overlay` without a body.

The app can display the other zone types, but their commands stay disabled: the bundle's air conditioning / hot water conversions have not been reconstructed.

## 6. tado° X / Hops API

Source: `line-x` excerpt.

| Method | Path relative to `https://hops.tado.com` | Role |
| --- | --- | --- |
| GET | `/homes/{homeId}/rooms` | Rooms and states |
| GET | `/homes/{homeId}/rooms/{roomId}` | Individual state, observed but not used |
| POST | `/homes/{homeId}/rooms/{roomId}/manualControl` | Manual command |
| POST | `/homes/{homeId}/rooms/{roomId}/resumeSchedule` | Back to schedule |

The embedded mapper treats these rooms as heating, uses `connection.state === "CONNECTED"` and sets a scale of `min=5`, `max=30`, `step=0.1`. It reads `setting.temperature.value`, `sensorDataPoints`, `manualControlTermination` and `heatingPower`. Tado° Manager reuses this observed scale, which does not come from a validated X capabilities endpoint.

### Heating setpoint for one hour

```json
{
  "setting": {
    "power": "ON",
    "temperature": {"value": 21.5, "precision": 0.1}
  },
  "termination": {"type": "TIMER", "durationInSeconds": 3600}
}
```

Here the termination is **`type`**, not `typeSkillBasedApp`, and the temperature uses **`value`**, not `celsius`. The classic `setting.type` field is not added.

Other terminations: `{"type":"MANUAL"}` or `{"type":"NEXT_TIME_BLOCK"}`. The bundle explicitly removes the duration in these cases.

Turning off:

```json
{
  "setting": {"power": "OFF", "temperature": null},
  "termination": {"type": "MANUAL"}
}
```

Here the temperature is **`null`**, a difference from classic that must be kept. Back to schedule: `POST .../resumeSchedule` with the JSON body **`{}`**.

## 6a. Whole-home actions (community documentation)

These calls do not come from the analysed 10.12.0 app: they follow the community documentation
(OpenAPI specification kritsel/tado-openapispec-v2, PyTado) and remain **to be validated on a real installation**.
Each costs one request and goes through a native confirmation.

| Action | Classic (`my.tado.com/api/v2`) | tado° X (`hops.tado.com`) |
|---|---|---|
| Away / home mode | `PUT /homes/{id}/presenceLock` `{"homePresence":"AWAY"\|"HOME"}` | same (classic API) |
| Turn everything off | `POST /homes/{id}/overlay` `{"overlays":[{"room":"<id>","overlay":{setting OFF, termination MANUAL}}]}` | `POST /homes/{id}/quickActions/allOff` `{}` |
| Everything on schedule | `DELETE /homes/{id}/overlay?rooms=<id>,<id>` | `POST /homes/{id}/quickActions/resumeSchedule` `{}` |
| Boost | `POST /homes/{id}/overlay`, each room at its maximum, `TIMER` 1800 s | `POST /homes/{id}/quickActions/boost` `{}` |

Only the controllable heating rooms from the last read are targeted. The “away” state of a classic home
is read without any extra request from `zoneStates` (`tadoMode`); for tado° X it remains unknown.

## 7. Errors, pacing and command safety

The following rules are Tado° Manager choices, unless stated otherwise:

- **Manual** refresh only. A classic refresh costs two reads plus one capabilities read per heating room; X uses one read of the rooms. No numeric quota is assumed.
- A 15-second timeout for each request, response body included, via `AbortSignal.timeout`.
- GET refused with HTTP 401: one refresh, then a single retry with the new token.
- Command PUT, POST and DELETE: **no automatic retry**, even after a 401, timeout, 429 or server error. A transport error does not prove that the setpoint was not applied.
- 429: report a quota status and, if provided in numeric form, `Retry-After` in seconds. No retry loop. HTTP dates in `Retry-After` are not interpreted.
- 204 or empty responses: success without an object. Malformed JSON: explicit error. Remote error bodies are neither displayed nor logged.
- Positive numeric IDs, home present in the token, room previously loaded, online and controllable. The main process checks the temperature limits and step; the interface alone is not a security boundary.
- Allowed local durations: 60 to 86,400 seconds. This bound is a Tado° Manager restriction, not a proven server limit. The interface currently offers one hour.
- Native confirmation before each command. After acknowledgement, the user refreshes to see the actual state.

The main window is local, sandboxed, without Node, with context isolation, a CSP with no renderer network access and an IPC bridge limited to six operations. IPC is reserved for the main frame of the expected window. The remote sign-in window does not have this bridge; its cookies and caches are cleared on close. Permissions, downloads and new windows are refused.

### Daily quota

Source: public tado° documentation — [Limitation for REST API usage](https://help.tado.com/en/articles/12165739-limitation-for-rest-api-usage). 100 requests per day for a standard account, 20,000 with Auto-Assist or AI Assist. The quota is **per account**, across all clients, whatever the connection mode.

- Each response from `my.tado.com` or `hops.tado.com` is read for the `ratelimit: "perday";r=<remaining>` header (and `;t=<seconds before reset>` once exhausted). A possible `ratelimit-policy: "perday";q=<limit>` gives the limit. Responses from `login.tado.com` are counted separately and never change the API quota. **Format seen only in the documentation**, not on a real response.
- Without the header, the remaining count is decremented locally and shown as an estimate. The local counters (by type: sign-in, rooms, history, commands) only describe Tado° Manager since startup and are not persisted.
- Before each action, its cost is computed from memory, without any request. Cost above the remaining count: `QUOTA_INSUFFICIENT`. A read that would eat into the command reserve (10 by default, 0 to 50): native confirmation. Heating commands may use the reserve.
- After an HTTP 429 or `r=0;t=…`, the transport locally refuses any request to the API until the reset time (`Retry-After`, otherwise `t`, otherwise one hour).
- Savings: each zone's capabilities are read once per session. A classic refresh costs 2 requests instead of 2 + one per zone; past days of the history and `/me` stay in memory.

## 8. Regression and protocol changes

```bash
npm ci
npm run test:protocol
npm run test:coverage
npm run check
npm run smoke       # graphical session required; no tado° sign-in
```

The 35 protocol tests use the real client and its real transport, with a mocked `fetch` that refuses any unexpected request. No network access, account or device is needed. The contracts in [`../test/fixtures/contracts.json`](../test/fixtures/contracts.json) were transcribed from the excerpts independently of the client; the responses are explicitly synthetic, not captures.

In particular, they lock down:

- OAuth URL, scope, public client, PKCE S256, encoding, exact callback, CSRF, expiry and single use.
- Concurrent refresh, rotation, rejection and race with sign-out.
- Homes from the JWT, generation and separate classic/X endpoints.
- Exact methods, headers and bodies for each duration, OFF and back to schedule; absent vs `null` vs `{}`.
- Capabilities, step, bounds, unknown/offline zones and unsupported types.
- Bounded retry of reads, no retry of writes, 429, error redaction and a real expiry signal for a pending request.

The Electron smoke test separately checks the real startup, preload, IPC, CSP, sandbox and popup blocking. CI runs the syntax check, the offline tests with coverage and the dependency audit.

These tests detect a regression of the client against the **static contract of this version**, not a remote change on the server. Before claiming operational compatibility, a consented sign-in followed by a read must be performed, and only then a confirmed command on a chosen room. Never put real tokens, authorization codes, emails or home identifiers in the fixtures.
