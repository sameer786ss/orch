import { doublePrecision, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import type { Pool } from "pg";

export const pgVerifiedUsers = pgTable("verified_users", {
  phoneHash: text("phone_hash").primaryKey(),
  firebaseUid: text("firebase_uid").notNull().unique(),
  createdAt: text("created_at").notNull(),
});

export const pgAuthHandoffs = pgTable("auth_handoffs", {
  code: text("code").primaryKey(),
  codeChallenge: text("code_challenge").notNull(),
  firebaseUid: text("firebase_uid").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
});

export const pgBudgetUsage = pgTable(
  "budget_usage",
  {
    userId: text("user_id").notNull(),
    monthStart: text("month_start").notNull(),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.monthStart] })],
);

export async function ensureCloudAuthTables(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS verified_users (
      phone_hash TEXT PRIMARY KEY,
      firebase_uid TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_handoffs (
      code TEXT PRIMARY KEY,
      code_challenge TEXT NOT NULL,
      firebase_uid TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS budget_usage (
      user_id TEXT NOT NULL,
      month_start TEXT NOT NULL,
      spent_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, month_start)
    );
  `);
}
