// Manual mutation testing: break the code on purpose, one change at a time, and check
// that at least one test fails. A test that has never failed proves nothing.
//
//   npm run mutation              -> runs every mutation, prints a markdown table
//   npm run mutation -- M3 M7     -> runs only those
//
// Coverage is off during the runs, so only a failing assertion counts as a kill.
// Each file is restored and checked by SHA-256 before the next mutation.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MUTATIONS = [
  // url-policy: what may become a short link
  [
    "M1",
    "scheme check removed (javascript: allowed)",
    "src/domain/url-policy.ts",
    "if (!ALLOWED_PROTOCOLS.has(url.protocol))",
    "if (false)",
  ],
  [
    "M2",
    "credentials in the URL allowed",
    "src/domain/url-policy.ts",
    `if (url.username !== "" || url.password !== "")`,
    "if (false)",
  ],
  [
    "M3",
    "links to the shortener itself allowed",
    "src/domain/url-policy.ts",
    "if (host === canonicalHost(policy.ownHost))",
    "if (false)",
  ],
  [
    "M4",
    "private address check removed",
    "src/domain/url-policy.ts",
    "if (isPrivateHost(host))",
    "if (false)",
  ],
  [
    "M5",
    "localhost names allowed",
    "src/domain/url-policy.ts",
    `if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;`,
    "",
  ],
  ["M6", "IPv4-mapped IPv6 range dropped", "src/domain/url-policy.ts", `["::ffff:0:0", 96],`, ""],
  [
    "M7",
    "length checked before normalization only",
    "src/domain/url-policy.ts",
    "if (url.href.length > MAX_URL_LENGTH)",
    "if (false)",
  ],
  [
    "M8",
    "raw length not checked before parsing",
    "src/domain/url-policy.ts",
    "if (input.length > MAX_URL_LENGTH)",
    "if (false)",
  ],
  // short codes
  [
    "M9",
    "modulo bias (every byte used)",
    "src/domain/short-code.ts",
    "const UNBIASED_LIMIT = 256 - (256 % CODE_ALPHABET.length);",
    "const UNBIASED_LIMIT = 256;",
  ],
  [
    "M10",
    "code pattern not anchored",
    "src/domain/short-code.ts",
    "new RegExp(`^[0-9a-zA-Z]{${String(CODE_LENGTH)}}$`)",
    "new RegExp(`[0-9a-zA-Z]{${String(CODE_LENGTH)}}`)",
  ],
  // use case
  [
    "M11",
    "no retry on collision",
    "src/link-service.ts",
    "const MAX_ATTEMPTS = 5;",
    "const MAX_ATTEMPTS = 1;",
  ],
  [
    "M12",
    "stored URL not re-checked before redirect",
    "src/link-service.ts",
    "return checkTargetUrl(link.url, this.deps.policy).ok ? link : undefined;",
    "return link;",
  ],
  [
    "M13",
    "code format not checked before lookup",
    "src/link-service.ts",
    "if (!isValidCode(code)) return undefined;",
    "",
  ],
  // storage
  [
    "M14",
    "insert overwrites an existing code",
    "src/adapters/sqlite-link-store.ts",
    "ON CONFLICT (code) DO NOTHING",
    "ON CONFLICT (code) DO UPDATE SET url = excluded.url",
  ],
  // rate limit
  [
    "M15",
    "one request more than the limit",
    "src/adapters/fixed-window-rate-limiter.ts",
    "if (window.count >= max)",
    "if (window.count > max)",
  ],
  [
    "M16",
    "limiter grows without bound when full (no eviction)",
    "src/adapters/fixed-window-rate-limiter.ts",
    "if (this.#windows.size >= maxKeys) this.#evictOldest();",
    "",
  ],
  [
    "M17",
    "IPv6 addresses not grouped",
    "src/adapters/fixed-window-rate-limiter.ts",
    "if (isIP(address) !== 6) return address;",
    "return address;",
  ],
  [
    "M18",
    "creation route not rate-limited",
    "src/http/app.ts",
    "        if (decision.allowed) {",
    "        if (decision.allowed || true) {",
  ],
  // HTTP
  ["M19", 'body types coerced (42 -> "42")', "src/http/app.ts", "coerceTypes: false", "coerceTypes: true"],
  [
    "M20",
    "extra body keys silently removed",
    "src/http/app.ts",
    "removeAdditional: false",
    "removeAdditional: true",
  ],
  [
    "M21",
    "security headers not sent",
    "src/http/app.ts",
    "    reply.headers(headers);\n    done(null, payload);",
    "    done(null, payload);",
  ],
  [
    "M22",
    "Referer leaks to the target",
    "src/http/app.ts",
    `"referrer-policy": "no-referrer",`,
    `"referrer-policy": "unsafe-url",`,
  ],
  [
    "M23",
    "raw path and query string logged",
    "src/http/app.ts",
    `url: req.routeOptions?.url ?? "(no route)",`,
    "url: req.url,",
  ],
  ["M24", "permanent 301 instead of 302", "src/http/app.ts", "reply.code(302)", "reply.code(301)"],
  ["M25", "redirect cacheable", "src/http/app.ts", `.header("cache-control", "no-store")`, ""],
  [
    "M26",
    "internal error message echoed to the client",
    "src/http/app.ts",
    `{ error: "internal_error", message: "something went wrong" }`,
    `{ error: "internal_error", message: error.message }`,
  ],
  [
    "M27",
    "body limit raised to 1 MiB",
    "src/http/app.ts",
    "const BODY_LIMIT = 8 * 1024;",
    "const BODY_LIMIT = 1024 * 1024;",
  ],
  // config and wiring
  [
    "M28",
    "listens on every interface by default",
    "src/config.ts",
    `host: env.HOST ?? "127.0.0.1",`,
    `host: env.HOST ?? "0.0.0.0",`,
  ],
  [
    "M29",
    "TRUST_PROXY=true accepted",
    "src/config.ts",
    `["loopback", "linklocal", "uniquelocal"]`,
    `["loopback", "linklocal", "uniquelocal", "true"]`,
  ],
  [
    "M30",
    "own host not wired from BASE_URL",
    "src/main.ts",
    "ownHost: new URL(config.baseUrl).hostname",
    `ownHost: "localhost"`,
  ],
  // fixes from the delta-sev review
  [
    "M31",
    "global creation cap not consulted (SEV-2)",
    "src/http/app.ts",
    `if (decision.allowed) decision = globalLimiter.hit("global");`,
    "",
  ],
  [
    "M32",
    "disabled links still served (SEV-2)",
    "src/adapters/sqlite-link-store.ts",
    "FROM links WHERE code = ? AND disabled_at IS NULL",
    "FROM links WHERE code = ?",
  ],
  [
    "M33",
    "takedown command ignores the store's answer (SEV-2)",
    "src/admin.ts",
    "return (await store.disable(code))",
    "return (await store.disable(code)) || true",
  ],
  [
    "M34",
    "IPv6 grouped by /64 again (SEV-1)",
    "src/adapters/fixed-window-rate-limiter.ts",
    "d & 0xff00",
    "d",
  ],
  [
    "M35",
    "window order not refreshed on restart (SEV-1)",
    "src/adapters/fixed-window-rate-limiter.ts",
    "      this.#windows.delete(key);\n      window = { count: 0",
    "      window = { count: 0",
  ],
  ["M36", "6to4 range not blocked (SEV-3)", "src/domain/url-policy.ts", `["2002::", 16],`, ""],
  [
    "M37",
    "router errors answered without security headers (SEV-4)",
    "src/http/app.ts",
    "      reply.headers(headers);\n      sendError(reply, 400",
    "      sendError(reply, 400",
  ],
  [
    "M38",
    "HSTS not sent on an https origin (SEV-5)",
    "src/http/app.ts",
    `{ ...SECURITY_HEADERS, "strict-transport-security": "max-age=31536000" }`,
    "{ ...SECURITY_HEADERS }",
  ],
  [
    "M39",
    "every live window walked again for each new client (CPU)",
    "src/adapters/fixed-window-rate-limiter.ts",
    "if (time < window.resetAt) return;",
    "if (time < window.resetAt) continue;",
  ],
];

const only = new Set(process.argv.slice(2));
const selected = MUTATIONS.filter(([id]) => only.size === 0 || only.has(id));
const sha = (text) => createHash("sha256").update(text).digest("hex");
const report = join(tmpdir(), `mutation-${process.pid}.json`);
const rows = [];

for (const [id, name, file, from, to] of selected) {
  const original = readFileSync(file, "utf8");
  const parts = original.split(from);
  if (parts.length !== 2) throw new Error(`${id}: pattern must occur exactly once in ${file}`);
  writeFileSync(file, parts.join(to));
  let result;
  try {
    result = spawnSync(
      process.platform === "win32" ? "npx.cmd" : "npx",
      ["vitest", "run", "--coverage.enabled=false", "--reporter=json", `--outputFile=${report}`],
      { encoding: "utf8", shell: process.platform === "win32" },
    );
  } finally {
    writeFileSync(file, original);
    if (sha(readFileSync(file, "utf8")) !== sha(original)) throw new Error(`${id}: ${file} not restored`);
  }
  let killer = "";
  try {
    const json = JSON.parse(readFileSync(report, "utf8"));
    const failed = json.testResults.flatMap((suite) =>
      suite.assertionResults
        .filter((test) => test.status === "failed")
        .map((test) => `${suite.name.split(/[\\/]/).pop()}::${test.title}`),
    );
    killer = failed[0] ?? "";
  } catch {
    killer = result.status !== 0 ? "(suite failed to run)" : "";
  }
  const killed = result.status !== 0;
  rows.push(`| ${id} | ${name} | \`${file}\` | ${killed ? killer : "**SURVIVED**"} |`);
  console.error(`${id} ${killed ? "killed" : "SURVIVED"} - ${name}`);
}
rmSync(report, { force: true });

const killed = rows.filter((row) => !row.includes("**SURVIVED**")).length;
console.log(`${killed} of ${rows.length} mutations killed\n`);
console.log("| # | Mutation | File | Killed by (one of) |\n| --- | --- | --- | --- |");
console.log(rows.join("\n"));
process.exit(killed === rows.length ? 0 : 1);
