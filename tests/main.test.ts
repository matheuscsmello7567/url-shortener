import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/main.js";

const dir = mkdtempSync(join(tmpdir(), "url-shortener-main-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("createServer", () => {
  it("wires the real pieces: SQLite, CSPRNG codes, rate limit, own host taken from BASE_URL", async () => {
    const app = createServer(
      loadConfig({
        DATABASE_PATH: ":memory:",
        BASE_URL: "https://sho.rt",
        RATE_LIMIT_MAX: "1",
        LOG_LEVEL: "silent",
      }),
    );
    const created = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: { url: "https://example.com/" },
    });
    expect(created.statusCode).toBe(201);
    const { code, shortUrl } = created.json<{ code: string; shortUrl: string }>();
    expect(code).toMatch(/^[0-9a-zA-Z]{8}$/);
    expect(shortUrl).toBe(`https://sho.rt/${code}`);

    const redirect = await app.inject({ method: "GET", url: `/${code}` });
    expect(redirect.headers.location).toBe("https://example.com/");

    const loop = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: { url: "https://sho.rt/x" },
    });
    expect(loop.statusCode).toBe(429); // the limit of 1 applies before the own-host rule
    await app.close();
  });

  it("refuses links to its own host", async () => {
    const app = createServer(
      loadConfig({ DATABASE_PATH: ":memory:", BASE_URL: "https://sho.rt", LOG_LEVEL: "silent" }),
    );
    const res = await app.inject({ method: "POST", url: "/api/links", payload: { url: "https://sho.rt/x" } });
    expect(res.json<{ reason: string }>().reason).toBe("own_host");
    await app.close();
  });

  it("creates the database folder and keeps links after a restart", async () => {
    const databasePath = join(dir, "nested", "links.db");
    const config = loadConfig({ DATABASE_PATH: databasePath, LOG_LEVEL: "silent" });
    const first = createServer(config);
    const { code } = (
      await first.inject({ method: "POST", url: "/api/links", payload: { url: "https://example.com/kept" } })
    ).json<{ code: string }>();
    await first.close();
    expect(existsSync(databasePath)).toBe(true);

    const second = createServer(config);
    expect((await second.inject({ method: "GET", url: `/${code}` })).headers.location).toBe(
      "https://example.com/kept",
    );
    await second.close();
  });
});
