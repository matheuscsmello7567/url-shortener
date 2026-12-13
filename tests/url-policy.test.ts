import { describe, expect, it } from "vitest";
import { MAX_URL_LENGTH, checkTargetUrl } from "../src/domain/url-policy.js";

const policy = { ownHost: "sho.rt" };

function reason(input: unknown): string | undefined {
  const result = checkTargetUrl(input, policy);
  return result.ok ? undefined : result.reason;
}

describe("checkTargetUrl", () => {
  it("accepts http and https and returns the normalized form", () => {
    expect(checkTargetUrl("https://Example.COM/a b?q=1#x", policy)).toEqual({
      ok: true,
      url: "https://example.com/a%20b?q=1#x",
    });
    expect(checkTargetUrl("http://example.com", policy)).toEqual({ ok: true, url: "http://example.com/" });
  });

  it("turns an internationalized domain into punycode, so the Location header stays ASCII", () => {
    expect(checkTargetUrl("https://exämple.com/", policy)).toEqual({
      ok: true,
      url: "https://xn--exmple-cua.com/",
    });
  });

  it("rejects anything that is not a string", () => {
    for (const input of [undefined, null, 42, {}, ["https://example.com"]]) {
      expect(reason(input)).toBe("not_a_string");
    }
  });

  it("rejects text that is not an absolute URL", () => {
    for (const input of ["", "   ", "example.com", "/relative", "https://", "http://exa mple.com"]) {
      expect(reason(input)).toBe("malformed");
    }
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "  javascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com/",
    "mailto:someone@example.com",
    "blob:https://example.com/uuid",
    "ws://example.com/",
  ])("rejects the dangerous or non-web scheme in %j", (input) => {
    expect(reason(input)).toBe("scheme_not_allowed");
  });

  it("rejects URLs longer than the limit, measured after normalization", () => {
    const path = "a".repeat(MAX_URL_LENGTH);
    expect(reason(`https://example.com/${path}`)).toBe("too_long");
    // 1 char becomes 3 when percent-encoded: short input, long normalized URL.
    const spaces = " ".repeat(Math.ceil(MAX_URL_LENGTH / 3));
    expect(reason(`https://example.com/x${spaces}x`)).toBe("too_long");
    const fits = `https://example.com/${"a".repeat(MAX_URL_LENGTH - "https://example.com/".length)}`;
    expect(checkTargetUrl(fits, policy).ok).toBe(true);
  });

  it("rejects raw input longer than the limit before parsing it", () => {
    expect(reason(" ".repeat(MAX_URL_LENGTH + 1))).toBe("too_long");
  });

  it("rejects credentials in the URL (phishing like https://bank.com@evil.example, and secrets)", () => {
    expect(reason("https://bank.com@evil.example/")).toBe("credentials_not_allowed");
    expect(reason("https://user:pass@example.com/")).toBe("credentials_not_allowed");
    expect(reason("https://:pass@example.com/")).toBe("credentials_not_allowed");
  });

  it("rejects links to the shortener itself, so links cannot loop or chain", () => {
    expect(reason("https://sho.rt/abc12345")).toBe("own_host");
    expect(reason("http://SHO.RT:8080/x")).toBe("own_host");
    expect(checkTargetUrl("https://sub.sho.rt/", policy).ok).toBe(true);
  });

  it.each([
    "http://localhost/admin",
    "http://LOCALHOST:8080/",
    "http://api.localhost/",
    "http://localhost./",
    "http://127.0.0.1/",
    "http://127.1.2.3/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://0.0.0.0/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/router",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    // SEV-3: IPv4-compatible, 6to4, Teredo, discard-only and documentation ranges
    "http://[::127.0.0.1]/",
    "http://[2002:7f00:1::]/",
    "http://[2001:0:4136:e378::1]/",
    "http://[100::1]/",
    "http://192.0.2.1/",
    "http://198.51.100.7/",
    "http://203.0.113.9/",
  ])("rejects the local or private address %s", (input) => {
    expect(reason(input)).toBe("private_address");
  });

  it("accepts public IP literals", () => {
    expect(checkTargetUrl("http://8.8.8.8/", policy).ok).toBe(true);
    expect(checkTargetUrl("http://172.32.0.1/", policy).ok).toBe(true);
    expect(checkTargetUrl("http://[2001:4860:4860::8888]/", policy).ok).toBe(true);
  });
});
