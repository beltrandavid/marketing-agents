import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Load `.env.local`, then `.env`, from the repository root into `process.env`.
 * Values already in the environment win, and the first file wins over the second.
 * Returns the files that were loaded.
 */
export function loadRootEnvFiles(repositoryRoot: string, load: (file: string) => void = process.loadEnvFile): string[] {
  const loaded: string[] = [];
  for (const name of [".env.local", ".env"]) {
    const file = path.join(repositoryRoot, name);
    if (existsSync(file)) {
      load(file);
      loaded.push(file);
    }
  }
  return loaded;
}
