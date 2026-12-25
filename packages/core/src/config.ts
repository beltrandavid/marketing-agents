import { z } from "zod";

/** Runtime configuration shared by the web app and the worker. Secrets stay server-side. */
export const runtimeConfigSchema = z.object({
  DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), "DATABASE_URL must be a postgres:// URL"),
  /** Direct (unpooled) connection for durable workflows; defaults to DATABASE_URL. Neon's pooler cannot serve DBOS. */
  DBOS_SYSTEM_DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), "DBOS_SYSTEM_DATABASE_URL must be a postgres:// URL")
    .optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
});

export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;

/**
 * The key for the hashes that remember an erased person's name (REQ-026). It lives outside the database, so a
 * copy of the database alone does not give the names back. It must never change: the names are gone, so the
 * hashes cannot be computed again under a new key.
 */
const erasureMarkerKey = z.string().min(32, "ERASURE_MARKER_KEY must be at least 32 characters");

/** Configuration for the worker, which writes people and so compares them with the erased. */
export const workerConfigSchema = runtimeConfigSchema.extend({ ERASURE_MARKER_KEY: erasureMarkerKey });

export type WorkerConfig = z.infer<typeof workerConfigSchema>;

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration: ${issues.join("; ")}`);
    this.name = "ConfigError";
  }
}

/** Parse configuration from an environment, treating empty strings as unset. Never echoes values. */
export function loadRuntimeConfig(env: Record<string, string | undefined>): RuntimeConfig {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = runtimeConfigSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  }
  return parsed.data;
}

/** Parse worker configuration, treating empty strings as unset. Never echoes values. */
export function loadWorkerConfig(env: Record<string, string | undefined>): WorkerConfig {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = workerConfigSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  }
  return parsed.data;
}

/** Whether a string is a well-formed email address (the same check the sign-in endpoint applies). */
export function isEmailAddress(value: string): boolean {
  return z.string().email().safeParse(value).success;
}

/** Server-only configuration for the operator console. */
export const consoleConfigSchema = runtimeConfigSchema.pick({ DATABASE_URL: true }).extend({
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  /** The console's public origin, such as https://console.example.com. Required in production; defaults to localhost otherwise. */
  BETTER_AUTH_URL: z.string().url().optional(),
  /** The same value as the worker's: the console erases people and resolves the questions about them. */
  ERASURE_MARKER_KEY: erasureMarkerKey,
});

export type ConsoleConfig = z.infer<typeof consoleConfigSchema>;

/** Parse console configuration, treating empty strings as unset. Never echoes values. */
export function loadConsoleConfig(env: Record<string, string | undefined>): ConsoleConfig {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = consoleConfigSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  }
  // The localhost default is for development only; in production sign-in needs the real origin.
  if (env.NODE_ENV === "production" && !parsed.data.BETTER_AUTH_URL) {
    throw new ConfigError(["BETTER_AUTH_URL: Set the console's public origin in production"]);
  }
  return parsed.data;
}
