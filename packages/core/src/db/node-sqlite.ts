import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";

export type NodeSqliteDrizzleDb = SqliteRemoteDatabase<Record<string, never>>;

function toSqlParams(params: unknown[]): SQLInputValue[] {
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    return value as SQLInputValue;
  });
}

export function createNodeSqliteDrizzle(client: DatabaseSync): NodeSqliteDrizzleDb {
  return drizzle(async (query, params, method) => {
    const stmt = client.prepare(query);
    const bound = toSqlParams(params);
    if (method === "run") {
      stmt.run(...bound);
      return { rows: [] };
    }
    stmt.setReturnArrays(true);
    if (method === "get") {
      const row = stmt.get(...bound);
      return { rows: row as unknown as unknown[] };
    }
    const rows = stmt.all(...bound);
    return { rows: rows as unknown as unknown[][] };
  });
}
