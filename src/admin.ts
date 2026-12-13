import { SqliteLinkStore } from "./adapters/sqlite-link-store.js";
import { type ConfigError, loadConfig } from "./config.js";
import { isValidCode } from "./domain/short-code.js";

export interface CommandResult {
  exitCode: number;
  message: string;
}

const USAGE = "usage: npm run disable-link -- <code>";

/**
 * Operator takedown for an abusive link (phishing, malware). Uses the same DATABASE_PATH
 * as the server; the link answers 404 from the next request on.
 */
export async function disableLink(
  args: readonly string[],
  env: Record<string, string | undefined>,
): Promise<CommandResult> {
  const [code] = args;
  if (args.length !== 1 || code === undefined || !isValidCode(code)) return { exitCode: 2, message: USAGE };

  let databasePath: string;
  try {
    databasePath = loadConfig(env).databasePath;
  } catch (error) {
    // loadConfig throws only ConfigError, whose message names variables, never values.
    return { exitCode: 2, message: (error as ConfigError).message };
  }

  const store = new SqliteLinkStore(databasePath);
  try {
    return (await store.disable(code))
      ? { exitCode: 0, message: `disabled ${code}` }
      : { exitCode: 1, message: `no active link with code ${code}` };
  } finally {
    store.close();
  }
}
