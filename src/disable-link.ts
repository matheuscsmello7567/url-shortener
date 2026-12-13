// Process entry for the operator takedown command: npm run disable-link -- <code>
import { disableLink } from "./admin.js";

const result = await disableLink(process.argv.slice(2), process.env);
(result.exitCode === 0 ? process.stdout : process.stderr).write(`${result.message}\n`);
process.exitCode = result.exitCode;
