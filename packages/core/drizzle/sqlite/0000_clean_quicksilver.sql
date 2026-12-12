CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`workspace_uri` text NOT NULL,
	`repo_url` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_user_workspace_idx` ON `projects` (`user_id`,`workspace_uri`);--> statement-breakpoint
CREATE TABLE `session_diffs` (
	`session_id` text NOT NULL,
	`tool_call_id` text NOT NULL,
	`diff_json` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`session_id`, `tool_call_id`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session_entries` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`parent_id` text,
	`entry_type` text NOT NULL,
	`entry_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_entries_session_entry_idx` ON `session_entries` (`session_id`,`entry_id`);--> statement-breakpoint
CREATE INDEX `session_entries_session_seq_idx` ON `session_entries` (`session_id`,`seq`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_uri` text NOT NULL,
	`title` text NOT NULL,
	`model` text NOT NULL,
	`thinking_level` text DEFAULT 'medium' NOT NULL,
	`total_input_tokens` integer DEFAULT 0 NOT NULL,
	`total_output_tokens` integer DEFAULT 0 NOT NULL,
	`latest_context_tokens` integer DEFAULT 0 NOT NULL,
	`total_cost_usd` real DEFAULT 0 NOT NULL,
	`last_message_preview` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_user_updated_idx` ON `sessions` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `sessions_user_workspace_idx` ON `sessions` (`user_id`,`workspace_uri`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`user_id` text NOT NULL,
	`workspace_uri` text NOT NULL,
	`sandbox_id` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `workspace_uri`)
);
