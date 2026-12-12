import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/sqlite.ts",
  out: "./drizzle/sqlite",
  dialect: "sqlite",
});
