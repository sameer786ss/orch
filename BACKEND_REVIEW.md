# Orch backend review

Scope: the 43 Rust files you listed, plus the two migrations, the crate manifests, `tauri.conf.json`
and `capabilities/default.json` (read for context). Nothing was compiled, built, type-checked or tested.

Checked against primary sources:
- `std::io::pipe` docs (Command keeps the pipe writer alive), tokio `Notify` docs, `std::mem::DropGuard`
  (stable since 1.100, so that part is fine).
- keyring 3.6.3 docs and `Cargo.lock` (no platform store features are enabled, so the mock store is used).
- Tauri updater docs (Windows quits the app before installing).
- E2B `envd/process/process.proto` (`CloseStdin`, `StreamInput`, `SIGTERM` exist).
- AssemblyAI streaming-token API, Tavily search API, and crates.io versions (table at the end).

Severity:
- **P0**: exploitable, corrupts data, or hangs forever.
- **P1**: a real bug that users will hit.
- **P2**: design, performance or cost debt.
- **P3**: cleanup.

---

## P0

### P0-1 The desktop local server has no authentication, and its terminal is a remote shell
- `apps/desktop/src-tauri/src/local_server.rs:350`: `authenticate` ignores the request and returns the
  signed-in user from the vault. Any local process can call every endpoint. For example, it can
  `POST /v1/workspaces` with `/`, read or write any file through `/v1/files/*`, and start runs that
  are billed to the user's cloud budget.
- `local_server.rs:743`: `/v1/terminal/ws` is added after `create_orch_http_router` returns. It
  therefore sits outside `v1_guard_middleware`, with no auth, no drain check and no Origin check.
  `handle_local_terminal_ws` (`:505`) spawns a login shell for whoever connects. Browsers do not apply
  CORS to WebSockets, so any web page can try `ws://127.0.0.1:<port>/v1/terminal/ws` and get an
  interactive shell. The port is random, but it can be scanned.
- `crates/orch-http/src/app.rs:249`: when the allowlist is empty (desktop), CORS allows every
  `http://localhost:*` and `http://127.0.0.1:*` origin with credentials. Any dev server the user runs
  becomes a trusted origin.
- Fix:
  - Generate a 32-byte random token at launch. Return it from the Tauri command together with the base
    URL, and require it on every request: `Authorization: Bearer` for fetch, and a query parameter or
    `Sec-WebSocket-Protocol` for EventSource and WebSocket.
  - Compare it in constant time.
  - Restrict CORS and the WebSocket Origin check to the Tauri origins (`tauri://localhost`,
    `http(s)://tauri.localhost`), plus the dev URL in debug builds only.
  - Mount the terminal route inside the guarded router.

### P0-2 Every local command takes 30 s and comes back as "Running"
- `crates/orch-exec/src/local.rs:434-455`: `cmd` (the tokio `Command`) still owns the parent's copies of
  both pipe write ends after `spawn()`. The reader thread only sees EOF after `cmd` is dropped, and that
  happens when `run_command` returns. `run_command` itself waits on `mark_exited`, which waits on the
  reader.
- Result: even `echo hi` blocks for `COMMAND_FOREGROUND_TIMEOUT_MS` (30 s) and returns
  `Running{commandId}`. The model then spends an extra step on `command_status`. The `std::io::pipe`
  docs call out this exact case ("Our Command object is holding a pong writer ... deadlock if we don't
  drop it").
- Fix: one line.
  ```rust
  let mut child = cmd.spawn().map_err(...)?;
  drop(cmd); // releases the parent's pipe writers so the reader can see EOF
  ```

### P0-3 Cancelling during tool calls corrupts the thread's LLM history
- `crates/orch-harness/src/harness.rs:1520-1556` persists the assistant message with `tool_calls`
  before any tool runs. These paths leave some or all calls without a `role:"tool"` reply:
  - `:1791` (`return Ok(Cancelled)`), for example when the user hits Cancel on an approval prompt;
  - any `?` after that point;
  - a server restart.
- The next prompt sends a transcript with unanswered tool calls. Servers that validate pairing (OpenAI,
  Gemini's OpenAI endpoint, most gateways) return 400 on every later run. Servers that don't validate
  feed the model a broken transcript. Either way the thread is damaged for good.
- Fix: repair the transcript when reading it, so crashes are covered too.
  ```rust
  fn repair_tool_pairs(msgs: Vec<Value>) -> Vec<Value> {
      let mut out = Vec::with_capacity(msgs.len());
      let mut pending: Vec<String> = Vec::new();
      let stub = |id: String| json!({"role":"tool","tool_call_id":id,
          "content":"{\"error\":\"Tool call interrupted before completion.\"}"});
      for m in msgs {
          let role = m.get("role").and_then(Value::as_str).unwrap_or("");
          if role != "tool" { out.extend(pending.drain(..).map(stub)); }
          match role {
              "assistant" => pending = m.get("tool_calls").and_then(Value::as_array)
                  .map(|a| a.iter().filter_map(|t| t.get("id")?.as_str().map(str::to_owned)).collect())
                  .unwrap_or_default(),
              "tool" => if let Some(id) = m.get("tool_call_id").and_then(Value::as_str) {
                  pending.retain(|p| p != id) },
              _ => {}
          }
          out.push(m);
      }
      out.extend(pending.into_iter().map(stub));
      out
  }
  ```
  Call it on `llm_rows` before building `openai_messages` (`harness.rs:1233`).

### P0-4 Approvals get lost and the run waits forever
- `harness.rs:2093-2145` (`wait_for_interaction`) runs in this order:
  1. write the interaction to the DB;
  2. publish `InteractionRequired`;
  3. `await on_interaction_created` (cloud: sequential FCM/Web Push HTTP calls);
  4. only then insert the oneshot waiter.
- If the user clicks Approve during step 3, `respond_interaction` (`:749`) resolves the row, finds no
  waiter, and drops the resolution. The run then hangs until someone cancels it.
- Fix:
  - Insert the waiter before writing the DB row and publishing.
  - Spawn the push hooks instead of awaiting them.
  - In `respond_interaction`, wake the waiter before calling `on_interaction_resolved`, which today also
    delays the agent by a full push round.

### P0-5 Notify races that hang forever
- `harness.rs:177-183` (`wait_done`): it checks the flag and then creates `notified()`. A
  `notify_waiters()` that lands between those two steps is lost, because tokio only guarantees delivery
  to `Notified` futures that already exist. `delete_thread`, `cancel_runs_for_workspace` and
  `dispose_all` can hang.
- `crates/orch-exec/src/e2b.rs:1005-1012` (`ensure_sandbox` singleflight) has the same race, plus a
  worse case:
  - If the owner future is dropped (a client disconnects during `/v1/files` or the terminal upgrade),
    the `DropGuard` at `:1022` removes the slot and calls `notify_waiters()` while `result` is still
    `None`.
  - Waiters wake up, see `None`, and go back to `notified()`. Nobody will ever notify again.
  - The agent's tool call is not cancellable, so the run is stuck until the process restarts.
- `e2b.rs:1350` (`kill_sandbox`) awaits `notified()` without checking any state.
- Fix:
  - `ActiveRunState`: replace `finished_flag` and `finished_notify` with a `CancellationToken`
    (`done.cancel()` / `done.cancelled().await`).
  - Singleflight: run the create in a detached `tokio::spawn`, so a disconnecting caller cannot cancel
    it, and share it as `futures::future::Shared<BoxFuture<'static, Result<Handle, OrchError>>>`.
  - Remove the entry when it completes.
  - Derive `Clone` on `OrchError`, so waiters get the real error kind instead of an `upstream(...)`
    string.

---

## P1: Desktop

- **Sign-in never persists.** `keyring = "3"` is declared without features, and `Cargo.lock` shows
  keyring 3.6.3 depending only on `log` and `zeroize`. That means the in-process mock store is used, so
  `save_to_keyring` and `load_from_keyring` (`auth.rs:416`) do nothing across launches. Enable
  `apple-native`, `windows-native` and `linux-native-sync-persistent` (or move to keyring 4 with the same
  stores).
- **The update check force-installs and quits the app on Windows.** `main.rs:283` calls
  `download_and_install` inside `check_for_updates`. Tauri quits the app before running the Windows
  installer, which kills live runs and terminals without consent. Use `update.download()` at check time
  and `update.install(bytes)` from `install_update`, and drain in `on_before_exit`.
- **Cloud error codes are dropped.** `local_server.rs:185-188` maps every 403 to `BAD_REQUEST` and every
  429 to `BUDGET_EXCEEDED`. The cloud sends `ApiErrorDto{code}`, so `PHONE_VERIFICATION_REQUIRED` and
  `GOOGLE_ACCOUNT_REQUIRED` never reach the UI. Deserialize `ApiErrorDto` and keep its `code`.
- **Absolute paths fail locally but work on E2B.** `SafeRelPath::parse` rejects absolute paths, while
  the E2B side (`normalize_confined_path`) accepts paths inside the root. The system prompt gives the
  model `Workspace path: <absolute cwd>` (`harness.rs:1236`), so it uses absolute paths and the local
  file tools fail. Strip the `cwd` prefix before parsing.
- **Windows verbatim paths.** `local.rs:163` uses `std::fs::canonicalize`, which returns
  `\\?\C:\...`. That value becomes the command cwd, appears in the prompt, and is used for display
  stripping. Use `dunce::canonicalize`.
- **Windows commands run in PowerShell, but the prompt doesn't say so.** `BASE_SYSTEM_PROMPT`
  (`harness.rs:69`) never mentions the OS or shell, so the model writes bash (`&&`, `export`,
  `rm -rf`). Put the OS and shell in the system prompt.
- **Sentry is off in shipped desktop builds.** `main.rs:367` reads `SENTRY_DSN` from the end user's
  environment at runtime. Use `option_env!`, as is already done for `FIREBASE_API_KEY`.
- **Relative workspace URIs.** `resolve_cwd` (`local_server.rs:89`) resolves them against the process
  cwd, which is `/` for macOS GUI apps. Reject paths that are not absolute.

## P1: Harness and run lifecycle

- **A run can brick its thread.** If the run loop panics or the final DB write fails, the row stays
  `running`. `uq_runs_thread_active` then makes `create_run` fail with a raw 500 until a restart. The
  `_active_guard` (`harness.rs:986`) should also mark the run failed in the DB and publish
  `RunFinished`.
- **Quick follow-up prompts get 409.** The thread is removed from `active_run_by_thread` only when
  `execute_run_loop` drops its guard. That happens after `RunFinished` is published and after
  `on_run_finished` has finished its push network calls. A prompt sent right after `run_finished`
  fails. Deregister first, then publish, and spawn the hooks.
- **`_resume_guard` (`:2148`) leaves the in-memory status wrong.** It sets the DB status back to
  `Running` in a spawned task but never updates `state.run`. For the rest of the run:
  - `is_workspace_active` (`:303`, which counts `Running` only) returns false, so the E2B sweep pauses
    the sandbox mid-run after 40 s of LLM time;
  - snapshots report `WaitingInteraction`;
  - the spawned write can land after the next interaction's write.
  Do the update inline, set `state.run`, and treat `WaitingInteraction` as active.
- **Cancelled and failed runs leave stale items.** `close_worked_dto` (`:2384`) only stamps
  `finished_at`, so tool items stay `running`/`waiting_approval` and thoughts have no `finished_at` in
  the DB. `close_stale_block` in `orch-storage/src/shared.rs` already does this correctly; use it here.
- **Cancel doesn't stop work in progress.** `exec.run_command(...)` (`:1683`), `web_search`, Composio
  calls and compaction are not raced against `cancel_token`. The LLM stream has no idle timeout, and no
  reqwest client has a request timeout (only connect timeouts). One stalled upstream hangs the run.
  Wrap each tool future in `select!` with the token, and add a per-chunk `tokio::time::timeout`.
- **Background commands outlive their run.** Local commands keep running after cancel or completion.
  `kill_all` only runs when the desktop window is destroyed.
- **The model has no search tool.** `ExecBackend::search` exists, but `build_core_tool_definitions`
  (`tools.rs:278`) does not expose it, and the prompt tells the model to grep through `run_command`. So
  every search needs user approval. Add a read-only `search` tool.
- **Attachments are not validated server-side.** `start_run` checks no count, size or MIME type.
  `to_user_openai_message` (`:199`) passes any `image/*`, so bmp/tiff/ico are sent as vision input, and
  it silently drops every non-image attachment while the UI shows it as attached. Validate against
  `VISION_MIME_TYPES` and the size limits, then either inline text attachments or reject them.
- **"Always allow command" on an empty command allows everything.**
  `extract_command_prefix_pattern("")` returns `"*"` (`:234`, `:241`). Reject empty commands before
  asking for approval, and never derive `*` from this function.
- **Prefix policies are weak on the user's real machine.** A pattern like `"<bin> <arg>*"` with the
  current metacharacter blocklist still allows code execution without any blocked character:
  - `find . -exec rm -rf {} +`
  - `sed -i '1e <cmd>' f`
  - `tar --to-command=...`
  - `cmd /c ...` (`cmd` is missing from `UNSAFE_PREFIX_COMMANDS`)
  Make "always allow this command" an exact match (normalized argv), or keep a short allowlist of
  read-only binaries. There are also two different metacharacter checks
  (`harness.rs::has_shell_meta`, `storage/shared.rs:91`); keep one.
- **Answers aren't checked against the interaction kind.** `respond_interaction` accepts an `answer`
  for an Approval and a `decision` for a Question. Return 400 instead.

## P1: Cloud, E2B and gateway

- **Exit codes.** `status.code().unwrap_or(0)` (`local.rs:488`) and `end.exit_code.unwrap_or(0)`
  (`e2b.rs:467,550,589,691`) report killed or segfaulted processes as success. Map a signal to
  `128 + signo`, or report an error.
- **`send_command_input(eof)` doesn't send EOF.** `e2b.rs:1812` writes `\x04` to a pipe, which is just a
  byte. envd has `process.Process/CloseStdin` for non-PTY processes; use it.
- **Leaked sandboxes.** `ensure_sandbox_inner`: if `initialize_workspace_dir` fails (for example a failed
  clone) after `create_fresh_sandbox`, the new sandbox is never leased or killed. With `autoPause` it
  stays as a paused sandbox, and each retry leaks another. Kill it on that error path.
- **Eviction ignores activity.** `evict_if_over_capacity` (`e2b.rs:1255`) pauses the oldest leases even
  when they have running agents or open terminals, including other users' sandboxes once the global cap
  of 32 is reached. Skip active leases, or return 503.
- **Shutdown hangs, and the DB is closed too early.**
  - SSE tasks (`app.rs:980`) and terminal WebSockets never watch `draining`, so axum's graceful shutdown
    waits until systemd's stop timeout.
  - `storage.close()` (`main.rs:806`) runs before axum stops serving, so requests during that window hit
    a closed pool.
  - Order it: stop accepting, end streams (via a CancellationToken), dispose runs, pause sandboxes,
    close the pool.
- **Free, unlimited Gemini.** `proxy_chat_completions` (`gateways.rs:708`) neither bills nor limits the
  utility model. Any signed-in user can send arbitrary prompts with any `max_tokens`. Bill it, or cap it
  hard (max_tokens, rate).
- **Usage isn't billed when the stream ends early.** Both the gateway tee and the harness bill only from
  the final usage chunk. A client that disconnects, or a run that is cancelled, before that chunk pays
  nothing. Bill an estimate when the stream is dropped (see the `BillingStream` sketch below).
- **AssemblyAI token minting.** `gateways.rs:673` uses the legacy `GET streaming.assemblyai.com/v3/token`.
  The current API is `POST token.assemblyai.com/v1/token` with `product`, `expires_in_seconds` and
  `max_session_duration_seconds`. The default session limit is 10800 s, and a token can open several
  concurrent sessions until it expires. Set the session cap and rate-limit token minting per user.
- **Composio sessions get evicted at random.** `remember_session_owner` (`gateways.rs:440`) evicts an
  arbitrary entry once it holds 5000, and every run creates a new session, so active runs start failing
  with "session not found" under normal load. Use a TTL cache keyed per user and reuse the session, or
  make ownership stateless (HMAC of session_id and user_id).
- **Push endpoints.**
  - The Web Push endpoint is a URL chosen by the user, and the server POSTs to it. That is blind SSRF.
    Allow only known push-service hosts over https.
  - There is no limit on endpoints per user, so one user can make the server send thousands of requests.
  - The same FCM token or endpoint can be registered under two users. User A's notifications, including
    action tokens, then go to user B's device. Make token and endpoint unique and move them to the new
    owner on register.
- **Action tokens can do too much.** A token from a push notification can submit any decision,
  including `AlwaysAllowWorkspace`. Limit token-authenticated requests to `AllowOnce`, `Deny` or an
  answer.
- **Large body buffered before auth.** `v1_guard_middleware` (`app.rs:334`) buffers up to 30 MB of an
  unauthenticated `/respond` body. Cap that endpoint at about 16 KB.

## P2: Correctness, security and operations debt

- **Internal errors leak, and handler 500s are never reported.** `map_sqlx_err` sends the raw sqlx text
  (constraint names, SQL) to clients. `on_unhandled_error` only runs for auth failures in the
  middleware. Log and report every `reportable()` error in one `IntoResponse` path, and send clients a
  generic message.
- **`create_run` races give a 500.** A unique violation (`23505` in Postgres, `2067` in SQLite) should
  map to 409.
- **Sentry is misused.**
  - `configure_scope` (`main.rs:282`) writes the user into a per-thread hub that many concurrent tasks
    share, so events get attributed to the wrong user. Use `sentry-tower` layers (one hub per request)
    and `bind_hub` for spawned tasks.
  - `capture_message` with IDs formatted into the text creates a new issue group per thread or run. Use
    `sentry-tracing` (the `tracing` feature is enabled but never wired into `init_tracing`).
  - `NODE_ENV` (`main.rs:608`) is left over from Node; use `SENTRY_ENVIRONMENT`.
- **One secret, two jobs.** `hash_phone` (`auth.rs:217`) is keyed with `action_token_secret`, so
  rotating that secret quietly disables phone uniqueness. Derive separate keys (HKDF with labels).
  Building the HMAC once at startup also removes the `else { return String::new() }` fallbacks.
- **The server assumes one instance but never says so.**
  `reconcile_stale_runs_and_interactions` marks every running run in the DB as failed. Everything else
  is in-process too: the event hub, interaction waiters, E2B leases and Composio session owners. A second
  instance, or a blue/green overlap, breaks runs. Either document single-instance or add an `instance_id`
  column.
- **Snapshot ordering.** `get_thread_snapshot` reads `snapshot_seq` after the blocks (`harness.rs:353`),
  so deltas published in between are lost to the client. Read the sequence number first.
  `current_seq` (`events.rs:115`) returns 0 for users with no hub state, which turns off replay; create
  the state instead.
- **Event hub memory.** `events.rs:192-196` makes two deep clones per publish (history plus broadcast).
  User-block events carry full attachment data URLs, so one 15 MB image costs about 80 MB across
  started/finished events. The ring is capped by count (1000), so token deltas fill it within seconds and
  reconnects mostly end in `resync_required`. Store `Arc<UserEvent>`, cap by bytes, keep attachment
  payloads out of events, and don't keep per-token deltas in history (snapshot plus live state is
  enough).
- **Per-token cost in the run loop.**
  - `flush_block` (`:944`) clones the whole block into `live_blocks` on every reasoning or content delta.
    A worked block that holds several 120 KB tool results is copied for every token, which is quadratic.
  - Every 750 ms the whole JSONB block is rewritten.
  - The full LLM history is reloaded from the DB on every step (`:1189`).
  - Keep the live block in one place behind `Arc`, persist at item boundaries, and keep the transcript in
    memory for the run.
- **Startup cost per prompt.** `list_connected_toolkits` and `get_composio_meta_tools` run one after the
  other before the first LLM call: three or more HTTP calls, and a new Composio session every time. On
  desktop they go through the cloud. `check_budget_before_run` runs on every step (`:1175`); on desktop
  that is a cloud round trip the gateway already enforces. Run the fetches in parallel, cache them, and
  check budget once.
- **Push spam.** `on_status_updated` sends a high-priority FCM message on every `update_status` call,
  which can be dozens per run, and it is awaited inline. Throttle it and spawn it.
- **Too much work per E2B call.**
  - Every file operation does a DB `get_workspace`, an E2B `is_running` GET, sometimes `set_timeout`,
    a bash symlink-check process (`assert_no_symlink_escape`, `e2b.rs:1443`), and then the operation.
  - The symlink check adds nothing for security on E2B: the agent already has a shell in the same
    sandbox.
  - Trust the lease, invalidate it on envd errors and retry once, and drop the remote symlink check
    (keep the lexical confinement).
- **E2B search and listing.** `load_ignored_set` reads `.gitignore` as literal names, so globs and
  `/dist` never match. `grep` exits with 2 on any unreadable file, which turns into a user error. Put
  `rg` in the template (`rg --json`, which respects `.gitignore`), or use
  `git grep --untracked --exclude-standard`. Cap stdout (`find ... | head -z`).
- **Tool output sizes blow up the context.**
  - `list_dir` defaults to depth 6 and up to 5000 JSON entries, about 750 KB in context.
  - Command output keeps 120 K characters.
  - `view_file` has no per-line cap, so one minified line can be 2 MB.
  - Use compact text listings with depth 1–2 and about 500 entries, head+tail truncation around 30 K,
    and lines capped at about 2000 characters.
- **Local search reads whole files.** `local.rs:707` calls `std::fs::read` before the size check, so
  1 GB files are read in full. Check metadata first, or use `grep-searcher`.
- **Output buffer copies.** `append_bounded_output` (`exec/shared.rs:263`) rebuilds the whole buffer
  (up to 120 KB) for every chunk. Use a ring buffer.
- **The watcher drops changes silently.**
  - It keeps at most 64 pending paths and drops the rest (`watcher.rs:114`), with no overflow signal.
  - Paths deeper than 6 segments are ignored (`:27`).
  - The recursive watch includes `node_modules`, `target` and `.git`, which can exhaust inotify on Linux.
  - `ref_count` duplicates the sum of `user_refs`.
  - Use `notify-debouncer-full`, emit a "rescan" event on overflow, and filter with `ignore`.
- **Missing indexes.**
  - `interactions(run_id) WHERE status='pending'`: `expire_pending_interactions_for_run` currently scans
    the whole table at the end of every run.
  - `timeline_blocks(run_id)`: cascade deletes scan the table once per run.
  - `timeline_blocks WHERE finished_at IS NULL` (partial): reconcile scans every block at boot.
- **Integer truncation.** Postgres `INTEGER` columns sit behind Rust `i64`, with silent `as i32` casts
  (`pg.rs:488,491,675,747,772`). Use `BIGINT`.
- **Silent enum fallbacks.** `parse_run_status`, `parse_thinking_level`, `parse_policy_scope` and
  `parse_push_platform` (`storage/shared.rs:37-90`) quietly default on unknown values. Derive
  `sqlx::Type` (TEXT, snake_case) on the protocol enums behind a `sqlx` feature.
- **Duplicate tool policies.** `create_tool_policy` checks, then inserts, with no unique constraint. Add
  `UNIQUE (user_id, scope, workspace_uri, pattern)` (Postgres `NULLS NOT DISTINCT`) and
  `ON CONFLICT DO NOTHING`.
- **Money as `f64`.** Costs go through `Decimal::from_f64_retain`. Store integer micro-USD (`BIGINT`) and
  integer prices per million tokens; the math is then exact.
- **Updater on macOS.** The updater plugin and `updater:default` capability ship on macOS even though
  the manual GitHub check is used there. The download has no timeout.

## P2: Simplifications (no backward-compatibility constraints)

1. **Protocol shapes. The wire format can stay byte-identical.** `TimelineBlockDto`, `InteractionDto`
   and `UserEventDto` repeat the shared fields in every variant, which forces about 20 accessor `match`es
   and the large destructure/rebuild code in `storage/shared.rs`.
   ```rust
   #[serde(rename_all = "camelCase")]
   pub struct TimelineBlock { pub id: String, pub thread_id: String, pub run_id: String, pub seq: i64,
       pub started_at: i64, pub finished_at: Option<i64>, pub duration_ms: Option<i64>,
       #[serde(flatten)] pub body: BlockBody }
   #[serde(tag = "kind", rename_all = "snake_case")]
   pub enum BlockBody { User { text: String, attachments: Vec<Attachment> }, Response { text: String },
       Worked { items: Vec<WorkedItem> }, Compaction { status: CompactionStatus, tokens_before: i64,
       tokens_after: Option<i64>, context_window: i64, threshold_pct: i64, summary: Option<String> } }
   // same for Interaction { id, run_id, thread_id, tool_call_id, status, created_at, resolved_at, kind }
   // and UserEvent { seq: u64, #[serde(flatten)] payload: UserEventPayload }
   ```
   - `publish_user(user, payload)` then assigns `seq` itself, so the closure-receives-seq pattern and
     the ephemeral rebuild go away.
   - `close_stale_block`, `expire_interaction` and `apply_interaction_resolution` shrink to a few lines.
   - Also drop `WorkedToolCallItemDto.is_error` (it duplicates `status`).
   - Use `Map<String, Value>` instead of `HashMap` for tool args; this removes four
     HashMap→Map conversions in the harness.
   - Pick one time representation: epoch-ms `i64` everywhere, since blocks already use it and the other
     fields are RFC 3339 strings.
2. **Storage.**
   - Get a thread and its active run with one
     `LEFT JOIN runs r ON r.thread_id=t.id AND r.status IN (...)` (the unique partial index guarantees at
     most one row). That replaces the two-query merge in `list_threads`, `get_thread` and `update_thread`.
   - Add per-thread counters (`UPDATE threads SET next_block_seq = next_block_seq+1 ... RETURNING`)
     instead of `SELECT ... FOR UPDATE` plus `MAX(seq)+1`. This works the same in Postgres and SQLite.
   - Replace `claim_verified_user_phone` (about 100 lines, five queries) with one
     `INSERT ... ON CONFLICT (firebase_uid) DO UPDATE SET phone_hash=EXCLUDED.phone_hash`, and map
     `23505` to `AlreadyClaimed`.
   - `pg.rs` and `sqlite.rs` are about 90% the same SQL. Either keep one SQL string per query (`$N`
     rewritten to `?N` once for SQLite, plus a PG-only `FOR UPDATE` suffix), or at least generate the
     `StorageBackend` dispatch with a macro.
   - Store timestamps as `timestamptz` (PG) / INTEGER ms (SQLite) instead of TEXT.
   - Drop `tool_policies.tool_name` and `decision`; they are always `run_command` and `allow`.
3. **HTTP.**
   - `OpenApiRouter` is used without `routes!`, so it is a plain Router wrapper whose OpenAPI output is
     thrown away. `openapi.rs` keeps a separate, hand-written list of 37 stub routes that can drift.
     Either annotate the real handlers and register them with `routes!`, or use `axum::Router` and keep
     the stubs plus a check that compares route tables.
   - Collapse `<H, G, Host>` on every handler into one `R: Runtime` trait with associated types.
   - Send one heartbeat. There is a manual `Heartbeat` event and `KeepAlive` every 15 s.
4. **Harness.**
   - Split `run_loop_inner` (about 700 lines) into a `RunContext` struct that owns `run_id`, the thread,
     exec, tools, the current blocks and the transcript, so they stop being threaded through every
     method.
   - Store `run_id` as a plain field; it is currently fetched from `Mutex<RunInfoDto>` about 12 times.
   - Use `AtomicBool` for `closing`.
   - Remove `flush_lock`; only one task ever flushes.
   - Use a single `Option<(id, Sender)>` waiter.
   - Replace the `"New conversation"` title sentinel with a `title_generated` flag.
5. **Exec.**
   - The `SandboxResolver` closure calls back into the cloud core, which calls the manager again. Pass
     the workspace record (sandbox id, repo url) into the driver, or hand the manager a lookup trait once.
   - Make `kill_process_tree` use `rustix`/`nix` `killpg` instead of spawning `kill`.
   - `build_sanitized_env` filters server secrets that never exist on a desktop. Inherit the environment
     and `env_remove` the two or three variables that matter.
6. **Gateway.**
   - Replace the mpsc and spawned task in the billing tee with a stream wrapper:
     ```rust
     struct BillingStream<S> { inner: S, parser: UsageSniffer, on_done: Option<Box<dyn FnOnce(Usage) + Send>> }
     // poll_next: forward bytes, feed parser; on None or Drop: spawn on_done(parser.usage_or_estimate())
     ```
     This also covers billing on disconnect, and `tokio_stream_from_mpsc` can go.
   - Web Push: use `web_push::request_builder::build_request` and `parse_response` with the existing
     reqwest client. That drops `isahc` and libcurl, which are currently in `Cargo.lock`. Build
     `VapidSignatureBuilder::from_base64_no_sub` once and clone it per send instead of parsing the key on
     every message.
   - Tavily: send the key as `Authorization: Bearer`; `api_key` in the body is the old style.
   - Add per-request timeouts on every outbound client.
   - Stop calling `set_custom_claims` (`orch_verified`). Nothing on the server reads it, it costs an extra
     Google API call per session or handoff, it ignores HTTP failures, and it overwrites every other
     custom claim.
   - Don't fall back silently: `GoogleServiceAccount::load_from_env` ignores malformed JSON and quietly
     switches to the metadata server.

## P3: Dead code and leftovers (all confirmed by grep)

- `orch-gateway/src/auth.rs:862`: `_keep_base64_used`, a dummy function that keeps an unused import
  alive. Remove both.
- `orch-http/src/app.rs:1109`: `const _: Option<RunInfoDto> = None;`, which exists only to silence an
  import.
- `GATEWAY_PUBLIC_PATHS` and `is_public_path` (`app.rs:321`): the public routes are merged into the root
  router and never pass through `v1_guard_middleware`. The `"/v1/auth/logout"` drain exception is dead
  for the same reason.
- `ThreadId` and `WorkspaceUri` (`protocol/types.rs`): never used outside their own file.
- `is_workspace_write_tool`, `MAX_ATTACHMENT_DATA_URL_CHARS`, `is_skip_dir`, `ACTIVE_RUN_STATUS_STRS`,
  `SqliteStorage::connect_url`, `PgStorage::from_pool`, and the `NewTimelineBlock` / `ActiveRun` /
  `SavedPolicy` aliases: defined, never used.
- `ThreadPatch.workspace_uri` and `workspace_label`: never set. `ToolPolicyScope::Global` is never
  created, and `BudgetService::record_usage(cost_total)` is always `None`.
- `LocalCommandMeta.child` (always `None`, so `kill_all`'s `child.take()` is dead), `ImageAttachment.mime`,
  and `DesktopAuthVault._ready_notify`.
- `LocalServerCore.storage` and `StartedLocalServer.harness`, both marked `#[allow(dead_code)]`, and the
  no-op `on_dismiss_interaction` (`main.rs:453`).
- `HealthResponseDto.node = "rust-1.100"`, left over from the Node.js era.
- `sqlx.toml` `type-overrides` only affect the `query!` macros, which are not used.
- `ToolIcon::Search` and `ZapOff` are never produced. `COMPACTION_THRESHOLD_RATIO` and
  `COMPACTION_THRESHOLD_PCT` hold the same number twice.
- Unused dependencies:
  - `orch-storage`: `serde`
  - `orch-exec`: `tokio-util`
  - `orch-gateway`: `eventsource-stream`
  - `orch-http`: `bytes`, `futures-util`, `tower`
  - desktop: `bytes`, `uuid`
- `orch-protocol` depends on `axum` only for `impl IntoResponse`. Put it behind a feature so codegen and
  the clients don't pull it in.
- `E2bExecDriver` and `LocalExecDriver` each define their own `FileWrittenCallback` alias.
- `init_guard`: `*init_guard = None` and `DropGuard::dismiss` do the same job; keep one.
- Hardcoded values in config: E2B template `"claude"` and `vapid_subject` `mailto:sameer@orch.live`.
- The systemd watchdog uses `.max(5_000)` (`notify.rs`), so a `WatchdogSec` under 5 s is never met.
- The desktop release profile has `panic = "abort"`, so any panic in any task kills the whole app, and
  the "guard runs on panic" comments only hold in the server profile.

## Dependency versions (crates.io today vs. workspace)

| crate | workspace | latest | note |
|---|---|---|---|
| jsonwebtoken | 9 | 12.0.0 | three majors behind |
| sentry | 0.37 | 0.49.6 | add sentry-tower and sentry-tracing |
| tower-http | 0.6.8 | 0.7.1 | |
| utoipa / utoipa-axum | 5.5 / 0.2 | 6.0.0 / 0.3.0 | |
| rand | 0.9 | 0.10.5 | |
| notify | 8 | 9.0.1 | plus notify-debouncer-full 0.8 |
| keyring | 3 (no features) | 4.2.0 | enable the native stores |
| hmac / sha2 | 0.12 / 0.10 | 0.13 / 0.11 | RustCrypto major release |
| base64 | 0.22 | 0.23.1 | |
| tokio | 1.54.1 | 1.55.0 | |
| axum, sqlx, reqwest, tauri, dashmap, thiserror | current | current | |
| new | | parking_lot 0.13, dunce 1.0.5, moka 0.12, schemars 1.2 | no lock poisoning, Windows paths, TTL caches, tool JSON schemas from the arg structs |

## Suggested order

1. P0-1 to P0-5. Each is small and contained: one line for P0-2, about 30 lines for P0-3, and
   reordering for P0-4.
2. Keyring features, the Windows updater, desktop error codes, absolute-path handling, the
   OS/shell prompt line, and the search tool.
3. Run lifecycle: DB-level cleanup in the guard, deregister before publishing, resume status,
   cancellable tools, timeouts, and closing items on cancel.
4. Cost and abuse: utility billing, billing on disconnect, AssemblyAI caps, push endpoint validation,
   and Composio session caching.
5. Then the simplification passes: protocol flatten, storage, harness `RunContext`, E2B round trips.
