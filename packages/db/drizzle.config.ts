import { defineConfig } from "drizzle-kit";

// Generates reviewed SQL migrations from src/schema.ts. Apply them with `npm run db:migrate`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
