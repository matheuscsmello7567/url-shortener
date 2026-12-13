import { isIP } from "node:net";

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export interface Config {
  host: string;
  port: number;
  /** Public origin the short links are built on, e.g. https://sho.rt (no path). */
  baseUrl: string;
  databasePath: string;
  /** Per client, and for the whole service (caps how fast the database can grow). */
  rateLimit: { max: number; globalMax: number; windowSeconds: number };
  /** false, or the addresses/CIDRs of the reverse proxies allowed to set X-Forwarded-For. Never "all". */
  trustProxy: false | string[];
  logLevel: LogLevel;
}

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`invalid configuration: ${problems.join("; ")}`);
    this.name = "ConfigError";
  }
}

// proxy-addr keywords. "true", "*" or a hop count are refused: trusting every hop lets any
// client write its own X-Forwarded-For and skip the rate limit.
const PROXY_KEYWORDS: readonly string[] = ["loopback", "linklocal", "uniquelocal"];

function isProxyEntry(entry: string): boolean {
  if (PROXY_KEYWORDS.includes(entry)) return true;
  const [address = "", prefix, ...rest] = entry.split("/");
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  const bits = /^\d+$/.test(prefix) ? Number(prefix) : NaN;
  return bits >= 0 && bits <= (family === 4 ? 32 : 128);
}

const LOG_LEVELS: readonly string[] = ["fatal", "error", "warn", "info", "debug", "trace", "silent"];

type Env = Record<string, string | undefined>;

/** Reads and validates the environment once, at startup. Messages name variables, never values. */
export function loadConfig(env: Env): Config {
  const problems: string[] = [];

  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = env[name];
    if (raw === undefined) return fallback;
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!(value >= min && value <= max)) {
      problems.push(`${name} must be a whole number from ${String(min)} to ${String(max)}`);
      return fallback;
    }
    return value;
  };

  const port = integer("PORT", 3000, 1, 65535);
  const max = integer("RATE_LIMIT_MAX", 10, 1, 1_000_000);
  const globalMax = integer("RATE_LIMIT_GLOBAL_MAX", 600, 1, 1_000_000);
  const windowSeconds = integer("RATE_LIMIT_WINDOW_SECONDS", 60, 1, 86_400);

  let trustProxy: false | string[] = false;
  const rawProxy = env.TRUST_PROXY;
  if (rawProxy !== undefined && rawProxy !== "" && rawProxy !== "false") {
    const entries = rawProxy.split(",").map((entry) => entry.trim());
    if (entries.every(isProxyEntry)) trustProxy = entries;
    else
      problems.push(
        `TRUST_PROXY must list proxy IPs or CIDRs (or ${PROXY_KEYWORDS.join(", ")}), comma-separated`,
      );
  }

  const logLevel = env.LOG_LEVEL ?? "info";
  if (!LOG_LEVELS.includes(logLevel)) problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}`);

  const databasePath = env.DATABASE_PATH ?? "data/links.db";
  if (databasePath === "") problems.push("DATABASE_PATH must not be empty");

  const baseUrl = parseBaseUrl(env.BASE_URL ?? `http://localhost:${String(port)}`);
  if (baseUrl === undefined) {
    problems.push("BASE_URL must be an http(s) origin with no path, query, fragment or credentials");
  }

  if (problems.length > 0 || baseUrl === undefined) throw new ConfigError(problems);
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    baseUrl,
    databasePath,
    rateLimit: { max, globalMax, windowSeconds },
    trustProxy,
    logLevel: logLevel as LogLevel,
  };
}

function parseBaseUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const isOrigin =
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === "" &&
    !raw.includes("?") &&
    !raw.includes("#");
  return isOrigin ? url.origin : undefined;
}
