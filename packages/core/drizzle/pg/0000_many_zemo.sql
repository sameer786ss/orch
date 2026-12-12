CREATE TABLE "auth_handoffs" (
	"code" text PRIMARY KEY NOT NULL,
	"code_challenge" text NOT NULL,
	"refresh_token" text NOT NULL,
	"expires_at" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budget_usage" (
	"user_id" text NOT NULL,
	"month_start" text NOT NULL,
	"spent_usd" double precision DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "budget_usage_user_id_month_start_pk" PRIMARY KEY("user_id","month_start")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"workspace_uri" text NOT NULL,
	"repo_url" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_diffs" (
	"session_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"diff_json" jsonb NOT NULL,
	"created_at" text NOT NULL,
	CONSTRAINT "session_diffs_session_id_tool_call_id_pk" PRIMARY KEY("session_id","tool_call_id")
);
--> statement-breakpoint
CREATE TABLE "session_entries" (
	"seq" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"parent_id" text,
	"entry_type" text NOT NULL,
	"entry_json" jsonb NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_uri" text NOT NULL,
	"title" text NOT NULL,
	"model" text NOT NULL,
	"thinking_level" text DEFAULT 'medium' NOT NULL,
	"total_input_tokens" bigint DEFAULT 0 NOT NULL,
	"total_output_tokens" bigint DEFAULT 0 NOT NULL,
	"latest_context_tokens" bigint DEFAULT 0 NOT NULL,
	"total_cost_usd" double precision DEFAULT 0 NOT NULL,
	"last_message_preview" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verified_users" (
	"phone_hash" text PRIMARY KEY NOT NULL,
	"firebase_uid" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"user_id" text NOT NULL,
	"workspace_uri" text NOT NULL,
	"sandbox_id" text,
	"updated_at" text NOT NULL,
	CONSTRAINT "workspaces_user_id_workspace_uri_pk" PRIMARY KEY("user_id","workspace_uri")
);
--> statement-breakpoint
ALTER TABLE "session_diffs" ADD CONSTRAINT "session_diffs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_entries" ADD CONSTRAINT "session_entries_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_handoffs_expires_idx" ON "auth_handoffs" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_user_workspace_idx" ON "projects" USING btree ("user_id","workspace_uri");--> statement-breakpoint
CREATE UNIQUE INDEX "session_entries_session_entry_idx" ON "session_entries" USING btree ("session_id","entry_id");--> statement-breakpoint
CREATE INDEX "session_entries_session_seq_idx" ON "session_entries" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "sessions_user_updated_idx" ON "sessions" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "sessions_user_workspace_idx" ON "sessions" USING btree ("user_id","workspace_uri");--> statement-breakpoint
CREATE INDEX "verified_users_uid_idx" ON "verified_users" USING btree ("firebase_uid");