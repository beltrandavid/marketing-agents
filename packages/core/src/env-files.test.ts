import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRootEnvFiles } from "./env-files";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  delete process.env.MSF_TEST_A;
  delete process.env.MSF_TEST_B;
});

describe("root environment files", () => {
  it("msf WI-02-T04: loads .env.local before .env and keeps exported values", () => {
    root = mkdtempSync(path.join(tmpdir(), "env-files-"));
    writeFileSync(path.join(root, ".env.local"), "MSF_TEST_A=local\n");
    writeFileSync(path.join(root, ".env"), "MSF_TEST_A=env\nMSF_TEST_B=env\n");
    process.env.MSF_TEST_B = "exported";
    const loaded = loadRootEnvFiles(root);
    expect(loaded.map((file) => path.basename(file))).toEqual([".env.local", ".env"]);
    expect(process.env.MSF_TEST_A).toBe("local");
    expect(process.env.MSF_TEST_B).toBe("exported");
  });

  it("msf WI-02-T05: does nothing when no file exists", () => {
    root = mkdtempSync(path.join(tmpdir(), "env-files-"));
    expect(loadRootEnvFiles(root)).toEqual([]);
  });
});
