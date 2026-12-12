import type { DatabaseSync } from "node:sqlite";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate as runPgMigrate } from "drizzle-orm/postgres-js/migrator";
import { migrate as runSqliteProxyMigrate } from "drizzle-orm/sqlite-proxy/migrator";
import type { NodeSqliteDrizzleDb } from "./node-sqlite.ts";

export async function migratePg(
  db: PostgresJsDatabase<Record<string, never>>,
  migrationsFolder: string,
): Promise<void> {
  await runPgMigrate(db, { migrationsFolder });
}

export async function migrateSqlite(
  db: NodeSqliteDrizzleDb,
  client: DatabaseSync,
  migrationsFolder: string,
): Promise<void> {
  await runSqliteProxyMigrate(
    db,
    async (queries) => {
      if (queries.length === 0) return;
      client.exec("BEGIN");
      try {
        for (const query of queries) {
          client.exec(query);
        }
        client.exec("COMMIT");
      } catch (err) {
        client.exec("ROLLBACK");
        throw err;
      }
    },
    { migrationsFolder },
  );
}
