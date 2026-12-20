import { loadConsoleConfig, type ConsoleConfig } from "@marketing-agents/core";

let cached: ConsoleConfig | undefined;

/** Server-only console configuration, validated on first use and never echoed. */
export function webConfig(): ConsoleConfig {
  cached ??= loadConsoleConfig(process.env);
  return cached;
}
