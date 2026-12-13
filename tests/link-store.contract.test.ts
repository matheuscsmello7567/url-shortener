import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MemoryLinkStore } from "../src/adapters/memory-link-store.js";
import { SqliteLinkStore } from "../src/adapters/sqlite-link-store.js";
import type { Link, LinkStore } from "../src/ports.js";

const link = (code: string, url = "https://example.com/"): Link => ({
  code,
  url,
  createdAt: new Date("2026-12-13T10:00:00.000Z"),
});

// The same contract runs against every implementation of LinkStore (Liskov).
describe.each<[string, () => LinkStore]>([
  ["MemoryLinkStore", () => new MemoryLinkStore()],
  ["SqliteLinkStore (:memory:)", () => new SqliteLinkStore(":memory:")],
])("%s", (_name, create) => {
  it("stores a link and finds it by code", async () => {
    const store = create();
    expect(await store.insert(link("abcd1234", "https://example.com/a?b=c"))).toBe(true);
    expect(await store.findByCode("abcd1234")).toEqual(link("abcd1234", "https://example.com/a?b=c"));
    store.close();
  });

  it("returns undefined for an unknown code", async () => {
    const store = create();
    expect(await store.findByCode("zzzz9999")).toBeUndefined();
    store.close();
  });

  it("never overwrites an existing code: a second insert reports the collision", async () => {
    const store = create();
    await store.insert(link("abcd1234", "https://first.example/"));
    expect(await store.insert(link("abcd1234", "https://second.example/"))).toBe(false);
    expect((await store.findByCode("abcd1234"))?.url).toBe("https://first.example/");
    store.close();
  });

  it("treats codes as case-sensitive", async () => {
    const store = create();
    await store.insert(link("abcd1234"));
    expect(await store.findByCode("ABCD1234")).toBeUndefined();
    expect(await store.insert(link("ABCD1234"))).toBe(true);
    store.close();
  });

  it("disables a link: it is no longer found, and the code is never reused (SEV-2 takedown)", async () => {
    const store = create();
    await store.insert(link("phish001"));
    expect(await store.disable("phish001")).toBe(true);
    expect(await store.findByCode("phish001")).toBeUndefined();
    expect(await store.disable("phish001")).toBe(false);
    expect(await store.insert(link("phish001", "https://other.example/"))).toBe(false);
    expect(await store.disable("unknown1")).toBe(false);
    store.close();
  });

  it("stores the URL as data: quotes and SQL in it are kept verbatim", async () => {
    const store = create();
    const url = "https://example.com/?q=%27);DROP%20TABLE%20links;--&x='\"";
    await store.insert(link("sqlsql12", url));
    expect((await store.findByCode("sqlsql12"))?.url).toBe(url);
    store.close();
  });
});

describe("SqliteLinkStore on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "url-shortener-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps links across restarts", async () => {
    const path = join(dir, "links.db");
    const first = new SqliteLinkStore(path);
    await first.insert(link("persist1"));
    first.close();
    const second = new SqliteLinkStore(path);
    expect(await second.findByCode("persist1")).toEqual(link("persist1"));
    second.close();
  });

  it("stores only code, URL, creation and takedown time: no column for IP, user agent or owner", () => {
    const store = new SqliteLinkStore(join(dir, "schema.db"));
    expect(store.columnNames()).toEqual(["code", "url", "created_at", "disabled_at"]);
    store.close();
  });
});
