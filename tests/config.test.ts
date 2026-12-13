import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("has safe defaults: loopback only, no proxy trusted, 10 links per minute", () => {
    expect(loadConfig({})).toEqual({
      host: "127.0.0.1",
      port: 3000,
      baseUrl: "http://localhost:3000",
      databasePath: "data/links.db",
      rateLimit: { max: 10, globalMax: 600, windowSeconds: 60 },
      trustProxy: false,
      logLevel: "info",
    });
  });

  it("reads every variable", () => {
    expect(
      loadConfig({
        HOST: "0.0.0.0",
        PORT: "8080",
        BASE_URL: "https://sho.rt",
        DATABASE_PATH: ":memory:",
        RATE_LIMIT_MAX: "3",
        RATE_LIMIT_GLOBAL_MAX: "50",
        RATE_LIMIT_WINDOW_SECONDS: "10",
        TRUST_PROXY: "10.0.0.0/8, 192.168.1.10,loopback",
        LOG_LEVEL: "warn",
      }),
    ).toEqual({
      host: "0.0.0.0",
      port: 8080,
      baseUrl: "https://sho.rt",
      databasePath: ":memory:",
      rateLimit: { max: 3, globalMax: 50, windowSeconds: 10 },
      trustProxy: ["10.0.0.0/8", "192.168.1.10", "loopback"],
      logLevel: "warn",
    });
  });

  it("follows PORT in the default BASE_URL and drops a trailing slash from BASE_URL", () => {
    expect(loadConfig({ PORT: "4000" }).baseUrl).toBe("http://localhost:4000");
    expect(loadConfig({ BASE_URL: "https://sho.rt/" }).baseUrl).toBe("https://sho.rt");
  });

  it("treats TRUST_PROXY=false and empty as no proxy", () => {
    expect(loadConfig({ TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: "" }).trustProxy).toBe(false);
  });

  it("accepts IPv6 proxies and CIDRs", () => {
    expect(loadConfig({ TRUST_PROXY: "::1,fd00::/8" }).trustProxy).toEqual(["::1", "fd00::/8"]);
  });

  it.each(["true", "*", "1", "2"])(
    "refuses TRUST_PROXY=%s: trusting any hop lets a client fake its IP and skip the rate limit",
    (value) => {
      expect(() => loadConfig({ TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
    },
  );

  it.each([
    ["PORT", "0"],
    ["PORT", "65536"],
    ["PORT", "80a"],
    ["PORT", "3.5"],
    ["RATE_LIMIT_MAX", "0"],
    ["RATE_LIMIT_MAX", "-1"],
    ["RATE_LIMIT_WINDOW_SECONDS", "0"],
    ["RATE_LIMIT_GLOBAL_MAX", "0"],
    ["TRUST_PROXY", "10.0.0.0/33"],
    ["TRUST_PROXY", "::/129"],
    ["TRUST_PROXY", "10.0.0.0/8/1"],
    ["TRUST_PROXY", "10.0.0.0/x"],
    ["TRUST_PROXY", "proxy.internal"],
    ["TRUST_PROXY", "10.0.0.1,"],
    ["LOG_LEVEL", "verbose"],
    ["BASE_URL", "sho.rt"],
    ["BASE_URL", "ftp://sho.rt"],
    ["BASE_URL", "https://sho.rt/prefix"],
    ["BASE_URL", "https://sho.rt/?x=1"],
    ["BASE_URL", "https://sho.rt/#x"],
    ["BASE_URL", "https://user@sho.rt"],
    ["DATABASE_PATH", ""],
  ])("rejects %s=%j and names the variable", (name, value) => {
    expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
  });

  it("lists every problem at once, by name, without echoing values", () => {
    try {
      loadConfig({ PORT: "x", LOG_LEVEL: "secret-looking-value" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as Error).message;
      expect(message).toMatch(/PORT/);
      expect(message).toMatch(/LOG_LEVEL/);
      expect(message).not.toMatch(/secret-looking-value/);
    }
  });
});
