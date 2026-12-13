import { isIP } from "node:net";
import type { RateDecision, RateLimiter } from "../ports.js";

interface Window {
  count: number;
  resetAt: number;
}

export interface FixedWindowOptions {
  max: number;
  windowMs: number;
  /** Most clients tracked at once. Keeps memory bounded under a flood of distinct addresses. */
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
        // Still full of live clients: refuse rather than grow without limit.
        if (this.#windows.size >= maxKeys)
          return { allowed: false, retryAfterSeconds: Math.ceil(windowMs / 1000) };
      }
      window = { count: 0, resetAt: time + windowMs };
      this.#windows.set(key, window);
    }

    if (window.count >= max) {
      return { allowed: false, retryAfterSeconds: Math.ceil((window.resetAt - time) / 1000) };
    }
    window.count++;
    return { allowed: true };
  }

  #dropExpired(time: number): void {
    for (const [key, window] of this.#windows) {
      if (time >= window.resetAt) this.#windows.delete(key);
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
 * grouped by /64: one home or server usually gets a whole /64, so per-address limits
 * would let it rotate through 2^64 addresses.
 */
export function clientKey(ip: string): string {
  const address = ip.replace(/%.*$/, ""); // drop an IPv6 zone id (fe80::1%eth0)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (isIP(address) !== 6) return address;
  const prefix = ipv6Groups(address.toLowerCase())
    .slice(0, 4)
    .map((group) => group.toString(16));
  return `${prefix.join(":")}::/64`;
}
