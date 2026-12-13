import type { Link, LinkStore } from "../ports.js";

/** For tests and throwaway runs (DATABASE_PATH=:memory: uses SQLite instead). */
export class MemoryLinkStore implements LinkStore {
  readonly #links = new Map<string, Link>();

  insert(link: Link): Promise<boolean> {
    if (this.#links.has(link.code)) return Promise.resolve(false);
    this.#links.set(link.code, { ...link });
    return Promise.resolve(true);
  }

  findByCode(code: string): Promise<Link | undefined> {
    const link = this.#links.get(code);
    return Promise.resolve(link && { ...link });
  }

  close(): void {
    this.#links.clear();
  }
}
