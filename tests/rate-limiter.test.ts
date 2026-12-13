import { describe, expect, it } from "vitest";
import { FixedWindowRateLimiter, clientKey } from "../src/adapters/fixed-window-rate-limiter.js";

function limiter(options: { max?: number; windowMs?: number; maxKeys?: number } = {}) {
  let now = 1_000_000;
  const instance = new FixedWindowRateLimiter({
    max: options.max ?? 3,
    windowMs: options.windowMs ?? 60_000,
    maxKeys: options.maxKeys ?? 100,
    now: () => now,
  });
  return {
    instance,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("FixedWindowRateLimiter", () => {
  it("allows up to max hits per window, then refuses with the seconds left", () => {
    const { instance, advance } = limiter();
    expect(instance.hit("a")).toEqual({ allowed: true });
    expect(instance.hit("a")).toEqual({ allowed: true });
    expect(instance.hit("a")).toEqual({ allowed: true });
    expect(instance.hit("a")).toEqual({ allowed: false, retryAfterSeconds: 60 });
    advance(59_001);
    expect(instance.hit("a")).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it("starts a new window after the old one ends", () => {
    const { instance, advance } = limiter({ max: 1 });
    instance.hit("a");
    expect(instance.hit("a").allowed).toBe(false);
    advance(60_000);
    expect(instance.hit("a")).toEqual({ allowed: true });
    expect(instance.hit("a").allowed).toBe(false);
  });

  it("counts each key on its own", () => {
    const { instance } = limiter({ max: 1 });
    expect(instance.hit("a").allowed).toBe(true);
    expect(instance.hit("b").allowed).toBe(true);
    expect(instance.hit("a").allowed).toBe(false);
  });

  it("keeps memory bounded: when full it first drops expired keys", () => {
    const { instance, advance } = limiter({ max: 1, maxKeys: 2 });
    instance.hit("a");
    instance.hit("b");
    advance(60_000);
    expect(instance.hit("c")).toEqual({ allowed: true });
    expect(instance.size).toBe(1);
  });

  it("fails closed when full of live keys, instead of growing without limit", () => {
    const { instance } = limiter({ max: 5, maxKeys: 2 });
    instance.hit("a");
    instance.hit("b");
    expect(instance.hit("c")).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(instance.size).toBe(2);
    expect(instance.hit("a")).toEqual({ allowed: true });
  });
});

describe("clientKey", () => {
  it("uses an IPv4 address as it is", () => {
    expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
  });

  it("unwraps an IPv4-mapped IPv6 address, so both forms share one counter", () => {
    expect(clientKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });

  it("groups IPv6 by /64, since one client usually owns the whole /64", () => {
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:db8:1:2:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:DB8:0001:0002::9")).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientKey("::1")).toBe("0:0:0:0::/64");
    expect(clientKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });

  it("falls back to the raw text for anything that is not an IP", () => {
    expect(clientKey("unknown")).toBe("unknown");
  });
});
