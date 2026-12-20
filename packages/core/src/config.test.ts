import { describe, expect, it } from "vitest";
import { ConfigError, loadRuntimeConfig } from "./config";

describe("runtime configuration", () => {
  it("msf WI-02-T01: accepts a Postgres URL and treats an empty API key as unset", () => {
    const config = loadRuntimeConfig({ DATABASE_URL: "postgres://u:p@localhost:5432/db", ANTHROPIC_API_KEY: "" });
    expect(config).toEqual({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
  });

  it("msf WI-02-T02: rejects a missing or non-Postgres database URL without echoing secrets", () => {
    expect(() => loadRuntimeConfig({})).toThrow(ConfigError);
    try {
      loadRuntimeConfig({ DATABASE_URL: "mysql://secret-user:secret-pass@db/x" });
      expect.unreachable();
    } catch (problem) {
      expect(problem).toBeInstanceOf(ConfigError);
      expect(String(problem)).toContain("DATABASE_URL");
      expect(String(problem)).not.toContain("secret-pass");
    }
  });
});
