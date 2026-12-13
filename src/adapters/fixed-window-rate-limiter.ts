import { isIP } from "node:net";
import type { RateDecision, RateLimiter } from "../ports.js";

interface Window {
  count: number;
  resetAt: number;
}

export interface FixedWindowOptions {
  max: number;
  windowMs: number;
  /** Most clients tracked at once. Keeps memory bounded; when full, the oldest window is evicted. */
  maxKeys: number;
  now?: () => number;
}

/**
 * In-memory fixed window per key. Kept in this process only: never written to disk or logs.
 * One instance per process; behind several replicas, a shared store (Redis) would replace it.
 */
export class FixedWindowRateLimiter implements RateLimiter {
  readonly #windows = new Map<string, Window>();
  readonly #options: Required<FixedWindowOptions>;

  constructor(options: FixedWindowOptions) {
    this.#options = { now: Date.now, ...options };
  }

  get size(): number {
    return this.#windows.size;
  }

  hit(key: string): RateDecision {
    const { max, windowMs, maxKeys, now } = this.#options;
    const time = now();
    let window = this.#windows.get(key);

    if (window === undefined || time >= window.resetAt) {
      if (window === undefined && this.#windows.size >= maxKeys) {
        this.#dropExpired(time);
        // Still full of live clients: evict the window that ends first. Refusing instead would
        // let anyone with enough addresses lock every other client out (SEV-1).
        if (this.#windows.size >= maxKeys) this.#evictOldest();
      }
      // Delete, then set: the Map's order stays the order in which windows end.
      this.#windows.delete(key);
      window = { count: 0, resetAt: time + windowMs };
      this.#windows.set(key, window);
    }

    if (window.count >= max) {
      return { allowed: false, retryAfterSeconds: Math.ceil((window.resetAt - time) / 1000) };
    }
    window.count++;
    return { allowed: true };
  }

  #evictOldest(): void {
    for (const key of this.#windows.keys()) {
      this.#windows.delete(key);
      return;
    }
  }

  /**
   * Windows sit in the order they end, so the expired ones are at the front: stop at the
   * first live one instead of walking every tracked client on each new request.
   */
  #dropExpired(time: number): void {
    for (const [key, window] of this.#windows) {
      if (time < window.resetAt) return;
      this.#windows.delete(key);
    }
  }
}

/** The 8 groups of an IPv6 address, as numbers. */
function ipv6Groups(address: string): number[] {
  const [head = "", tail = ""] = address.split("::");
  const parse = (part: string): number[] => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const left = parse(head);
  const right = parse(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * Rate-limit key for a client address. IPv4-mapped IPv6 becomes plain IPv4, and IPv6 is
 * grouped by /56: a home usually gets a /56 and a VPS a /48, so per-address (or per-/64)
 * keys would let one customer rotate through millions of keys. A whole /48 maps to at
 * most 256 keys.
 */
export function clientKey(ip: string): string {
  const address = ip.replace(/%.*$/, ""); // drop an IPv6 zone id (fe80::1%eth0)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (isIP(address) !== 6) return address;
  const [a = 0, b = 0, c = 0, d = 0] = ipv6Groups(address.toLowerCase());
  const prefix = [a, b, c, d & 0xff00].map((group) => group.toString(16));
  return `${prefix.join(":")}::/56`;
}
