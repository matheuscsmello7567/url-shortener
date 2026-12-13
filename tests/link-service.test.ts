import { describe, expect, it } from "vitest";
import { MemoryLinkStore } from "../src/adapters/memory-link-store.js";
import { CodeSpaceExhaustedError, InvalidUrlError } from "../src/domain/errors.js";
import { LinkService } from "../src/link-service.js";

function service(codes: string[] = ["code0001", "code0002", "code0003"], store = new MemoryLinkStore()) {
  let next = 0;
  const generated: string[] = [];
  const svc = new LinkService({
    store,
    policy: { ownHost: "sho.rt" },
    newCode: () => {
      const code = codes[next++] ?? "fallback";
      generated.push(code);
      return code;
    },
    now: () => new Date("2026-12-13T10:00:00.000Z"),
  });
  return { svc, store, generated };
}

describe("LinkService.shorten", () => {
  it("stores the normalized URL under a new code", async () => {
    const { svc, store } = service();
    const link = await svc.shorten("https://Example.com/path");
    expect(link).toEqual({
      code: "code0001",
      url: "https://example.com/path",
      createdAt: new Date("2026-12-13T10:00:00.000Z"),
    });
    expect(await store.findByCode("code0001")).toEqual(link);
  });

  it("refuses a bad URL with the reason, and stores nothing", async () => {
    const { svc, generated } = service();
    await expect(svc.shorten("javascript:alert(1)")).rejects.toEqual(
      new InvalidUrlError("scheme_not_allowed"),
    );
    expect(generated).toEqual([]);
  });

  it("gives the same URL a new code each time: no lookup tells who shortened what", async () => {
    const { svc } = service();
    const a = await svc.shorten("https://example.com/");
    const b = await svc.shorten("https://example.com/");
    expect(a.code).not.toBe(b.code);
  });

  it("tries a new code when the generated one is taken", async () => {
    const store = new MemoryLinkStore();
    await store.insert({ code: "taken001", url: "https://old.example/", createdAt: new Date(0) });
    const { svc, generated } = service(["taken001", "free0001"], store);
    expect((await svc.shorten("https://new.example/")).code).toBe("free0001");
    expect(generated).toEqual(["taken001", "free0001"]);
    expect((await store.findByCode("taken001"))?.url).toBe("https://old.example/");
  });

  it("gives up after 5 collisions in a row instead of looping forever", async () => {
    const store = new MemoryLinkStore();
    await store.insert({ code: "taken001", url: "https://old.example/", createdAt: new Date(0) });
    const { svc, generated } = service(Array<string>(10).fill("taken001"), store);
    await expect(svc.shorten("https://new.example/")).rejects.toBeInstanceOf(CodeSpaceExhaustedError);
    expect(generated).toHaveLength(5);
  });
});

describe("LinkService.resolve", () => {
  it("finds a stored link", async () => {
    const { svc } = service();
    const link = await svc.shorten("https://example.com/");
    expect(await svc.resolve(link.code)).toEqual(link);
  });

  it("returns undefined for an unknown code or one with an invalid format, without touching the store", async () => {
    const store = new MemoryLinkStore();
    let lookups = 0;
    const counting = Object.assign(Object.create(store) as MemoryLinkStore, {
      findByCode: (code: string) => {
        lookups++;
        return store.findByCode(code);
      },
    });
    const { svc } = service(undefined, counting);
    expect(await svc.resolve("nope0000")).toBeUndefined();
    expect(lookups).toBe(1);
    expect(await svc.resolve("../../etc/passwd")).toBeUndefined();
    expect(await svc.resolve("x".repeat(10_000))).toBeUndefined();
    expect(lookups).toBe(1);
  });

  it("re-checks the stored URL before redirecting, so a bad row (old rules, tampering) is never served", async () => {
    const store = new MemoryLinkStore();
    await store.insert({ code: "evil0001", url: "javascript:alert(1)", createdAt: new Date(0) });
    await store.insert({ code: "loop0001", url: "https://sho.rt/evil0001", createdAt: new Date(0) });
    const { svc } = service(undefined, store);
    expect(await svc.resolve("evil0001")).toBeUndefined();
    expect(await svc.resolve("loop0001")).toBeUndefined();
  });
});
