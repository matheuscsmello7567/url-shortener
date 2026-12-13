// The use case depends only on these interfaces; adapters/ holds the implementations.

export interface Link {
  code: string;
  url: string;
  createdAt: Date;
}

/** Where links live. Swap SQLite for Postgres or Redis by writing one more class. */
export interface LinkStore {
  /** Saves the link unless its code exists. Returns false on a collision; never overwrites. */
  insert(link: Link): Promise<boolean>;
  findByCode(code: string): Promise<Link | undefined>;
  close(): void;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Counts one request for `key` and says whether it may go on. */
  hit(key: string): RateDecision;
}
