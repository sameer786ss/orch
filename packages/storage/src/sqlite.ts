import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  sqInteractions,
  sqLlmMessages,
  sqRuns,
  sqThreads,
  sqTimelineBlocks,
  sqToolPolicies,
  sqWorkspaceSandboxes,
} from "./schema-sqlite.ts";
import { createDrizzleOrchMethods, type DrizzleQueryExecutor } from "./shared.ts";
import type { OrchStorage } from "./types.ts";

function toSqlInput(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as SQLInputValue;
}

export class SqliteOrchStorage implements OrchStorage {
  readonly client: DatabaseSync;
  readonly db: SqliteRemoteDatabase;
  private readonly core: Omit<OrchStorage, "init" | "close">;

  listWorkspaces: OrchStorage["listWorkspaces"];
  getWorkspace: OrchStorage["getWorkspace"];
  upsertWorkspace: OrchStorage["upsertWorkspace"];
  setWorkspaceSandboxId: OrchStorage["setWorkspaceSandboxId"];
  deleteWorkspace: OrchStorage["deleteWorkspace"];
  listThreads: OrchStorage["listThreads"];
  getThread: OrchStorage["getThread"];
  createThread: OrchStorage["createThread"];
  updateThread: OrchStorage["updateThread"];
  deleteThread: OrchStorage["deleteThread"];
  createRun: OrchStorage["createRun"];
  getRun: OrchStorage["getRun"];
  getActiveRunForThread: OrchStorage["getActiveRunForThread"];
  updateRunStatus: OrchStorage["updateRunStatus"];
  reconcileStaleRunsAndInteractions: OrchStorage["reconcileStaleRunsAndInteractions"];
  listBlocks: OrchStorage["listBlocks"];
  insertBlock: OrchStorage["insertBlock"];
  updateBlock: OrchStorage["updateBlock"];
  listLlmMessages: OrchStorage["listLlmMessages"];
  appendLlmMessage: OrchStorage["appendLlmMessage"];
  createInteraction: OrchStorage["createInteraction"];
  getInteraction: OrchStorage["getInteraction"];
  listPendingInteractions: OrchStorage["listPendingInteractions"];
  resolveInteraction: OrchStorage["resolveInteraction"];
  expirePendingInteractionsForRun: OrchStorage["expirePendingInteractionsForRun"];
  listToolPolicies: OrchStorage["listToolPolicies"];
  createToolPolicy: OrchStorage["createToolPolicy"];
  deleteToolPolicy: OrchStorage["deleteToolPolicy"];
  hasMatchingCommandPolicy: OrchStorage["hasMatchingCommandPolicy"];

  constructor(dbPath: string) {
    this.client = new DatabaseSync(dbPath, { timeout: 5000 });
    const rawDb = drizzle(async (sqlText, params, method) => {
      const stmt = this.client.prepare(sqlText);
      const bound = params.map(toSqlInput);
      if (method === "run") {
        stmt.run(...bound);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === "get") {
        return { rows: stmt.get(...bound) as unknown as unknown[] };
      }
      return { rows: stmt.all(...bound) as unknown[] };
    });

    let txChain: Promise<unknown> = Promise.resolve();
    const runTx = rawDb.transaction.bind(rawDb);
    rawDb.transaction = ((fn, config) => {
      const next = txChain.then(() => runTx(fn, config));
      txChain = next.catch(() => undefined);
      return next;
    }) as typeof rawDb.transaction;

    this.db = rawDb;
    this.core = createDrizzleOrchMethods({
      db: this.db as unknown as DrizzleQueryExecutor,
      tables: {
        workspaceSandboxes: sqWorkspaceSandboxes,
        threads: sqThreads,
        runs: sqRuns,
        timelineBlocks: sqTimelineBlocks,
        llmMessages: sqLlmMessages,
        interactions: sqInteractions,
        toolPolicies: sqToolPolicies,
      },
      encodeJson: (val) => JSON.stringify(val),
    });

    this.listWorkspaces = this.core.listWorkspaces;
    this.getWorkspace = this.core.getWorkspace;
    this.upsertWorkspace = this.core.upsertWorkspace;
    this.setWorkspaceSandboxId = this.core.setWorkspaceSandboxId;
    this.deleteWorkspace = this.core.deleteWorkspace;
    this.listThreads = this.core.listThreads;
    this.getThread = this.core.getThread;
    this.createThread = this.core.createThread;
    this.updateThread = this.core.updateThread;
    this.deleteThread = this.core.deleteThread;
    this.createRun = this.core.createRun;
    this.getRun = this.core.getRun;
    this.getActiveRunForThread = this.core.getActiveRunForThread;
    this.updateRunStatus = this.core.updateRunStatus;
    this.reconcileStaleRunsAndInteractions = this.core.reconcileStaleRunsAndInteractions;
    this.listBlocks = this.core.listBlocks;
    this.insertBlock = this.core.insertBlock;
    this.updateBlock = this.core.updateBlock;
    this.listLlmMessages = this.core.listLlmMessages;
    this.appendLlmMessage = this.core.appendLlmMessage;
    this.createInteraction = this.core.createInteraction;
    this.getInteraction = this.core.getInteraction;
    this.listPendingInteractions = this.core.listPendingInteractions;
    this.resolveInteraction = this.core.resolveInteraction;
    this.expirePendingInteractionsForRun = this.core.expirePendingInteractionsForRun;
    this.listToolPolicies = this.core.listToolPolicies;
    this.createToolPolicy = this.core.createToolPolicy;
    this.deleteToolPolicy = this.core.deleteToolPolicy;
    this.hasMatchingCommandPolicy = this.core.hasMatchingCommandPolicy;
  }

  async init(): Promise<void> {
    this.client.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS workspace_sandboxes (
        user_id TEXT NOT NULL,
        workspace_uri TEXT NOT NULL,
        label TEXT NOT NULL,
        repo_url TEXT,
        sandbox_id TEXT,
        last_used_at TEXT NOT NULL,
        PRIMARY KEY (user_id, workspace_uri)
      );
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        workspace_uri TEXT NOT NULL,
        workspace_label TEXT NOT NULL,
        model_id TEXT NOT NULL,
        thinking_level TEXT NOT NULL,
        last_prompt_tokens INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        summary_up_to_seq INTEGER NOT NULL DEFAULT 0,
        task_status_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_user_updated ON threads (user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_thread_status ON runs (thread_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_runs_thread_active ON runs (thread_id) WHERE status IN ('running', 'waiting_interaction');
      CREATE TABLE IF NOT EXISTS timeline_blocks (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_blocks_thread_seq ON timeline_blocks (thread_id, seq);
      CREATE TABLE IF NOT EXISTS llm_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        message_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_thread_seq ON llm_messages (thread_id, seq);
      CREATE TABLE IF NOT EXISTS interactions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_interactions_thread_status ON interactions (thread_id, status);
      CREATE TABLE IF NOT EXISTS tool_policies (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        workspace_uri TEXT,
        tool_name TEXT NOT NULL,
        pattern TEXT NOT NULL,
        decision TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_policies_user ON tool_policies (user_id);
    `);

    const cols = this.client.prepare("PRAGMA table_info(threads)").all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "task_status_json")) {
      this.client.exec("ALTER TABLE threads ADD COLUMN task_status_json TEXT;");
    }
  }

  async close(): Promise<void> {
    if (this.client.isOpen) {
      this.client.close();
    }
  }
}
