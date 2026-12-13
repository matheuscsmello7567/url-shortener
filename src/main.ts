import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { FastifyInstance } from "fastify";
import { FixedWindowRateLimiter } from "./adapters/fixed-window-rate-limiter.js";
import { SqliteLinkStore } from "./adapters/sqlite-link-store.js";
import type { Config } from "./config.js";
import { generateCode } from "./domain/short-code.js";
import { buildApp } from "./http/app.js";
import { LinkService } from "./link-service.js";

/** Clients tracked by the rate limiter at once (about 1 MB of memory). */
const RATE_LIMIT_MAX_KEYS = 10_000;

/** Composition root: the only place that knows the concrete classes. */
export function createServer(config: Config): FastifyInstance {
  if (config.databasePath !== ":memory:") mkdirSync(dirname(config.databasePath), { recursive: true });
  const store = new SqliteLinkStore(config.databasePath);

  const service = new LinkService({
    store,
    policy: { ownHost: new URL(config.baseUrl).hostname },
    newCode: (): string => generateCode(),
    now: (): Date => new Date(),
  });

  const app = buildApp({
    service,
    limiter: new FixedWindowRateLimiter({
      max: config.rateLimit.max,
      windowMs: config.rateLimit.windowSeconds * 1000,
      maxKeys: RATE_LIMIT_MAX_KEYS,
    }),
    globalLimiter: new FixedWindowRateLimiter({
      max: config.rateLimit.globalMax,
      windowMs: config.rateLimit.windowSeconds * 1000,
      maxKeys: 1,
    }),
    baseUrl: config.baseUrl,
    trustProxy: config.trustProxy,
    logger: { level: config.logLevel },
  });
  app.addHook("onClose", (_instance, done) => {
    store.close();
    done();
  });
  return app;
}
