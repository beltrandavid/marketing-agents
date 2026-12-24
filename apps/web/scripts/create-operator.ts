import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadRootEnvFiles } from "@marketing-agents/core/env-files";

/**
 * Create an operator account. Public sign-up is off, so this is how operators are added.
 *
 *   OPERATOR_PASSWORD='at least 12 characters' npm run operator:create -- --email you@example.com --name "Your Name" [--admin]
 *
 * The password comes from the environment so it stays out of shell arguments and process lists.
 * Reads the console configuration (DATABASE_URL, BETTER_AUTH_SECRET, ERASURE_MARKER_KEY) from apps/web/.env.local,
 * then the repository root's files.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
loadRootEnvFiles(path.resolve(here, ".."));
loadRootEnvFiles(path.resolve(here, "../../.."));

const { values } = parseArgs({
  options: { email: { type: "string" }, name: { type: "string" }, admin: { type: "boolean", default: false } },
});
const password = process.env.OPERATOR_PASSWORD ?? "";
if (!values.email || !values.name || password.length < 12) {
  console.error('Usage: OPERATOR_PASSWORD=... npm run operator:create -- --email you@example.com --name "Your Name" [--admin]');
  console.error("The password must be at least 12 characters.");
  process.exit(2);
}

const { auth } = await import("../lib/auth");
const { consoleDatabase } = await import("../lib/db");
const { createOperatorAccount } = await import("../lib/operators");
try {
  const user = await createOperatorAccount(auth(), {
    email: values.email,
    name: values.name,
    password,
    role: values.admin ? "admin" : "operator",
  });
  console.info(`created ${values.admin ? "admin" : "operator"} ${user.email}`);
} finally {
  await consoleDatabase().close();
}
