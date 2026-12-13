# Mutation testing (manual)

A test that has never failed proves nothing. `npm run mutation` ([`scripts/mutation.mjs`](../scripts/mutation.mjs))
applies each mutation below to one file, runs the whole suite with coverage off (so only a failing
assertion counts as a kill), then restores the file and checks it by SHA-256 before the next one.

Each mutation is a bug someone could plausibly write: a security check deleted, a limit
loosened, a default made unsafe. M31 to M38 break the fixes made after the delta-sev review; M39 brings back the full scan of the rate limiter.

## Run of 2026-12-13 (180 tests)

39 of 39 mutations killed

| # | Mutation | File | Killed by (one of) |
| --- | --- | --- | --- |
| M1 | scheme check removed (javascript: allowed) | `src/domain/url-policy.ts` | app.test.ts::refuses "javascript:alert(document.cookie)" with 400 and reason scheme_not_allowed |
| M2 | credentials in the URL allowed | `src/domain/url-policy.ts` | app.test.ts::refuses "https://bank.example@evil.example/" with 400 and reason credentials_not_allowed |
| M3 | links to the shortener itself allowed | `src/domain/url-policy.ts` | app.test.ts::refuses "https://sho.rt/code0001" with 400 and reason own_host |
| M4 | private address check removed | `src/domain/url-policy.ts` | app.test.ts::refuses "http://169.254.169.254/latest/meta-data/" with 400 and reason private_address |
| M5 | localhost names allowed | `src/domain/url-policy.ts` | url-policy.test.ts::rejects the local or private address http://localhost/admin |
| M6 | IPv4-mapped IPv6 range dropped | `src/domain/url-policy.ts` | url-policy.test.ts::rejects the local or private address http://[::ffff:127.0.0.1]/ |
| M7 | length checked before normalization only | `src/domain/url-policy.ts` | url-policy.test.ts::rejects URLs longer than the limit, measured after normalization |
| M8 | raw length not checked before parsing | `src/domain/url-policy.ts` | url-policy.test.ts::rejects raw input longer than the limit before parsing it |
| M9 | modulo bias (every byte used) | `src/domain/short-code.ts` | short-code.test.ts::drops bytes 248-255 instead of using modulo, so no character is more likely than another |
| M10 | code pattern not anchored | `src/domain/short-code.ts` | link-service.test.ts::returns undefined for an unknown code or one with an invalid format, without touching the store |
| M11 | no retry on collision | `src/link-service.ts` | link-service.test.ts::tries a new code when the generated one is taken |
| M12 | stored URL not re-checked before redirect | `src/link-service.ts` | app.test.ts::never redirects to a stored dangerous URL (404 instead) |
| M13 | code format not checked before lookup | `src/link-service.ts` | link-service.test.ts::returns undefined for an unknown code or one with an invalid format, without touching the store |
| M14 | insert overwrites an existing code | `src/adapters/sqlite-link-store.ts` | link-store.contract.test.ts::never overwrites an existing code: a second insert reports the collision |
| M15 | one request more than the limit | `src/adapters/fixed-window-rate-limiter.ts` | app.test.ts::limits creations per client and says when to retry (429 + Retry-After) |
| M16 | limiter grows without bound when full (no eviction) | `src/adapters/fixed-window-rate-limiter.ts` | rate-limiter.test.ts::when full of live keys, evicts the window that ends first: a flood of addresses cannot lock everyone out (SEV-1) |
| M17 | IPv6 addresses not grouped | `src/adapters/fixed-window-rate-limiter.ts` | rate-limiter.test.ts::groups IPv6 by /56, since one customer usually gets a /56 or a /48 |
| M18 | creation route not rate-limited | `src/http/app.ts` | app.test.ts::limits creations per client and says when to retry (429 + Retry-After) |
| M19 | body types coerced (42 -> "42") | `src/http/app.ts` | app.test.ts::refuses a body that is not {url: string} with 400 |
| M20 | extra body keys silently removed | `src/http/app.ts` | app.test.ts::refuses a body that is not {url: string} with 400 |
| M21 | security headers not sent | `src/http/app.ts` | app.test.ts::redirects with 302 to the stored URL, sending no Referer and caching nothing |
| M22 | Referer leaks to the target | `src/http/app.ts` | app.test.ts::redirects with 302 to the stored URL, sending no Referer and caching nothing |
| M23 | raw path and query string logged | `src/http/app.ts` | app.test.ts::keeps personal data out of the logs: no client IP, headers, query string, target URL or code |
| M24 | permanent 301 instead of 302 | `src/http/app.ts` | app.test.ts::does not rate-limit redirects |
| M25 | redirect cacheable | `src/http/app.ts` | app.test.ts::redirects with 302 to the stored URL, sending no Referer and caching nothing |
| M26 | internal error message echoed to the client | `src/http/app.ts` | app.test.ts::hides internal errors behind a generic 500 and logs them |
| M27 | body limit raised to 1 MiB | `src/http/app.ts` | app.test.ts::refuses bodies over 8 KiB with 413 before parsing them |
| M28 | listens on every interface by default | `src/config.ts` | config.test.ts::has safe defaults: loopback only, no proxy trusted, 10 links per minute |
| M29 | TRUST_PROXY=true accepted | `src/config.ts` | config.test.ts::refuses TRUST_PROXY=true: trusting any hop lets a client fake its IP and skip the rate limit |
| M30 | own host not wired from BASE_URL | `src/main.ts` | main.test.ts::refuses links to its own host |
| M31 | global creation cap not consulted (SEV-2) | `src/http/app.ts` | app.test.ts::caps creations for the whole service, so many addresses cannot fill the disk (SEV-2) |
| M32 | disabled links still served (SEV-2) | `src/adapters/sqlite-link-store.ts` | admin.test.ts::disables a link in the configured database |
| M33 | takedown command ignores the store's answer (SEV-2) | `src/admin.ts` | admin.test.ts::says so when the code is unknown or already disabled |
| M34 | IPv6 grouped by /64 again (SEV-1) | `src/adapters/fixed-window-rate-limiter.ts` | rate-limiter.test.ts::groups IPv6 by /56, since one customer usually gets a /56 or a /48 |
| M35 | window order not refreshed on restart (SEV-1) | `src/adapters/fixed-window-rate-limiter.ts` | rate-limiter.test.ts::orders windows by when they end, also after a window restarts |
| M36 | 6to4 range not blocked (SEV-3) | `src/domain/url-policy.ts` | url-policy.test.ts::rejects the local or private address http://[2002:7f00:1::]/ |
| M37 | router errors answered without security headers (SEV-4) | `src/http/app.ts` | app.test.ts::answers a malformed URL path with our own 400 and security headers, not Fastify's error (SEV-4) |
| M38 | HSTS not sent on an https origin (SEV-5) | `src/http/app.ts` | app.test.ts::sends HSTS only when BASE_URL is https (SEV-5) |
| M39 | every live window walked again for each new client (CPU) | `src/adapters/fixed-window-rate-limiter.ts` | rate-limiter.test.ts::admits a new client without walking every live window |
