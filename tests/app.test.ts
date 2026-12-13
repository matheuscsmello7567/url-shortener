import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { FixedWindowRateLimiter } from "../src/adapters/fixed-window-rate-limiter.js";
import { MemoryLinkStore } from "../src/adapters/memory-link-store.js";
import { type AppOptions, buildApp } from "../src/http/app.js";
import { LinkService } from "../src/link-service.js";
import type { LinkStore } from "../src/ports.js";

function setup(
  overrides: Partial<AppOptions> & { store?: LinkStore; max?: number; globalMax?: number } = {},
) {
  const store = overrides.store ?? new MemoryLinkStore();
  let n = 0;
  const service = new LinkService({
    store,
    policy: { ownHost: "sho.rt" },
    newCode: () => `code${String(++n).padStart(4, "0")}`,
    now: () => new Date("2026-12-13T10:00:00.000Z"),
  });
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      logs.push(chunk.toString());
      done();
    },
  });
  const app = buildApp({
    service,
    limiter: new FixedWindowRateLimiter({ max: overrides.max ?? 3, windowMs: 60_000, maxKeys: 100 }),
    globalLimiter: new FixedWindowRateLimiter({
      max: overrides.globalMax ?? 1000,
      windowMs: 60_000,
      maxKeys: 1,
    }),
    baseUrl: "https://sho.rt",
    trustProxy: false,
    logger: { level: "info", stream },
    ...overrides,
  });
  return { app, store, logs };
}

const create = (app: ReturnType<typeof setup>["app"], url: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: "/api/links", payload: { url }, headers });

describe("POST /api/links", () => {
  it("creates a short link and answers 201 with the code and the full short URL", async () => {
    const { app } = setup();
    const res = await create(app, "https://Example.com/docs?page=2");
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe("https://sho.rt/api/links/code0001");
    expect(res.json()).toEqual({
      code: "code0001",
      shortUrl: "https://sho.rt/code0001",
      url: "https://example.com/docs?page=2",
      createdAt: "2026-12-13T10:00:00.000Z",
    });
  });

  it.each([
    ["javascript:alert(document.cookie)", "scheme_not_allowed"],
    ["data:text/html,<script>alert(1)</script>", "scheme_not_allowed"],
    ["https://bank.example@evil.example/", "credentials_not_allowed"],
    ["http://169.254.169.254/latest/meta-data/", "private_address"],
    ["https://sho.rt/code0001", "own_host"],
    ["not a url", "malformed"],
  ])("refuses %j with 400 and reason %s", async (url, reason) => {
    const { app } = setup();
    const res = await create(app, url);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_url", reason, message: expect.any(String) as string });
  });

  it("refuses a body that is not {url: string} with 400", async () => {
    const { app } = setup({ max: 10 });
    for (const payload of [{}, { url: 42 }, { url: "https://example.com", extra: true }, []]) {
      const res = await app.inject({ method: "POST", url: "/api/links", payload });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: string }>().error).toBe("invalid_request");
    }
  });

  it("refuses invalid JSON with 400 and does not echo the parser message", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: '{"url": "https://example.com"',
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_request", message: "the request body is not valid" });
  });

  it("accepts only JSON bodies (415 otherwise)", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: "url=https://example.com",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(res.statusCode).toBe(415);
    expect(res.json<{ error: string }>().error).toBe("unsupported_media_type");
  });

  it("refuses bodies over 8 KiB with 413 before parsing them", async () => {
    const { app } = setup();
    const res = await create(app, `https://example.com/${"a".repeat(9000)}`);
    expect(res.statusCode).toBe(413);
    expect(res.json<{ error: string }>().error).toBe("payload_too_large");
  });

  it("limits creations per client and says when to retry (429 + Retry-After)", async () => {
    const { app } = setup({ max: 2 });
    expect((await create(app, "https://example.com/1")).statusCode).toBe(201);
    expect((await create(app, "https://example.com/2")).statusCode).toBe(201);
    const res = await create(app, "https://example.com/3");
    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(res.json<{ error: string }>().error).toBe("rate_limited");
  });

  it("counts invalid attempts too, so the limit also slows down probing", async () => {
    const { app } = setup({ max: 1 });
    expect((await create(app, "javascript:x")).statusCode).toBe(400);
    expect((await create(app, "https://example.com/")).statusCode).toBe(429);
  });

  it("ignores X-Forwarded-For when no proxy is trusted, so a client cannot fake new IPs", async () => {
    const { app } = setup({ max: 1 });
    expect((await create(app, "https://example.com/", { "x-forwarded-for": "1.1.1.1" })).statusCode).toBe(
      201,
    );
    expect((await create(app, "https://example.com/", { "x-forwarded-for": "2.2.2.2" })).statusCode).toBe(
      429,
    );
  });

  it("uses the address the trusted proxy saw when TRUST_PROXY lists it", async () => {
    const { app } = setup({ max: 1, trustProxy: ["127.0.0.1"] });
    expect((await create(app, "https://example.com/", { "x-forwarded-for": "1.1.1.1" })).statusCode).toBe(
      201,
    );
    expect((await create(app, "https://example.com/", { "x-forwarded-for": "2.2.2.2" })).statusCode).toBe(
      201,
    );
    // A client prepending a fake address does not escape: only the hop the proxy added counts.
    const spoofed = await create(app, "https://example.com/", { "x-forwarded-for": "9.9.9.9, 1.1.1.1" });
    expect(spoofed.statusCode).toBe(429);
  });

  it("caps creations for the whole service, so many addresses cannot fill the disk (SEV-2)", async () => {
    const { app } = setup({ max: 5, globalMax: 2, trustProxy: ["127.0.0.1"] });
    const from = (ip: string) => create(app, "https://example.com/", { "x-forwarded-for": ip });
    expect((await from("1.1.1.1")).statusCode).toBe(201);
    expect((await from("2.2.2.2")).statusCode).toBe(201);
    const res = await from("3.3.3.3");
    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
  });

  it("checks the client's own limit first, so one noisy client does not use up the global cap", async () => {
    const { app } = setup({ max: 1, globalMax: 2, trustProxy: ["127.0.0.1"] });
    const from = (ip: string) => create(app, "https://example.com/", { "x-forwarded-for": ip });
    expect((await from("1.1.1.1")).statusCode).toBe(201);
    for (let i = 0; i < 5; i++) expect((await from("1.1.1.1")).statusCode).toBe(429);
    expect((await from("2.2.2.2")).statusCode).toBe(201);
  });

  it("does not rate-limit redirects", async () => {
    const { app } = setup({ max: 1 });
    await create(app, "https://example.com/");
    for (let i = 0; i < 5; i++) {
      expect((await app.inject({ method: "GET", url: "/code0001" })).statusCode).toBe(302);
    }
  });

  it("answers 503 when no free code is found, without details", async () => {
    const store: LinkStore = {
      insert: () => Promise.resolve(false),
      findByCode: () => Promise.resolve(undefined),
      disable: () => Promise.resolve(false),
      close: () => undefined,
    };
    const { app } = setup({ store });
    const res = await create(app, "https://example.com/");
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "unavailable", message: "try again later" });
  });
});

describe("GET /:code", () => {
  it("redirects with 302 to the stored URL, sending no Referer and caching nothing", async () => {
    const { app } = setup();
    await create(app, "https://example.com/target?x=1");
    const res = await app.inject({ method: "GET", url: "/code0001" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://example.com/target?x=1");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toBe("");
  });

  it("also answers HEAD", async () => {
    const { app } = setup();
    await create(app, "https://example.com/");
    const res = await app.inject({ method: "HEAD", url: "/code0001" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://example.com/");
  });

  it.each(["/zzzz9999", "/short", "/code0001x", "/code0001/", "/..%2f..%2fetc", "/%00"])(
    "answers 404 for %s",
    async (path) => {
      const { app } = setup();
      await create(app, "https://example.com/");
      const res = await app.inject({ method: "GET", url: path });
      expect(res.statusCode).toBe(404);
      expect(res.headers.location).toBeUndefined();
      expect(res.json<{ error: string }>().error).toBe("not_found");
    },
  );

  it("never redirects to a stored dangerous URL (404 instead)", async () => {
    const store = new MemoryLinkStore();
    await store.insert({ code: "evil0001", url: "javascript:alert(1)", createdAt: new Date(0) });
    const { app } = setup({ store });
    const res = await app.inject({ method: "GET", url: "/evil0001" });
    expect(res.statusCode).toBe(404);
    expect(res.headers.location).toBeUndefined();
  });
});

describe("GET /api/links/:code (preview)", () => {
  it("shows where a link goes without redirecting, so people can check before clicking", async () => {
    const { app } = setup();
    await create(app, "https://example.com/");
    const res = await app.inject({ method: "GET", url: "/api/links/code0001" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      code: "code0001",
      shortUrl: "https://sho.rt/code0001",
      url: "https://example.com/",
      createdAt: "2026-12-13T10:00:00.000Z",
    });
  });

  it("answers 404 for an unknown code", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "GET", url: "/api/links/zzzz9999" });
    expect(res.statusCode).toBe(404);
  });
});

describe("cross-cutting", () => {
  it("answers the health check", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("sends security headers on every response, errors included", async () => {
    const { app } = setup();
    for (const url of ["/healthz", "/nope", "/api/links/zzzz9999"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
    }
  });

  it("answers a malformed URL path with our own 400 and security headers, not Fastify's error (SEV-4)", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "GET", url: "/%E0%A4%A<svg>" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_request", message: "the request path is not valid" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body).not.toMatch(/FST_|svg/);
  });

  it("answers an over-long path parameter with the same fixed 400, without echoing it (SEV-4)", async () => {
    const { app } = setup();
    for (const url of [`/${"a".repeat(200)}`, `/api/links/${"a".repeat(200)}`]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "invalid_request", message: "the request path is not valid" });
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("sends HSTS only when BASE_URL is https (SEV-5)", async () => {
    const https = setup();
    const hsts = (await https.app.inject({ method: "GET", url: "/healthz" })).headers[
      "strict-transport-security"
    ];
    expect(hsts).toBe("max-age=31536000");
    const http = setup({ baseUrl: "http://localhost:3000" });
    const res = await http.app.inject({ method: "GET", url: "/healthz" });
    expect(res.headers["strict-transport-security"]).toBeUndefined();
  });

  it("answers unknown routes and methods with JSON 404", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "DELETE", url: "/api/links/code0001" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found", message: "not found" });
  });

  it("hides internal errors behind a generic 500 and logs them", async () => {
    const store: LinkStore = {
      insert: () => Promise.reject(new Error("disk on fire at /var/lib/secret/path")),
      findByCode: () => Promise.resolve(undefined),
      disable: () => Promise.resolve(false),
      close: () => undefined,
    };
    const { app, logs } = setup({ store });
    const res = await create(app, "https://example.com/");
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error", message: "something went wrong" });
    expect(res.body).not.toMatch(/disk on fire/);
    expect(logs.join("")).toMatch(/disk on fire/);
  });

  it("keeps personal data out of the logs: no client IP, headers, query string, target URL or code", async () => {
    const { app, logs } = setup({ trustProxy: ["127.0.0.1"] });
    await create(app, "https://example.com/private-target", {
      "x-forwarded-for": "198.51.100.23",
      "user-agent": "Secret-Browser/1.0",
    });
    await app.inject({ method: "GET", url: "/code0001?utm_source=newsletter&email=someone" });
    const text = logs.join("");
    expect(text).toMatch(/"method":"POST"/);
    // The route pattern, not the path: a short code can be a capability for a private link (SEV-5).
    expect(text).toMatch(/"url":"\/:code"/);
    expect(text).toMatch(/"statusCode":302/);
    for (const secret of [
      "198.51.100.23",
      "127.0.0.1",
      "Secret-Browser",
      "utm_source",
      "someone",
      "private-target",
      "code0001",
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
