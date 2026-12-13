import { CodeSpaceExhaustedError, InvalidUrlError } from "./domain/errors.js";
import { isValidCode } from "./domain/short-code.js";
import { type UrlPolicy, checkTargetUrl } from "./domain/url-policy.js";
import type { Link, LinkStore } from "./ports.js";

/** Attempts before giving up. At 62^8 codes, even one collision is a rare event. */
const MAX_ATTEMPTS = 5;

export interface LinkServiceDeps {
  store: LinkStore;
  policy: UrlPolicy;
  newCode: () => string;
  now: () => Date;
}

/** The use case: create a short link, and find where one points. No HTTP in here. */
export class LinkService {
  constructor(private readonly deps: LinkServiceDeps) {}

  async shorten(input: unknown): Promise<Link> {
    const check = checkTargetUrl(input, this.deps.policy);
    if (!check.ok) throw new InvalidUrlError(check.reason);

    // Codes are random, so the store's unique key is the source of truth for collisions:
    // insert-or-skip is atomic, unlike "look up, then insert".
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const link: Link = { code: this.deps.newCode(), url: check.url, createdAt: this.deps.now() };
      if (await this.deps.store.insert(link)) return link;
    }
    throw new CodeSpaceExhaustedError();
  }

  async resolve(code: string): Promise<Link | undefined> {
    if (!isValidCode(code)) return undefined;
    const link = await this.deps.store.findByCode(code);
    if (link === undefined) return undefined;
    // Defense in depth: what is redirected to must pass today's rules, whatever is in the store.
    return checkTargetUrl(link.url, this.deps.policy).ok ? link : undefined;
  }
}
