import { schema } from "@marketing-agents/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "./db";
import { webConfig } from "./env";

/**
 * Operator sign-in through Better Auth, with users and sessions in our own Postgres.
 * Public sign-up is off: an admin creates each operator (scripts/create-operator.ts).
 */
function createAuth() {
  const config = webConfig();
  return betterAuth({
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL ?? "http://localhost:3000",
    database: drizzleAdapter(db(), {
      provider: "pg",
      schema: {
        user: schema.authUsers,
        session: schema.authSessions,
        account: schema.authAccounts,
        verification: schema.authVerifications,
        rateLimit: schema.authRateLimits,
      },
    }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "operator", input: false },
      },
    },
    session: { expiresIn: 12 * 60 * 60, updateAge: 60 * 60 },
    // In the database, so every console instance (Vercel runs many) shares one count per address.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 20,
      customRules: { "/sign-in/email": { window: 60, max: 5 } },
    },
    telemetry: { enabled: false },
    plugins: [nextCookies()],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as { consoleAuth?: Auth };

/** Built on first use, so `next build` does not need secrets. */
export function auth(): Auth {
  globalForAuth.consoleAuth ??= createAuth();
  return globalForAuth.consoleAuth;
}
