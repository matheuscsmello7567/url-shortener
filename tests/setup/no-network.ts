// Every test runs offline. Opening an outbound socket or calling the global fetch fails
// loudly, so no test can depend on the network. Fastify's inject() needs no socket.
import net from "node:net";
import tls from "node:tls";
import { beforeEach } from "vitest";

export class NetworkBlockedError extends Error {}

const block = (): never => {
  throw new NetworkBlockedError("network access is blocked in tests");
};

beforeEach(() => {
  net.Socket.prototype.connect = block;
  (tls as { connect: unknown }).connect = block;
  globalThis.fetch = () => Promise.reject(new NetworkBlockedError("fetch is blocked in tests"));
});
