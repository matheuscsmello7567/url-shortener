import net from "node:net";
import { describe, expect, it } from "vitest";

// Proves the guard in tests/setup/no-network.ts is active, not just present.
describe("network guard", () => {
  it("blocks the global fetch", async () => {
    await expect(fetch("https://example.com/")).rejects.toThrow(/blocked/);
  });

  it("blocks raw sockets", () => {
    expect(() => net.connect({ host: "example.com", port: 443 })).toThrow(/blocked/);
  });
});
