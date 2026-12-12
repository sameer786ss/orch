import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/pg.ts",
  out: "./drizzle/pg",
  dialect: "postgresql",
});
