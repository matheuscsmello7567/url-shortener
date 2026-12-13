import { BlockList, isIP } from "node:net";

/** Longest target URL accepted, after normalization. Browsers and proxies handle 2 KiB safely. */
export const MAX_URL_LENGTH = 2048;

/** Only web pages. `javascript:`, `data:`, `vbscript:`, `file:` and the rest are refused. */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export type UrlRejection =
  | "not_a_string"
  | "too_long"
  | "malformed"
  | "scheme_not_allowed"
  | "credentials_not_allowed"
  | "own_host"
  | "private_address";

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: UrlRejection };

export interface UrlPolicy {
  /** Host name of this service: links to it are refused (loops, chains that hide the target). */
  ownHost: string;
}

// Loopback, private, link-local (cloud metadata), CGNAT, multicast and reserved ranges.
// The service never fetches the target (no SSRF surface); this stops short links from
// pointing a visitor's browser at their own router or intranet.
// Two lists on purpose: one BlockList also matches IPv4 addresses against IPv4-mapped
// IPv6 rules, so a single list holding ::ffff:0:0/96 would block every IPv4 address.
const PRIVATE_IPV4 = new BlockList();
const PRIVATE_IPV6 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["192.0.2.0", 24], // documentation ranges (TEST-NET-1/2/3): never a real public site
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3], // multicast (224/4) and reserved (240/4), broadcast included
] as const) {
  PRIVATE_IPV4.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback and deprecated IPv4-compatible (::127.0.0.1)
  ["::ffff:0:0", 96], // IPv4-mapped: ::ffff:127.0.0.1 is loopback in disguise
  ["64:ff9b::", 96], // NAT64: can also wrap a private IPv4
  ["100::", 64], // discard-only
  ["2001::", 32], // Teredo: tunnels to an IPv4 address
  ["2002::", 16], // 6to4: 2002:7f00:1:: wraps 127.0.0.1
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE_IPV6.addSubnet(network, prefix, "ipv6");
}

function isPrivateHost(hostname: string): boolean {
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  const address = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  const family = isIP(address);
  if (family === 0) return false; // a name; it is not resolved (the service makes no DNS lookups)
  return family === 4 ? PRIVATE_IPV4.check(address, "ipv4") : PRIVATE_IPV6.check(address, "ipv6");
}

/** Lowercase, without the trailing dot of a fully qualified name ("localhost." is "localhost"). */
function canonicalHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/**
 * Decides whether `input` may become a short link. Returns the normalized URL (WHATWG
 * parser: lowercase host, punycode, percent-encoding), which is what gets stored and
 * later sent in the Location header.
 */
export function checkTargetUrl(input: unknown, policy: UrlPolicy): UrlCheck {
  if (typeof input !== "string") return { ok: false, reason: "not_a_string" };
  if (input.length > MAX_URL_LENGTH) return { ok: false, reason: "too_long" };

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return { ok: false, reason: "scheme_not_allowed" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "credentials_not_allowed" };

  const host = canonicalHost(url.hostname);
  if (host === canonicalHost(policy.ownHost)) return { ok: false, reason: "own_host" };
  if (isPrivateHost(host)) return { ok: false, reason: "private_address" };

  if (url.href.length > MAX_URL_LENGTH) return { ok: false, reason: "too_long" };
  return { ok: true, url: url.href };
}
