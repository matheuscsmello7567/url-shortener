import type { Link, LinkStore } from "../ports.js";

/** For tests and throwaway runs (DATABASE_PATH=:memory: uses SQLite instead). */
export class MemoryLinkStore implements LinkStore {
  readonly #links = new Map<string, Link>();
  readonly #disabled = new Set<string>();

  insert(link: Link): Promise<boolean> {
    if (this.#links.has(link.code)) return Promise.resolve(false);
    this.#links.set(link.code, { ...link });
    return Promise.resolve(true);
  }

  findByCode(code: string): Promise<Link | undefined> {
    const link = this.#disabled.has(code) ? undefined : this.#links.get(code);
    return Promise.resolve(link && { ...link });
  }

  disable(code: string): Promise<boolean> {
    if (!this.#links.has(code) || this.#disabled.has(code)) return Promise.resolve(false);
    this.#disabled.add(code);
    return Promise.resolve(true);
  }

  close(): void {
    this.#links.clear();
    this.#disabled.clear();
  }
}
