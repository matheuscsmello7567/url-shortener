import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SqliteLinkStore } from "../src/adapters/sqlite-link-store.js";
import { disableLink } from "../src/admin.js";

const dir = mkdtempSync(join(tmpdir(), "url-shortener-admin-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("disableLink (operator takedown, SEV-2)", () => {
  it("disables a link in the configured database", async () => {
    const path = join(dir, "links.db");
    const store = new SqliteLinkStore(path);
    await store.insert({ code: "phish001", url: "https://evil.example/", createdAt: new Date(0) });
    store.close();

    expect(await disableLink(["phish001"], { DATABASE_PATH: path })).toEqual({
      exitCode: 0,
      message: "disabled phish001",
    });
    const after = new SqliteLinkStore(path);
    expect(await after.findByCode("phish001")).toBeUndefined();
    after.close();
  });

  it("says so when the code is unknown or already disabled", async () => {
    const path = join(dir, "empty.db");
    expect(await disableLink(["nope0000"], { DATABASE_PATH: path })).toEqual({
      exitCode: 1,
      message: "no active link with code nope0000",
    });
  });

  it.each([[[]], [["a", "b"]], [["../../etc"]]])("refuses the arguments %j with usage", async (args) => {
    const result = await disableLink(args, { DATABASE_PATH: join(dir, "x.db") });
    expect(result.exitCode).toBe(2);
    expect(result.message).toMatch(/usage/);
  });

  it("reports a bad configuration instead of crashing", async () => {
    const result = await disableLink(["phish001"], { DATABASE_PATH: "" });
    expect(result.exitCode).toBe(2);
    expect(result.message).toMatch(/DATABASE_PATH/);
  });
});
