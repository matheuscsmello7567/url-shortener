# url-shortener

[![CI](https://github.com/matheuscsmello7567/url-shortener/actions/workflows/ci.yml/badge.svg)](https://github.com/matheuscsmello7567/url-shortener/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **A URL shortener API that cannot be turned into an attack tool: it only redirects to public http(s) pages, never to `javascript:`, `data:` or your router, limits how fast links are created, and stores no personal data.**

## Demo

```console
$ curl -s -X POST localhost:3000/api/links -H 'content-type: application/json' \
    -d '{"url": "https://github.com/matheuscsmello7567"}'
{"code":"XMMJ2h62","shortUrl":"http://localhost:3000/XMMJ2h62","url":"https://github.com/matheuscsmello7567","createdAt":"2026-12-13T09:34:49.024Z"}

$ curl -si localhost:3000/XMMJ2h62 | grep -iE '^(HTTP|location|referrer)'
HTTP/1.1 302 Found
location: https://github.com/matheuscsmello7567
referrer-policy: no-referrer

$ curl -s -X POST localhost:3000/api/links -H 'content-type: application/json' \
    -d '{"url": "javascript:alert(document.cookie)"}'
{"error":"invalid_url","reason":"scheme_not_allowed","message":"this URL cannot be shortened"}
```

## API

| Method and path | What it does | Answers |
| --- | --- | --- |
| `POST /api/links` with `{"url": "..."}` | Creates a short link | `201` link · `400` invalid · `413` too big · `415` not JSON · `429` rate-limited (`Retry-After`) |
| `GET /:code` (and `HEAD`) | Redirects to the target | `302` with `Location` · `404` |
| `GET /api/links/:code` | Shows where a link goes, without going there | `200` link · `404` |
| `GET /healthz` | Health check | `200` |

Errors are always JSON: `{"error": "...", "message": "..."}`; an invalid URL also has a `reason`: `not_a_string`, `too_long`, `malformed`, `scheme_not_allowed`, `credentials_not_allowed`, `own_host` or `private_address`.

Taking down an abusive link (operator command, same `DATABASE_PATH` as the server; the link answers 404 from the next request on and its code is never reused):

```bash
npm run disable-link -- XMMJ2h62
```

## How it works

```text
POST /api/links
  -> rate limit per client, then for the whole service (before anything else, so failed
     attempts count too)
  -> body: exactly {"url": string}, at most 8 KiB, no type coercion
  -> URL policy: WHATWG parse + normalize, http(s) only, <= 2048 chars, no user:pass@,
     not this service, not a loopback/private/link-local address
  -> 8-character base62 code from the OS CSPRNG, inserted with "ON CONFLICT DO NOTHING";
     taken -> new code, up to 5 times
GET /:code
  -> code format checked before any lookup; disabled links are not found
  -> the stored URL goes through the same policy again (defense in depth)
  -> 302 + Location, Cache-Control: no-store, Referrer-Policy: no-referrer
```

The code is layered: `src/domain/` (rules, no I/O), `src/link-service.ts` (use case), `src/ports.ts` (interfaces), `src/adapters/` (SQLite, in-memory store, rate limiter), `src/http/app.ts` (Fastify), `src/admin.ts` (takedown command) and `src/main.ts` (the only place that picks concrete classes).

## Threat model

Anyone on the internet can create links and anyone can be sent one. The attacker wants to use the service against its visitors, against its operator, or to overload it.

| Threat | Defense | Where |
| --- | --- | --- |
| Open redirect to code: `javascript:`, `data:`, `vbscript:`, `file:` and friends (XSS or phishing through a trusted domain) | Allow-list of `http:` and `https:` after the WHATWG parser, which also undoes tricks like `java\tscript:` or leading spaces; anything else is refused | `src/domain/url-policy.ts` |
| A bad row in the database (old rules, manual edit, tampering) still being served | Every redirect checks the stored URL against today's policy; a failing one answers 404 | `src/link-service.ts` |
| Header injection through the `Location` header | Only the parser's normalized `href` is stored and sent: percent-encoded, punycode host, no raw CR/LF | `src/domain/url-policy.ts` |
| Phishing that hides the real host (`https://bank.example@evil.example`) | URLs with a user name or password are refused | `src/domain/url-policy.ts` |
| Links aimed at the visitor's own network (router admin pages, `localhost`, cloud metadata `169.254.169.254`) | Loopback, private, CGNAT, link-local, multicast, documentation and reserved IPv4/IPv6 literals are refused, including IPv6 wrappers of IPv4 (mapped `::ffff:`, compatible `::127.0.0.1`, NAT64, 6to4, Teredo) and odd forms like `http://2130706433/` (normalized to `127.0.0.1` first) | `src/domain/url-policy.ts` |
| SSRF | The service never fetches, previews or resolves the target URL: no outbound request or DNS lookup exists, so there is nothing to forge | whole codebase |
| Redirect loops and chains that hide the final target | Links to the service's own host (from `BASE_URL`) are refused | `src/domain/url-policy.ts`, `src/main.ts` |
| Guessing or listing other people's links | Codes come from `crypto.randomBytes` with rejection sampling (no modulo bias): 62^8 ≈ 2.2 × 10^14 codes; the same URL gets a new code every time, so creating a link reveals nothing about links others made | `src/domain/short-code.ts`, `src/link-service.ts` |
| Code collisions overwriting a link | The code is the primary key and the insert is `ON CONFLICT DO NOTHING`; a collision is retried with a new code (atomic, no check-then-insert race), up to 5 times, then 503 | `src/adapters/sqlite-link-store.ts`, `src/link-service.ts` |
| Mass creation (spam, filling the disk) | Fixed-window rate limit on creation, per client (default 10 per minute) and for the whole service (default 600 per minute, so the database grows at most about 860k rows a day); IPv6 clients are grouped by `/56`, so a VPS with a `/48` gets at most 256 keys instead of 65 536 | `src/adapters/fixed-window-rate-limiter.ts`, `src/http/app.ts` |
| Locking everyone out by flooding the limiter with addresses | The limiter's memory is bounded (10 000 clients); when full it evicts the window that ends first instead of refusing new clients | `src/adapters/fixed-window-rate-limiter.ts` |
| A phishing or malware link already created | `npm run disable-link -- <code>` takes it down at once; the row stays with `disabled_at` set, so the code never points anywhere else | `src/admin.ts`, `src/adapters/sqlite-link-store.ts` |
| Faking `X-Forwarded-For` to dodge the limit | Ignored by default. `TRUST_PROXY` takes only the addresses or CIDRs of your proxies; `true`, `*` and hop counts are refused at startup | `src/config.ts` |
| Big or malformed requests | 8 KiB body limit before parsing, JSON only, strict schema (no extra keys, no coercion), path parameters over 16 characters and bad percent-encoding answered by the same handler, fixed error messages that never echo the input, parser or internal errors | `src/http/app.ts` |
| Personal data (LGPD/GDPR) | The table has four columns: code, URL, creation time and takedown time. No IP, user agent, referrer or account is stored; client addresses live only in the limiter's memory for one window; logs have the method, the route pattern (`/:code`, never the code or the query string), the status and the time | `src/adapters/sqlite-link-store.ts`, `src/http/app.ts` |
| Clickjacking, MIME sniffing, Referer leaks, downgrade | `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` on every response, plus `Strict-Transport-Security` when `BASE_URL` is https | `src/http/app.ts` |
| Supply chain and CI | One runtime dependency (Fastify); SQLite is built into Node; `package-lock.json` + `npm ci --ignore-scripts`; actions pinned by commit SHA; `permissions: {}` at the top and `contents: read` per job; `persist-credentials: false`; workflows linted by zizmor; Docker base image pinned by digest; Dependabot with a 7-day cooldown | `.github/`, `Dockerfile` |
| Container escape surface | Runs as the unprivileged `node` user; CI runs it with a read-only root filesystem and checks the user is not root | `Dockerfile`, `.github/workflows/ci.yml` |

Not covered:

- **Reputation.** The policy does not know whether a public site is malicious: a phishing page on a public host passes, and so does a look-alike domain (`https://аpple.com/`, Cyrillic `а`, is stored as `xn--pple-43d.com`). A real service would add a reputation check such as Google Safe Browsing; here the answer is the takedown command.
- **Names, not addresses.** Host names that *resolve* to private addresses (`127.0.0.1.nip.io`) and single-label names (`http://intranet/`) pass: the service makes no DNS lookups, by design, and the visitor's browser does the resolving.
- **Deployment.** Behind a reverse proxy without `TRUST_PROXY`, every client shares the proxy's address and therefore one rate-limit bucket; set `TRUST_PROXY` to the proxy's address. The limiter lives in one process, so several replicas need a shared store (Redis). The global cap means a determined attacker with many addresses can still use up creation for everyone for one window; that is the price of a bounded database.
- **Ownership.** There is no authentication, so creators cannot edit or delete their links; only the operator can take one down.

## Stack

- TypeScript (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) on Node 24
- Fastify 5 (HTTP, JSON schema validation, structured logs) · SQLite through the built-in `node:sqlite`
- Tests: Vitest (100% line and branch coverage, no network) · Lint: ESLint `strictTypeChecked` + Prettier · CI: GitHub Actions + zizmor · Docker

## Run

```bash
npm ci && npm run dev
```

Needs Node 24. Listens on `http://127.0.0.1:3000` and keeps links in `data/links.db`. With Docker instead:

```bash
docker build -t url-shortener . && docker run -p 3000:3000 -v links:/data url-shortener
```

Settings are environment variables, all optional; [`.env.example`](.env.example) lists them with their defaults: `HOST`, `PORT`, `BASE_URL`, `DATABASE_PATH`, `RATE_LIMIT_MAX`, `RATE_LIMIT_GLOBAL_MAX`, `RATE_LIMIT_WINDOW_SECONDS`, `TRUST_PROXY`, `LOG_LEVEL`. A bad value stops the server at startup with the variable's name.

## Test

```bash
npm test
```

- `npm run smoke` starts the built `dist/` over real HTTP, checks creation, redirect, refusals, the rate limit and the logs, restarts it, checks the link survived, then takes it down with `dist/disable-link.js` and checks it answers 404. CI also runs it against the Docker container, after waiting for the image's `HEALTHCHECK` and checking it does not run as root.
- `npm run mutation` breaks the code on purpose, one change at a time, and checks that a test fails each time: see [`docs/mutation-testing.md`](docs/mutation-testing.md).

## Technical decisions

- **TypeScript and Fastify, not Python** — Planned with the delta-boss agent. Projects 1 to 5 are Python and project 6 is a TypeScript GitHub Action; a TypeScript web service shows the backend side of the same stack. Fastify brings JSON schema validation and structured logging built in, and `inject()` tests the whole HTTP layer without opening a socket. Go would have been a third stack, but the goal here was depth, not another language.
- **`node:sqlite`, not a native add-on or an ORM** — no compile step, no extra dependency, and prepared statements with bound parameters only. The cost: the module still prints an experimental warning, silenced in `npm start`. Postgres was rejected as overkill for a single-table service.
- **Storage behind an interface** — `LinkService` depends on `LinkStore`, not on SQLite. `MemoryLinkStore` and `SqliteLinkStore` pass the same contract test, so a Postgres or Redis store is one more class and one line in `src/main.ts`.
- **Random codes, not a counter or a hash** — a counter is enumerable and leaks how many links exist; a hash of the URL gives the same code to the same URL, which tells anyone whether a URL was shortened before. Random codes avoid both, at the price of handling collisions, which the unique key makes atomic.
- **Re-check on redirect** — the policy runs when a link is created and again when it is followed, so tightening a rule also protects old links.
- **302, not 301** — browsers cache a 301 forever, so a link removed for abuse would keep working for whoever clicked it once.
- **Own rate limiter instead of a plugin** — about 70 lines, fully tested, with `/56` grouping for IPv6, a global cap and bounded memory that evicts instead of locking clients out; `@fastify/rate-limit` would be the choice once several replicas need Redis.
- **`TRUST_PROXY` takes addresses, not "true" or a hop count** — trusting every hop lets any client write its own `X-Forwarded-For` and skip the limit; Fastify 5 also stopped honoring bare hop counts for the same reason.
- **Takedown keeps the row** — a disabled link stays in the table with `disabled_at` set instead of being deleted, so its code can never be handed out again for a different target.
- **No URL preview fetching** — showing a page title would need the server to request the target, which is the SSRF surface this design avoids. `GET /api/links/:code` shows the target URL instead.
- **Security review by an agent, fixed with red-green tests** — the delta-sev agent reviewed the first version and found no critical or high issue, and five smaller ones: a flood of IPv6 `/64`s from one `/48` could fill the limiter and lock everyone out; there was no global cap and no takedown; a few IPv6 wrappers of private IPv4 (`::127.0.0.1`, 6to4, Teredo) passed; two router errors skipped the error handler and the security headers; and HSTS was missing, codes appeared in logs and CI ran npm install scripts. Each got a failing test first, then the fix.
- **Tests that can fail** — a setup file blocks sockets and `fetch` in every test, and a [manual mutation test](docs/mutation-testing.md) shows the suite catches broken code.

## License

[MIT](LICENSE)
