import { defineConfig } from "drizzle-kit";

// Drizzle migrations live in ./migrations (copied from the original
// project, 0001–0010). D1 is SQLite, so the same SQL applies.
// Apply locally:  wrangler d1 migrations apply halal-dashboard --local
// Apply remotely: wrangler d1 migrations apply halal-dashboard --remote
export default defineConfig({
  out: "./migrations",
  schema: "./worker/src/schema.ts",
  dialect: "sqlite",
});
