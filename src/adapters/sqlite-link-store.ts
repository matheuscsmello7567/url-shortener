import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Link, LinkStore } from "../ports.js";

interface LinkRow {
  code: string;
  url: string;
  created_at: number;
}

/**
 * SQLite through node:sqlite (built into Node 24: no native add-on to compile).
 * Only prepared statements with bound parameters: no SQL is ever built from input.
 * The table has no column for IP, user agent or owner, so none can be stored.
 * A disabled link keeps its row (and its code) with disabled_at set, and is never served.
 */
export class SqliteLinkStore implements LinkStore {
  readonly #db: DatabaseSync;
  readonly #insert: StatementSync;
  readonly #find: StatementSync;
  readonly #disable: StatementSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    if (path !== ":memory:") this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec(
      "CREATE TABLE IF NOT EXISTS links (" +
        "code TEXT PRIMARY KEY, url TEXT NOT NULL, created_at INTEGER NOT NULL, disabled_at INTEGER) STRICT",
    );
    this.#insert = this.#db.prepare(
      "INSERT INTO links (code, url, created_at) VALUES (?, ?, ?) ON CONFLICT (code) DO NOTHING",
    );
    this.#find = this.#db.prepare(
      "SELECT code, url, created_at FROM links WHERE code = ? AND disabled_at IS NULL",
    );
    this.#disable = this.#db.prepare(
      "UPDATE links SET disabled_at = ? WHERE code = ? AND disabled_at IS NULL",
    );
  }

  insert(link: Link): Promise<boolean> {
    const result = this.#insert.run(link.code, link.url, link.createdAt.getTime());
    return Promise.resolve(result.changes === 1);
  }

  findByCode(code: string): Promise<Link | undefined> {
    const row = this.#find.get(code) as LinkRow | undefined;
    return Promise.resolve(row && { code: row.code, url: row.url, createdAt: new Date(row.created_at) });
  }

  disable(code: string): Promise<boolean> {
    return Promise.resolve(this.#disable.run(Date.now(), code).changes === 1);
  }

  /** Column names of the links table, for the test that guards against storing personal data. */
  columnNames(): string[] {
    const rows = this.#db.prepare("SELECT name FROM pragma_table_info('links')").all() as { name: string }[];
    return rows.map((row) => row.name);
  }

  close(): void {
    this.#db.close();
  }
}
