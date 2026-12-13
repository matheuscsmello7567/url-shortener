// Smoke test of the real artifact, over real HTTP.
//   node scripts/smoke.mjs                  -> starts dist/index.js twice (checks the restart keeps links),
//                                              then takes the link down with dist/disable-link.js
//   node scripts/smoke.mjs --url <origin>   -> checks a server already running (the Docker image in CI)
// The server under test must run with RATE_LIMIT_MAX=3.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const urlFlag = process.argv.indexOf("--url");
const external = urlFlag === -1 ? undefined : process.argv[urlFlag + 1];
const port = 38_000 + Math.floor(Math.random() * 1000);
const base = external ?? `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), "url-shortener-smoke-"));
let output = "";

function check(condition, message) {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`ok - ${message}`);
}

function start() {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/index.js"], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BASE_URL: base,
      DATABASE_PATH: join(dir, "links.db"),
      RATE_LIMIT_MAX: "3",
      RATE_LIMIT_GLOBAL_MAX: "100",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return child;
}

async function stop(child) {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

async function waitUntilUp() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start:\n${output}`);
}

const post = (url) =>
  fetch(`${base}/api/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

let child = external ? undefined : start();
try {
  await waitUntilUp();
  const health = await fetch(`${base}/healthz`);
  check(health.status === 200, "GET /healthz answers 200");
  check(health.headers.get("x-content-type-options") === "nosniff", "security headers are sent");

  const created = await post("https://example.com/smoke-target");
  const body = await created.json();
  check(created.status === 201, "POST /api/links creates a link (201)");
  check(/^[0-9a-zA-Z]{8}$/.test(body.code), "the code is 8 base62 characters");
  check(body.shortUrl === `${base}/${body.code}`, "shortUrl is built on BASE_URL");

  const redirect = await fetch(`${base}/${body.code}`, { redirect: "manual" });
  check(redirect.status === 302, "GET /:code redirects (302)");
  check(redirect.headers.get("location") === "https://example.com/smoke-target", "Location is the target");
  check(redirect.headers.get("referrer-policy") === "no-referrer", "the redirect sends no Referer");

  const preview = await fetch(`${base}/api/links/${body.code}`);
  check((await preview.json()).url === "https://example.com/smoke-target", "the preview shows the target");

  const js = await post("javascript:alert(1)");
  check(js.status === 400 && (await js.json()).reason === "scheme_not_allowed", "javascript: is refused");
  const metadata = await post("http://169.254.169.254/latest/meta-data/");
  check((await metadata.json()).reason === "private_address", "private addresses are refused");

  const limited = await post("https://example.com/one-too-many");
  check(limited.status === 429, "the 4th creation in a minute is rate-limited (429)");
  check(Number(limited.headers.get("retry-after")) > 0, "429 carries Retry-After");

  const missing = await fetch(`${base}/zzzz9999`, { redirect: "manual" });
  check(missing.status === 404 && missing.headers.get("location") === null, "unknown codes answer 404");

  if (child) {
    await stop(child);
    child = start();
    await waitUntilUp();
    const again = await fetch(`${base}/${body.code}`, { redirect: "manual" });
    check(
      again.headers.get("location") === "https://example.com/smoke-target",
      "links survive a restart (SQLite)",
    );
    check(output.includes('"statusCode":302'), "requests are logged");
    check(!output.includes("smoke-target"), "logs hold no target URL");
    check(!output.includes("remoteAddress"), "logs hold no client IP");
    check(!output.includes(body.code), "logs hold no short code (route pattern only)");

    // Operator takedown through the real command, while the server is running.
    const takedown = spawnSync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", "dist/disable-link.js", body.code],
      { env: { ...process.env, DATABASE_PATH: join(dir, "links.db") }, encoding: "utf8" },
    );
    check(
      takedown.status === 0 && takedown.stdout.includes(`disabled ${body.code}`),
      "disable-link succeeds",
    );
    const gone = await fetch(`${base}/${body.code}`, { redirect: "manual" });
    check(gone.status === 404, "a disabled link answers 404 at once");
  }
  console.log("smoke test passed");
} finally {
  if (child) await stop(child);
  rmSync(dir, { recursive: true, force: true });
}
