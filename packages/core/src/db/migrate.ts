import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate as runSqliteMigrate } from "drizzle-orm/better-sqlite3/migrator";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate as runPgMigrate } from "drizzle-orm/postgres-js/migrator";

export async function migratePg(
  db: PostgresJsDatabase<Record<string, never>>,
  migrationsFolder: string,
): Promise<void> {
  await runPgMigrate(db, { migrationsFolder });
}

export function migrateSqlite(
  db: BetterSQLite3Database<Record<string, never>>,
  migrationsFolder: string,
): void {
  runSqliteMigrate(db, { migrationsFolder });
}
