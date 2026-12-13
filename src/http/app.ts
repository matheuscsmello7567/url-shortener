import Fastify, {
  type FastifyError,
  type FastifyHttpOptions,
  type FastifyInstance,
  type FastifyReply,
} from "fastify";
import type { Server } from "node:http";
import type { Writable } from "node:stream";
import { clientKey } from "../adapters/fixed-window-rate-limiter.js";
import { CodeSpaceExhaustedError, InvalidUrlError } from "../domain/errors.js";
import type { LinkService } from "../link-service.js";
import type { Link, RateLimiter } from "../ports.js";

export interface AppOptions {
  service: LinkService;
  limiter: RateLimiter;
  baseUrl: string;
  trustProxy: false | string[];
  logger: { level: string; stream?: Writable };
}

/** Enough for any accepted URL (2 KiB) plus JSON; bigger bodies are refused before parsing. */
const BODY_LIMIT = 8 * 1024;

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  // The API serves only JSON and redirects: nothing may load, run or be framed.
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  // Applies to the redirect too: the target never learns which short link sent the visitor.
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
} as const;

const createBodySchema = {
  type: "object",
  required: ["url"],
  additionalProperties: false,
  properties: { url: { type: "string" } },
} as const;

/** Framework errors a client can cause, each with a fixed message: parser text is never echoed. */
const CLIENT_ERRORS = new Map<number, { status: number; body: Record<string, string> }>([
  [400, { status: 400, body: { error: "invalid_request", message: "the request body is not valid" } }],
  [413, { status: 413, body: { error: "payload_too_large", message: "the request body is too large" } }],
  [415, { status: 415, body: { error: "unsupported_media_type", message: "send application/json" } }],
]);

interface CreateBody {
  url: string;
}
interface CodeParams {
  code: string;
}

function sendError(reply: FastifyReply, status: number, body: Record<string, string>): FastifyReply {
  return reply.code(status).send(body);
}

export function buildApp(options: AppOptions): FastifyInstance {
  const { service, limiter, baseUrl } = options;

  const fastifyOptions: FastifyHttpOptions<Server> = {
    bodyLimit: BODY_LIMIT,
    trustProxy: options.trustProxy,
    // Reject, never repair: no type coercion (42 -> "42"), no silent removal of extra keys.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    logger: {
      level: options.logger.level,
      ...(options.logger.stream ? { stream: options.logger.stream } : {}),
      // No personal data in logs: no client IP, no headers, no query string, no body.
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url.replace(/\?.*$/s, ""),
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    },
  };
  const app: FastifyInstance = Fastify(fastifyOptions);

  const view = (link: Link): Record<string, string> => ({
    code: link.code,
    shortUrl: `${baseUrl}/${link.code}`,
    url: link.url,
    createdAt: link.createdAt.toISOString(),
  });

  app.addHook("onSend", (_request, reply, payload, done) => {
    reply.headers(SECURITY_HEADERS);
    done(null, payload);
  });

  app.get("/healthz", (_request, reply) => reply.send({ status: "ok" }));

  app.post<{ Body: CreateBody }>(
    "/api/links",
    {
      schema: { body: createBodySchema },
      // The limit runs before validation, so failed attempts count too (slows down probing).
      onRequest: (request, reply, done) => {
        const decision = limiter.hit(clientKey(request.ip));
        if (decision.allowed) {
          done();
          return;
        }
        reply.header("retry-after", String(decision.retryAfterSeconds));
        sendError(reply, 429, { error: "rate_limited", message: "too many links created, slow down" });
      },
    },
    async (request, reply) => {
      const link = await service.shorten(request.body.url);
      return reply.code(201).header("location", `${baseUrl}/api/links/${link.code}`).send(view(link));
    },
  );

  app.get<{ Params: CodeParams }>("/api/links/:code", async (request, reply) => {
    const link = await service.resolve(request.params.code);
    if (link === undefined) return sendError(reply, 404, { error: "not_found", message: "not found" });
    return view(link);
  });

  app.get<{ Params: CodeParams }>("/:code", async (request, reply) => {
    const link = await service.resolve(request.params.code);
    if (link === undefined) return sendError(reply, 404, { error: "not_found", message: "not found" });
    // 302, not 301: browsers cache a 301 forever, so a link taken down for abuse would keep working.
    return reply.code(302).header("location", link.url).header("cache-control", "no-store").send();
  });

  app.setNotFoundHandler(async (_request, reply) =>
    sendError(reply, 404, { error: "not_found", message: "not found" }),
  );

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error instanceof InvalidUrlError) {
      return sendError(reply, 400, {
        error: "invalid_url",
        reason: error.reason,
        message: "this URL cannot be shortened",
      });
    }
    if (error instanceof CodeSpaceExhaustedError) {
      request.log.error({ err: error }, "no free short code");
      return sendError(reply, 503, { error: "unavailable", message: "try again later" });
    }
    if (error.validation) {
      return sendError(reply, 400, { error: "invalid_request", message: 'the body must be {"url": string}' });
    }
    const known = error.statusCode === undefined ? undefined : CLIENT_ERRORS.get(error.statusCode);
    if (known !== undefined) return sendError(reply, known.status, known.body);
    // Details go to the log for the operator, never to the client.
    request.log.error({ err: error }, "unhandled error");
    return sendError(reply, 500, { error: "internal_error", message: "something went wrong" });
  });

  return app;
}
