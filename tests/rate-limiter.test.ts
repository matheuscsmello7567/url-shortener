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

  it("when full of live keys, evicts the window that ends first: a flood of addresses cannot lock everyone out (SEV-1)", () => {
    const { instance, advance } = limiter({ max: 1, maxKeys: 2 });
    instance.hit("a");
    advance(1000);
    instance.hit("b");
    instance.hit("b");
    advance(1000);
    expect(instance.hit("c")).toEqual({ allowed: true });
    expect(instance.size).toBe(2);
    // "a" was evicted (oldest window); "b" kept its count.
    expect(instance.hit("b").allowed).toBe(false);
    expect(instance.hit("a")).toEqual({ allowed: true });
  });

  it("orders windows by when they end, also after a window restarts", () => {
    const { instance, advance } = limiter({ max: 1, maxKeys: 2, windowMs: 10_000 });
    instance.hit("a");
    advance(1000);
    instance.hit("b");
    advance(9500); // a's window ended, b's has not
    instance.hit("a"); // a restarts: now it ends last
    expect(instance.hit("c")).toEqual({ allowed: true }); // evicts b, not a
    expect(instance.hit("a").allowed).toBe(false);
    expect(instance.hit("b")).toEqual({ allowed: true });
  });

  it("drops only the expired windows at the front and keeps the live ones", () => {
    const { instance, advance } = limiter({ max: 1, maxKeys: 3, windowMs: 10_000 });
    instance.hit("a");
    advance(5000);
    instance.hit("b");
    instance.hit("c");
    advance(6000); // only a's window ended
    expect(instance.hit("d")).toEqual({ allowed: true });
    expect(instance.size).toBe(3);
    expect(instance.hit("b").allowed).toBe(false); // b and c kept their counts
    expect(instance.hit("c").allowed).toBe(false);
  });

  it("admits a new client without walking every live window", () => {
    const { instance } = limiter({ max: 5, maxKeys: 1000 });
    for (let i = 0; i < 1000; i++) instance.hit(`c${String(i)}`);

    // Counts the entries handed out by every Map iteration during one hit.
    let visited = 0;
    const entries = Map.prototype[Symbol.iterator];
    Map.prototype[Symbol.iterator] = function <K, V>(this: Map<K, V>): MapIterator<[K, V]> {
      const inner = entries.call(this) as MapIterator<[K, V]>;
      const counting = Object.create(inner) as MapIterator<[K, V]>;
      counting.next = () => {
        const step = inner.next();
        if (step.done !== true) visited++;
        return step;
      };
      return counting;
    };
    try {
      expect(instance.hit("newcomer")).toEqual({ allowed: true });
    } finally {
      Map.prototype[Symbol.iterator] = entries;
    }
    expect(visited).toBeLessThanOrEqual(2);
    expect(instance.size).toBe(1000);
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

  it("groups IPv6 by /56, since one customer usually gets a /56 or a /48", () => {
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:0::/56");
    expect(clientKey("2001:db8:1:ff:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:0::/56");
    expect(clientKey("2001:db8:1:2ff::1")).toBe("2001:db8:1:200::/56");
    expect(clientKey("2001:DB8:0001:0002::9")).toBe("2001:db8:1:0::/56");
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/56");
    expect(clientKey("::1")).toBe("0:0:0:0::/56");
    expect(clientKey("fe80::1%eth0")).toBe("fe80:0:0:0::/56");
  });

  it("gives a whole /48 at most 256 keys, so one VPS cannot fill the limiter (SEV-1)", () => {
    const keys = new Set<string>();
    // Every one of the 65 536 /64 networks inside 2001:db8:1::/48.
    for (let i = 0; i < 65_536; i++) keys.add(clientKey(`2001:db8:1:${i.toString(16)}::1`));
    expect(keys.size).toBe(256);
  });

  it("falls back to the raw text for anything that is not an IP", () => {
    expect(clientKey("unknown")).toBe("unknown");
  });
});
