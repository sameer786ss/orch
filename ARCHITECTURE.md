# Orch Monorepo Architecture & File Map

> Complete track of every active folder and file on disk, grouped by layer: **Harness**, **Cloud**, **Glue**, **Clients**, **Infra & CI/CD**, and **Root Config**.

---

## High-Level Topology

```mermaid
flowchart LR
  subgraph Clients
    WEB["apps/web (orch.live Next.js)\nMarketing + Single Auth Hub"]
    UI["apps/ui (React 19 + Vite)\nShared by code.orch.live & Desktop"]
    DESK["apps/desktop (Electron)\nMain + Preload + Utility Host"]
    MOB["apps/mobile (Android Kotlin)\nCompose + M3 + Obsidian Glass"]
  end

  subgraph Glue
    PROTO["packages/protocol\nZod Schemas + OpenAPI + Codegen"]
    SDK["packages/api-client\nopenapi-fetch + SSE Streams"]
    BRIDGE["Runtime & IPC Glue\napps/ui/src/lib/runtime/*\napps/desktop/src/preload/*\napps/mobile/protocol + CoreBridge"]
  end

  subgraph Harness
    CORE["packages/core\nOrchHost (pi) + Hono App + Repos + Local Ops"]
    UTIL["apps/desktop/src/utility\nLocal OrchHost + SQLite + node-pty"]
  end

  subgraph Cloud
    CLOUD["services/cloud (api.orch.live)\nCloud OrchHost + Auth + E2B + Gateways + Budget"]
    INFRA["infra/cloud\nCaddy + systemd + VM Bootstrap"]
  end

  WEB -->|"Firebase + Session Cookie / Deep Link"| CLOUD
  UI --> BRIDGE
  DESK --> BRIDGE
  MOB --> BRIDGE
  BRIDGE -->|"cloud target (HTTPS / SSE / WS)"| CLOUD
  BRIDGE -->|"local target (MessagePort http://orch.local)"| UTIL
  CLOUD --> CORE
  UTIL --> CORE
  CORE --> PROTO
  CLOUD --> PROTO
  SDK --> PROTO
  INFRA --> CLOUD
```

### Layer Definitions

| Layer | Folder(s) | What It Owns |
| :--- | :--- | :--- |
| **Harness** | `packages/core`, `apps/desktop/src/utility` | The AI agent runtime (`@earendil-works/pi-coding-agent`), session lifecycle, tool definitions, storage repositories (Postgres & SQLite), upload confinement, local workspace fs/git ops, and the shared Hono HTTP route bindings (`createOrchApp`). |
| **Cloud** | `services/cloud`, `infra/cloud`, `packages/core/drizzle/pg` | Central VM host (`api.orch.live`) wrapping the Harness with PostgreSQL persistence, E2B sandboxes, NVIDIA NIM inference, Gemini utility model, Tavily search, Composio SaaS connectors, AssemblyAI dictation, Firebase Auth + `__session` cookies, monthly budget limits, terminal WS proxy, Sentry, Caddy, and systemd. |
| **Glue** | `packages/protocol`, `packages/api-client`, `apps/desktop/src/preload`, `apps/ui/src/lib/{runtime/*,transport,cloudClient}.ts`, `apps/mobile/.../{protocol/OrchNetwork.kt,data/CoreBridge.kt}` | Contracts (Zod schemas, OpenAPI 3.1, TS & Kotlin codegen, reducer), typed HTTP/SSE client SDK, Electron `contextBridge` + `MessagePort` tunnel, Web/Desktop runtime switcher, and Android OkHttp/Ktor bridge. |
| **Clients** | `apps/ui`, `apps/desktop`, `apps/mobile`, `apps/web` | End-user applications consuming the Glue and Harness/Cloud. |

---

## 1. HARNESS (`packages/core` + Local Utility Runner)

### `packages/core/` (`@orch/core`)

Runs identically inside both the central Cloud VM (`services/cloud`) and the Desktop local `utilityProcess` (`apps/desktop/src/utility`).

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `packages/core/package.json` | Package manifest | Exports `@orch/core`, Drizzle/Postgres/SQLite/Hono/pi dependencies. |
| `packages/core/tsconfig.json` | TypeScript config | Extends root `tsconfig.base.json`. |
| `packages/core/src/index.ts` | Barrel export | Re-exports `agent/*`, `db/*`, `errors.ts`, `http/app.ts`, and `workspace/*`. |
| `packages/core/src/errors.ts` | Error model | `OrchError` class with static HTTP factories (`badRequest`, `unauthenticated`, `forbidden`, `notFound`, `conflict`, `payloadTooLarge`, `rateLimited`, `unavailable`, `upstream`, `internal`) mapped to `ERROR_CODES`. |
| `packages/core/src/agent/host.ts` | Agent harness core | `OrchHost` managing `ActiveSessionEntry` instances via `@earendil-works/pi-coding-agent` (`createAgentSession`, `SessionManager`, `SettingsManager`), prompt queueing/aborting, compaction, idle eviction (10m), attachment injection, and publishing `UiStreamEventDto` / `UserEventHub` events. |
| `packages/core/src/agent/models.ts` | Model runtime | `createOrchModelRuntime` & `resolveModelSelection`: registers NVIDIA NIM (`openai-completions`) models from `MODEL_CATALOG` inside `ModelRuntime` (no runtime model network discovery). |
| `packages/core/src/agent/tools.ts` | Custom agent tools | `createOrchCustomTools`: TypeBox-parameterized `web_search`, `connector_search`, and `connector_execute` tools injected into `pi` agent sessions. |
| `packages/core/src/agent/events.ts` | Event bus | `UserEventHub`: in-memory per-user pub/sub and bounded ring buffer (`MAX_BUFFER_PER_USER = 256`) supporting `Last-Event-ID` SSE replay or `resync_required`. |
| `packages/core/src/http/app.ts` | Shared HTTP server factory | `createOrchApp`: mounts `OpenAPIHono` routes from `@orch/protocol/routes` (`/health`, `/v1/auth/me`, `/v1/bootstrap`, `/v1/projects`, `/v1/sessions`, `/v1/chat/*`, `/v1/events`, `/v1/files/*`, `/v1/uploads`, `/v1/composio/*`, `/v1/tools/web-search`, `/v1/utility/title`, `/v1/budget`) against injected `OrchHost`, `OrchRepository`, `OrchUploadStore`, and `OrchAppIntegrations`. |
| `packages/core/src/db/repo.ts` | Data repository | `OrchRepository` interface + `createPgRepository` & `createSqliteRepository` implementations using Drizzle ORM for projects, workspace sandbox leases, sessions, session entries, diffs, and `toSessionSummary`. |
| `packages/core/src/db/pg.ts` | Postgres schema | Drizzle `pgTable` definitions: `projects`, `workspaces`, `sessions`, `session_entries`, `session_diffs`, `budget_usage`, `auth_handoffs`. |
| `packages/core/src/db/sqlite.ts` | SQLite schema | Drizzle `sqliteTable` definitions matching desktop local tables: `projects`, `workspaces`, `sessions`, `session_entries`, `session_diffs`. |
| `packages/core/src/db/node-sqlite.ts` | SQLite driver adapter | `createNodeSqliteDrizzle`: wraps Node 24 built-in `node:sqlite` (`DatabaseSync`) with `drizzle-orm/sqlite-proxy` (zero native C++ SQLite addon needed). |
| `packages/core/src/db/migrate.ts` | DB migrator | `migratePg` (Postgres) and `migrateSqlite` (transactional batch execution on `DatabaseSync`). |
| `packages/core/src/workspace/local-ops.ts` | Local fs & git ops | `initLocalGitRepo`, `expandUserPath`, `resolveConfinedPath` (symlink/path escape protection), `listLocalWorkspaceFiles`, `readLocalFileContent`, `readLocalFileBytes`, `searchLocalWorkspaceFiles`. |
| `packages/core/src/workspace/shared.ts` | Shared workspace utils | `isBinaryBuffer`, `isTextMimeType`, `detectMimeType`, `sortDirEntries`, `parseRipgrepLines`, `sanitizeUploadName` — shared between local ops and E2B sandbox ops. |
| `packages/core/src/workspace/uploads.ts` | Upload store | `OrchUploadStore` interface + `LocalFsUploadStore` saving confined uploads under `<uploadsDir>/<sessionId>/<uuid>-<name>`. |
| `packages/core/drizzle.config.pg.ts` | Drizzle Kit PG config | Generates PostgreSQL migrations into `drizzle/pg`. |
| `packages/core/drizzle.config.sqlite.ts` | Drizzle Kit SQLite config | Generates SQLite migrations into `drizzle/sqlite`. |
| `packages/core/drizzle/pg/*` | Postgres migrations | Initial PG SQL (`0000_many_zemo.sql`) + Drizzle snapshot/journal (`meta/*`). Note: `auth_handoffs` uses `firebase_uid`. |
| `packages/core/drizzle/sqlite/*` | SQLite migrations | Initial Desktop SQLite SQL (`0000_clean_quicksilver.sql`) + Drizzle snapshot/journal (`meta/*`). |

### Desktop Local Harness Process

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `apps/desktop/src/utility/index.ts` | Isolated local harness worker | Runs inside Electron's `utilityProcess` (never in main/renderer). Hosts `LocalFsUploadStore`, `node:sqlite` + Drizzle DB, `OrchHost` pointing at local dirs + cloud `OrchClient` (for LLM/Tavily/Composio proxy when authorized), `createOrchApp` served over `MessagePort` (`http://orch.local`), `chokidar` file watchers emitting `workspace_files_changed`, and `node-pty` local terminal sessions. |

---

## 2. CLOUD (`services/cloud` + `infra/cloud`)

Runs centrally on Google Cloud VM at `https://api.orch.live`.

### `services/cloud/` (`@orch/cloud`)

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `services/cloud/package.json` | Package manifest | Cloud runtime deps (`@hono/node-server`, `@composio/core`, `@tavily/core`, `e2b`, `firebase-admin`, `pino`, `postgres`, `ws`, `@sentry/node`). |
| `services/cloud/tsconfig.json` | TypeScript config | Extends `../../tsconfig.base.json`. |
| `services/cloud/tsup.config.ts` | Bundler config | Bundles `src/main.ts` -> `dist/main.js` and `src/instrument.ts` cleanly for Node 24 deployment on the VM. |
| `services/cloud/src/instrument.ts` | Sentry bootstrap | Imported first in `main.ts`; initializes `@sentry/node` with `SENTRY_DSN` and strict secret/header/breadcrumb scrubbing (`scrubSecretText`). |
| `services/cloud/src/config.ts` | Env config loader | Validates required secrets (`VERTEX_PROJECT_ID`, `DATABASE_URL`, `NVIDIA_API_KEY`, `TAVILY_API_KEY`, `ASSEMBLYAI_API_KEY`, `E2B_API_KEY`, `COMPOSIO_API_KEY`, `GEMINI_API_KEYS`, `SENTRY_DSN`), `PORT`, and E2B template/lease limits. |
| `services/cloud/src/main.ts` | Cloud server entrypoint | Boots Postgres + Drizzle + `migratePg`, initializes `CloudAuthService`, `BudgetService`, `CloudE2bManager`, `CloudGateways`, `OrchHost`, `createCloudApp`, HTTP server (`127.0.0.1:8080`), WebSocket upgrade server (`/v1/terminal/ws`, `/v1/transcribe/ws`), systemd `READY=1` / watchdog heartbeat, and graceful shutdown (25s grace pausing sandboxes). |
| `services/cloud/src/auth.ts` | Cloud Firebase auth | `CloudAuthService`: initializes `firebase-admin`, verifies Bearer ID tokens **or** `__session` cookie (`verifySessionCookie`), creates `__session` cookies (`POST /v1/auth/session` with `HttpOnly; Secure; SameSite=Lax; Domain=.orch.live`), signs Firebase custom tokens (`POST /v1/auth/custom-token` for Desktop Electron), and manages one-time PKCE `auth_handoffs` in Postgres (`/v1/auth/handoff`, `/v1/auth/exchange` for Android/CLI). |
| `services/cloud/src/budget.ts` | Usage & quota enforcement | `BudgetService`: tracks per-user monthly `budget_usage` USD & token totals in Postgres (`$20/mo` default via `MONTHLY_BUDGET_USD`), checks balance before runs (`assertAvailable`), and records turn usage. |
| `services/cloud/src/e2b.ts` | Remote sandbox manager | `CloudE2bManager`: leases/resumes/pauses E2B Sandboxes per `(userId, workspaceUri)`, runs background idle-pause sweep (`40s`), confines paths to `/home/user/workspace`, provides `pi` remote file/bash tools (`createBashToolDefinition` etc.), remote fs listing/reading/search (`rg`), and uploads inside E2B (`CLOUD_UPLOADS_ROOT`). |
| `services/cloud/src/gateways.ts` | External AI/SaaS gateways | `CloudGateways`: Tavily web search, Composio SaaS toolkit catalog/OAuth connect/search/execute, Gemini `gemini-3.5-flash-lite` round-robin session title generator, NVIDIA completion proxy, and AssemblyAI live streaming transcription WebSocket bridge. |
| `services/cloud/src/routes.ts` | Cloud HTTP router | `createCloudApp`: layers Cloud-specific routes (`/v1/auth/*`, `/v1/composio/oauth/connect`, `/v1/composio/connections/:id`, `/v1/gateway/chat/completions`) around shared `createOrchApp` routes. |

### `infra/cloud/`

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `infra/cloud/Caddyfile` | Reverse proxy | Terminates TLS for `api.orch.live`, enforces HSTS/security headers, disables buffering (`flush_interval -1`) on SSE routes, proxies WebSockets, and zstd/gzip compresses standard routes -> `127.0.0.1:8080`. |
| `infra/cloud/orch.service` | Systemd unit | Runs `/usr/bin/node /opt/orch/dist/main.js` as `orch` user with `Type=notify`, `WatchdogSec=60`, `TimeoutStopSec=35`, Node compile cache, memory limits (`1280M`/`1536M`), and systemd sandboxing (`ProtectSystem=strict`). |
| `infra/cloud/bootstrap-vm.sh` | VM provisioner | One-time Ubuntu 24.04 setup script installing Node 24 LTS, Caddy, `orch` service user, `/opt/orch`, and systemd/Caddy configs. |

---

## 3. GLUE BETWEEN CLOUD, HARNESS & CLIENTS

### A. Contract & Codegen Glue (`packages/protocol` — `@orch/protocol`)

Single source of truth imported by Cloud, Harness, UI, Desktop, Web, and compiled to Kotlin for Android.

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `packages/protocol/package.json` | Package manifest | Declares subpath exports (`.`, `./routes`, `./openapi`), `gen` / `gen:check` scripts (`tsx src/codegen/run.ts`). |
| `packages/protocol/tsconfig.json` | TypeScript config | Shared strict TS config (`ES2023`, Node ESM). |
| `packages/protocol/src/index.ts` | Barrel export | Re-exports `constants.ts`, `schemas.ts`, `scrub.ts`, `view.ts`. |
| `packages/protocol/src/constants.ts` | Shared constants | Limits (`MAX_ATTACHMENT_*`, `MAX_TEXT_FILE_BYTES`, `MONTHLY_BUDGET_USD`, `E2B_IDLE_PAUSE_SECS`), canonical URLs (`https://api.orch.live`, `https://orch.live`), `CLOUD_SCRATCH_WORKSPACE` / `LOCAL_SCRATCH_WORKSPACE`, file extension sets, `SKIP_DIRS`, `MODEL_CATALOG`, pricing/token helpers (`computeTurnCostUsd`, `toModelOptionDtos`). |
| `packages/protocol/src/schemas.ts` | Zod DTO schemas | Defines and exports OpenAPI-annotated Zod schemas + TS types for Auth, Sessions, Chat streaming (`UiStreamEventSchema`), Diffs, Files, Uploads, Projects, Composio, Budget, WebSocket frames (`TerminalClientFrame`, `DictationClientFrame`), and `ERROR_CODES`. |
| `packages/protocol/src/routes.ts` | OpenAPI route specs | `createRoute(...)` specs (`ALL_OPENAPI_ROUTES`) consumed directly by `@orch/core`'s `OpenAPIHono` server AND `buildOpenApiDocument()`. |
| `packages/protocol/src/openapi.ts` | OpenAPI 3.1 generator | Registers routes + WebSocket frame schemas into an OpenAPI 3.1 document. |
| `packages/protocol/src/view.ts` | View-model & stream reducer | Pure TS helpers (`applyUiStreamEvent`, `reduceSessionEntriesToView`, `parseUnifiedPatch`, `classifyViewerKind`, tool display formatting) mapping raw `pi` events into UI chat views. |
| `packages/protocol/src/scrub.ts` | Shared Sentry & secret scrubbing | `scrubSecretText`, `scrubSecretValue`, `scrubSentryUrl`, `scrubSentryEvent`, `scrubSentryBreadcrumb`, and `scrubSentryTransaction` shared across Cloud, Web, UI, and Desktop. |
| `packages/protocol/src/codegen/kotlin.ts` | Kotlin generator | Reads `buildOpenApiDocument()` + protocol constants and emits `OrchProtocol.kt` (kotlinx.serialization DTOs) & `OrchClient.kt` (Ktor API/SSE client). |
| `packages/protocol/src/codegen/run.ts` | Codegen runner | CLI for `pnpm gen:api` & `--check`, writing `packages/protocol/openapi.json` + Android `OrchProtocol.kt` / `OrchClient.kt`. *(Generated files intentionally deleted right now; run `pnpm gen:api` to regenerate.)* |

### B. TypeScript HTTP/SSE SDK Glue (`packages/api-client` — `@orch/api-client`)

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `packages/api-client/package.json` | Package manifest | Runs `openapi-typescript ../protocol/openapi.json -o src/schema.d.ts`. |
| `packages/api-client/tsconfig.json` | TypeScript config | Strict TS config extending base. |
| `packages/api-client/src/index.ts` | Typed client SDK | `createOrchClient` (`openapi-fetch` + `Bearer` token middleware + credentials), `OrchHttpError`, `streamSseJson`, `streamChatEvents`, `streamUserEvents`, `uploadBinaryFile`, `readRawFileBlob`, `downloadUploadBlob`. |
| `packages/api-client/src/schema.d.ts` | *(Generated)* | OpenAPI TypeScript `paths` types generated by `pnpm gen:api`. *(Currently deleted; regenerated via `pnpm gen:api`.)* |

### C. Client Runtime & Transport Glue

| Layer / File | What It Does |
| :--- | :--- |
| `apps/desktop/src/preload/index.ts` | **Electron ContextBridge**: receives `MessagePort` (`orch:utility-port`) from Main and posts it to `window`, exposes `window.orchDesktop` API (`auth:*`, `dialog:*`, `shell:open-external`, `connector:start-loopback`, `updater:*`, IPC event listeners). |
| `apps/ui/src/lib/runtime/types.ts` | **Runtime Interface Contract**: `AppRuntime`, `AuthRuntime`, `UpdaterRuntime`, `RuntimeAppView`. |
| `apps/ui/src/lib/runtime/web.ts` | **Web Runtime (`code.orch.live`)**: `kind: "web"`, `target: "cloud"`, `api: webSessionCloudApi` (Firebase `__session` cookie), signs in via `orch.live/signin?platform=web`, redirects Composio OAuth callbacks cleanly on web, runs cloud WS terminals. |
| `apps/ui/src/lib/runtime/desktop.ts` | **Desktop Runtime (Electron)**: `kind: "desktop"`, `target: "local"`, sets `api` to `localPortFetch` tunneling `http://orch.local/*` requests & streaming SSE bodies over `MessagePort` straight to `apps/desktop/src/utility/index.ts`; syncs Desktop OAuth tokens via `window.orchDesktop`; runs local `node-pty` terminals strictly over `MessagePort`. |
| `apps/ui/src/lib/runtime.ts` | **Runtime Selector**: branches at compile time via `__ORCH_IS_WEB__` so Rollup tree-shakes unused Web/Desktop runtimes. |
| `apps/ui/src/lib/transport.ts` | **Transport Facade**: re-exports active `api` (`runtime.api`), `attachSessionStream`, `subscribeUserEvents`, and Cloud WS dictation helpers. |
| `apps/ui/src/lib/cloudClient.ts` | **Web & WS Cloud Client**: exports cookie-authenticated `webSessionCloudApi`, `openCloudTerminal`, `openCloudDictation`, terminal/dictation WS control helpers, `newId`, and `errorMessage`. |
| `apps/ui/src/lib/events.ts` | **SSE Event Loop**: `useCloudEvents()` React hook subscribing to `/v1/events` with `Last-Event-ID` tracking and backoff/resync handling. |
| `apps/mobile/.../protocol/OrchNetwork.kt` | **Android HTTP Engine**: configures shared OkHttp connection pool, `SentryOkHttpInterceptor`, Bearer auto-refresh Ktor `HttpClient`, SSE, WebSockets, and `OrchApiException` error mapping. |
| `apps/mobile/.../data/CoreBridge.kt` | **Android Glue Service**: exposes `core.api` (`OrchClient`), streams `/v1/chat/*` and `/v1/events` as Kotlin `Flow`, handles multipart file uploads, download helpers, and bidirectional terminal + AssemblyAI dictation WebSockets. |
| `apps/mobile/.../protocol/OrchProtocol.kt` & `OrchClient.kt` | *(Generated)* Kotlin models & API client generated into `apps/mobile/.../protocol/` by `pnpm gen:api`. *(Currently deleted; run `pnpm gen:api` to regenerate.)* |

---

## 4. CLIENT APPLICATIONS

### A. `apps/ui/` — Shared React 19 Code Workspace (`code.orch.live` & Desktop Renderer)

Single UI codebase using Vite, React 19, Zustand + Immer, `@paper-design/shaders-react`, `codicon.ttf`, `Hubot Sans` + `Mona Sans`, Tailwind v4, Shiki, xterm.js, and `@sentry/react` (aliased to `@sentry/electron/renderer` when bundled for Electron).

#### Entry, Config & Build
| Path | Role | What It Does |
| :--- | :--- | :--- |
| `apps/ui/package.json` | Manifest | Scripts `dev`, `build:web`, `typecheck`, `lint`; UI deps (React, Zustand, TipTap, Shiki, `@xterm/*`, `@paper-design/shaders-react`, viewer libs). |
| `apps/ui/index.html` | HTML shell | Vite SPA entrypoint. |
| `apps/ui/src/main.tsx` | JS entrypoint | Initializes Sentry (`initSentry`), imports `codicon.css`, `fonts.css`, `global.css`, mounts `App`. |
| `apps/ui/src/App.tsx` | Root React tree | Bootstraps auth (`runtime.auth.initialize`), auto-redirects signed-out `code.orch.live` visits (`!authError`) to `orch.live/signin?platform=web`, connects `useCloudEvents()`, renders `Frame` / `SignIn` / `Integrations` / `Workspace` + `Analytics`. |
| `apps/ui/src/global.css` | Stylesheet | Tailwind CSS + Obsidian Glass design tokens (`--font: "Mona Sans"`, `--font-display: "Hubot Sans"`), animations, prose/code styles. |
| `apps/ui/src/vite-env.d.ts` | Vite TS ambient types | Declares `window.orchDesktop` and Vite client types. |
| `apps/ui/vite.shared.ts` | Shared Vite config | React + Tailwind + manual vendor chunk splitting (`shiki`, `xterm`, `pdf`, `office`, `markdown`) imported by both `apps/ui` and `apps/desktop`. |
| `apps/ui/vite.config.ts` | Web Vite config | Uses `vite.shared.ts` for `code.orch.live` builds (`dist/`). |
| `apps/ui/vercel.json` | Vercel Git deploy config | Configures Vite build (`pnpm run build:web`), `ignoreCommand: "git diff --quiet HEAD^ HEAD -- ."`, SPA rewrite, and security headers. |
| `apps/ui/tsconfig.json`, `tsconfig.node.json` | TypeScript configs | Extend `../../tsconfig.base.json`; node config targets `ES2024` for Vite files. |
| `apps/ui/public/icon.png` | App icon | Web favicon / badge asset. |
| `apps/ui/src/assets/codicon.css`, `codicon.ttf` | Icon font | Official VS Code Codicons TTF + CSS. |
| `apps/ui/src/assets/fonts.css`, `fonts/hubot-sans.woff2`, `fonts/mona-sans.woff2` | Text fonts | Variable `@font-face` declarations for `Hubot Sans` (`v1.0.1`) and `Mona Sans` (`v2.0.27`). |

#### UI State, Hooks & Utilities (`apps/ui/src/lib/`)
| Path | Role | What It Does |
| :--- | :--- | :--- |
| `apps/ui/src/lib/auth.ts` | Auth Zustand store | `useAuthStore`: tracks `status`, `user`, `error`, `signingIn`, triggers runtime Google sign-in / sign-out, resets stores cleanly on sign-out. |
| `apps/ui/src/lib/workspaces.ts` | Workspace Zustand store | `useWorkspaceStore`: manages projects strictly for `runtime.target` (Local SQLite workspaces on Desktop; Cloud workspaces on Web), scratch path (`local://scratch` / `cloud://scratch`), and warming Cloud projects on Web. |
| `apps/ui/src/lib/store.ts` | Chat Zustand store | `useChatStore`: manages sessions, pagination, live streaming messages, `applyUiStreamEvent`, prompt queuing/aborting, compaction, attachments, model/thinking selection, and budget tracking. |
| `apps/ui/src/lib/artifacts.ts` | Artifact panel store | `useArtifactsStore`: manages open right-panel tabs (`file`, `diff`, `terminal`, `docx`, `xlsx`, `pptx`, `pdf`), dirty/refreshed files, and open/close state. |
| `apps/ui/src/lib/connectors.ts` | Connectors store | `useConnectorsStore`: loads/caches Composio toolkits, starts connect OAuth flow, handles redirect callback query params, disconnects connections. |
| `apps/ui/src/lib/updater.ts` | Updater store | `useUpdaterStore`: subscribes to `runtime.updater` for Desktop auto-update status. |
| `apps/ui/src/lib/diffs.ts` | Diff cache | Caches tool diffs and fetches remote diffs from `sessionDiff` endpoint on demand. |
| `apps/ui/src/lib/files.ts` | File & attachment API | Reads workspace file index, fetches text/raw binary files, resolves `upload://` resources, uploads attachments, and handles browser attachment file picker / drag-and-drop. |
| `apps/ui/src/lib/images.ts` | Media URL cache | ObjectURL cache & loader (`useMediaObjectUrl`) for uploaded/workspace images & media. |
| `apps/ui/src/lib/shiki.ts` | Syntax highlighter | Lazy-loads `shiki/core` JS regex engine + per-language grammars (`LANG_LOADERS`). |
| `apps/ui/src/lib/pcmAudioWorklet.ts`, `pcmWorklet.processor.ts` | Voice capture | 16kHz PCM16 downsampling `AudioWorklet` for live voice dictation (`useDictation`). |
| `apps/ui/src/lib/sentryPlatform.ts` | Web Sentry initializer | Default `@sentry/react` `Sentry.init` for `apps/ui` web builds (swapped in Desktop by `electron.vite.config.ts`). |
| `apps/ui/src/lib/sentry.ts` | Telemetry helpers | `initSentry`, `captureSentryError`, `captureSentryMessage`, `addSentryBreadcrumb`, `syncSentryScopeContext` with secret scrubbing. |
| `apps/ui/src/lib/motion.ts`, `utils.ts` | Shared UI helpers | `motion/react` spring/ease transitions, user display/relative-time/budget formatters, and path/className utilities (`cn`, `getExt`, `getBasename`). |

#### UI Components (`apps/ui/src/components/`)
| Subfolder / File(s) | What They Do |
| :--- | :--- |
| `shell/`: `Frame.tsx`, `TitleBar.tsx`, `Sidebar.tsx`, `ChatHeader.tsx`, `Workspace.tsx`, `UpdateBadge.tsx`, `shellStore.ts` | Main workspace chrome: macOS/Windows title bar & traffic spacer, collapsible session sidebar, active view routing (`chat` vs `integrations`), split pane resize state, and updater status pill. |
| `chat/`: `ChatView.tsx`, `MessageList.tsx`, `Message.tsx`, `Markdown.tsx`, `InlineDiffCard.tsx` | Virtualized/scrollable message feed, reasoning & tool-call timeline accordions, inline edit diff cards, and GFM + Shiki Markdown renderer. |
| `composer/`: `Composer.tsx`, `ModelMenu.tsx`, `ThinkingMenu.tsx`, `ContextRing.tsx`, `Suggestions.tsx`, `MentionNode.tsx`, `hooks/{useComposerAttachments,useDictation,useSuggestions}.ts` | TipTap-based prompt editor with `@file` mention autocomplete, model/thinking pickers, context window ring meter, file drop/upload attachments, and WebSocket voice dictation. |
| `panel/`: `ArtifactPanel.tsx`, `Crumbs.tsx`, `FileFinder.tsx`, `FileViewer.tsx`, `SourceView.tsx`, `DiffView.tsx`, `TerminalView.tsx`, `hooks/{useFileSearch,useFileTree}.ts`, `viewers/{DocxViewer,PdfViewer,PptxViewer,XlsxViewer,ViewerToolbar}.tsx` | Slide-over right inspector: file tree/quick finder (`Cmd+P`), Shiki source viewer, unified/split diff viewer, interactive xterm.js terminal (`cloud` WS & `local` PTY), and rich PDF/DOCX/XLSX/PPTX viewers. |
| `projects/`: `AccountDialog.tsx`, `NewProjectDialog.tsx`, `ProjectMenu.tsx` | Workspace switcher dropdown, local folder picker/creator on Desktop or cloud workspace creator on Web, and account/monthly compute budget modal. |
| `screens/`: `Screen.tsx`, `SignIn.tsx`, `Integrations.tsx` | Full-window views: animated `@paper-design/shaders-react` container (`Screen`), sign-in screen (Desktop Google button / Web fallback error screen), and Composio Connectors marketplace (`Integrations`). |
| `common/`: `Attachment.tsx`, `Avatar.tsx`, `Backdrops.tsx`, `BrandIcons.tsx`, `ConnectorIcon.tsx`, `FileChip.tsx`, `FileIcon.tsx` | Reusable attachment pills, `@paper-design/shaders-react` `MeshGradient`/`GrainGradient` backdrops, brand SVGs, and `material-icon-theme` file icons. |
| `ui/`: `Button.tsx`, `Codicon.tsx`, `Dialog.tsx`, `Menu.tsx`, `Tooltip.tsx`, `TrafficSpacer.tsx`, `overlay.tsx` | Base UI primitives built on `@base-ui/react` and `codicon.ttf`. |

---

### B. `apps/desktop/` — Electron Desktop Shell

| Path | Role | What It Does |
| :--- | :--- | :--- |
| `apps/desktop/package.json` | Manifest | `electron@^39.2.7`, `electron-updater`, `@sentry/electron@^8.5.0`, `node-pty`, `chokidar`, `fix-path`, `electron-vite` build scripts. |
| `apps/desktop/electron.vite.config.ts` | Build config | Builds `main`, `preload`, `utility`, and `renderer` (`../ui` via `vite.shared.ts` + aliases `@sentryPlatform` -> `src/renderer/sentryPlatform.ts`). |
| `apps/desktop/electron-builder.yml` | Packaging config | Packages macOS (`dmg`/`zip`, `minimumSystemVersion: "15.0.0"`) and Windows (`nsis`) GitHub Releases artifacts. |
| `apps/desktop/tsconfig.json`, `.env.example` | Config & env template | TypeScript config + `SENTRY_DSN` / `CLOUD_API_URL` / `WEB_APP_URL` template. |
| `apps/desktop/src/main/index.ts` | Electron Main process | Initializes `@sentry/electron/main`, registers `orch://app` internal protocol, creates `BrowserWindow` + `MessageChannelMain` transferring `MessagePort` between renderer & `utilityProcess`, handles IPC (`dialog:*`, `shell:open-external`, `connector:start-loopback` 10m loopback), forwards utility Sentry errors, and runs `electron-updater` (including unsigned macOS ZIP `latest.yml` updater helper). |
| `apps/desktop/src/main/auth.ts` | Desktop Auth Vault | `DesktopAuthVault`: runs RFC 8252 `127.0.0.1` loopback HTTP server (10m timeout) opening `orch.live/signin?platform=desktop`, verifies state, exchanges PKCE code with Cloud -> custom token -> official Identity Toolkit / SecureToken REST endpoints, and persists encrypted tokens via Electron `safeStorage`. |
| `apps/desktop/src/preload/index.ts` | Preload bridge | Listed in Glue above (`window.orchDesktop` + `MessagePort` forwarding). |
| `apps/desktop/src/renderer/sentryPlatform.ts` | Electron Renderer Sentry | Aliased into `apps/ui` desktop builds to initialize `@sentry/electron/renderer`. |
| `apps/desktop/src/utility/index.ts` | Local Harness Worker | Listed in Harness above (runs local `OrchHost` + `node:sqlite` + `node-pty` in `utilityProcess`). |
| `apps/desktop/resources/*` | App icons | `icon.icns`, `icon.ico`, `icon.png`, `32x32.png`. |

---

### C. `apps/mobile/` — Native Android Client (Kotlin + Jetpack Compose)

Targets `minSdk = 31` (Android 12+), Material 3 mechanics (`Surface`, `IconButton`, `MaterialTheme.colorScheme`) layered under **Obsidian Glass** styling (`OrchGlass` + `haze`), `AuthTabIntent`, `Firebase Auth`, `Room`/`DataStore`, `Coil 3`, `Sentry`, and `codicon.ttf` + `Hubot Sans` + `Mona Sans`.

#### Build & Manifest
| Path | Role | What It Does |
| :--- | :--- | :--- |
| `apps/mobile/settings.gradle.kts` | Gradle settings | Root module setup (`:app`). |
| `apps/mobile/gradle.properties` | JVM / Gradle tuning | `Xmx6g`/`Xmx4g`, Gradle configuration cache + parallel execution. |
| `apps/mobile/gradle/libs.versions.toml` | Version catalog | Pins Compose, Material 3, Firebase BOM (`35.3.0`), Ktor 3, OkHttp, `androidx.browser` (`AuthTabIntent`), `sentry-bom:8.66.0`, `haze:2.1.0`, ConnectBot terminal, Coil 3. |
| `apps/mobile/gradle/wrapper/gradle-wrapper.properties` | Gradle wrapper | Pins Gradle distribution version. |
| `apps/mobile/app/build.gradle.kts` | App build script | Configures `com.orch.app` (`minSdk = 31`), `BuildConfig` URLs (`CLOUD_API_URL`, `ORCH_WEB_BASE_URL`), `SENTRY_DSN`, Firebase credentials, R8 release rules, signing config. |
| `apps/mobile/app/proguard-rules.pro` | R8 / ProGuard rules | Keep rules for `kotlinx.serialization`, Ktor, Sentry, Firebase. |
| `apps/mobile/app/src/main/AndroidManifest.xml` | App manifest | Permissions (`INTERNET`, `RECORD_AUDIO`, `REQUEST_INSTALL_PACKAGES`), `FileProvider`, `singleTask` `MainActivity` (pure `AuthTabIntent` — no custom schemes or App Link filters). |

#### Kotlin App Code (`apps/mobile/app/src/main/java/com/orch/app/`)
| File | Role | What It Does |
| :--- | :--- | :--- |
| `OrchApplication.kt` | Application subclass | Initializes Firebase App, `SentryAndroid` (`SENTRY_DSN`, secret scrubbers), `AppPreferences`, `AuthManager`, `CoreBridge`, and Coil `ImageLoader`. |
| `MainActivity.kt` | Single Activity | Edge-to-edge Compose host, registers `AuthTabIntent` launchers (`authTabLauncher` for sign-in, `connectorTabLauncher` for Composio OAuth) and passes intent callbacks to `OrchApp`. |
| `data/AuthManager.kt` | Auth state & PKCE | Uses Firebase Auth Android SDK, stores PKCE verifier in `AppPreferences` DataStore, parses `https://orch.live/auth/android-callback`, exchanges PKCE code via `authExchange`, signs in with custom token (`signInWithCustomToken`), refreshes profile via `authMe()`, manages token cache & sign-out. |
| `data/Preferences.kt` | Preferences DataStore | Persists selected model, thinking level, active workspace/project, and pending PKCE auth state cleanly in Jetpack DataStore. |
| `data/CoreBridge.kt` | *(Glue)* API/SSE/WS bridge | Owns `OrchClient` (`core.api`), SSE Flows, multipart uploads, binary reads, and terminal + dictation WebSockets. |
| `data/ArtifactLoader.kt` | File & attachment cache | Downloads/caches remote workspace files & uploads locally for quick preview, diff viewing, and sharing. |
| `data/OrchSentry.kt` | Telemetry helper | Wraps `Sentry.captureException` / breadcrumbs, skips expected cancellations and benign HTTP status noise. |
| `protocol/OrchNetwork.kt` | *(Glue)* OkHttp & Ktor setup | Shared `OkHttpClient`, Sentry OkHttp event listener/interceptor, Ktor bearer refresh, SSE & WebSocket plugins, error mappers. |
| `terminal/SandboxTerminal.kt` | Terminal backend | ConnectBot `TerminalEmulator` controller wired to Cloud E2B `/v1/terminal/ws` WebSocket with Ctrl/Alt/Shift soft-key modifier state. |
| `voice/VoicePromptRecorder.kt` | Mic audio recorder | Captures 16kHz PCM16 mono mic audio via `AudioRecord` and streams frames to `CoreBridge` dictation WebSocket. |
| `chat/ChatRows.kt` | Chat UI list models | Immutable Compose list row models (`UserRow`, `WorkRow`, `QueuedRow`, `EarlierRow`) transforming `ChatMessageViewDto` cleanly for `LazyColumn`. |
| `ui/OrchViewModel.kt` | Top-level state coordinator | Coordinates auth gate, `bootstrap` & `budget`, project switching, child ViewModels, and Composio OAuth callback dispatch (`onOAuthRedirect`). |
| `ui/SessionsViewModel.kt` | Sessions VM | Manages session list, pagination, creation, deletion, and active session selection. |
| `ui/WorkspaceViewModel.kt` | Workspace VM | Manages projects, workspace file listings/search, opening files/diffs/terminals, and local attachment prep. |
| `ui/ChatStreamViewModel.kt` | Chat streaming VM | Handles prompt send, SSE chat stream consumption, reconnect/replay (`Last-Event-ID`), abort, compact, and voice dictation state. |
| `ui/ChatStreamReducer.kt` | Stream state helpers | Pure state transitions appending live SSE deltas into `ChatMessageViewDto` & `ChatRow` lists. |
| `ui/ChatAttachmentUploader.kt` | Attachment pipeline | Reads Android `ContentResolver` URIs, enforces limits, downscales/uploads attachments to active workspace. |
| `ui/ConnectorsViewModel.kt` | Connectors VM | Lists Composio toolkits (`core.api.composioToolkits()`), launches `AuthTabIntent` OAuth (`callbackUrl = .../oauth/composio`), completes/disconnects connections. |
| `ui/OrchApp.kt` | Main UI scaffold | Hosts Auth screen vs Workspace Drawer + Chat/Composer + TopBar + Update Banner + overlay hosts. |
| `ui/OrchAppHosts.kt` | Navigation & modal hosts | Extracted Compose hosts (`Sheet`, `DrawerHost`, `ChatPaneHost`, `DockedInspectorHost`, `SheetsHost`, `ArtifactModalHost`, `ConnectorsOverlayHost`, `ConnectorsOverlay`). |
| `ui/SessionsDrawer.kt` | Navigation drawer | Workspace selector, New Project button, session history list, monthly compute budget pill, Connectors & Account triggers. |
| `ui/auth/AuthScreen.kt` | Sign-in UI | Launches `orch.live/signin?platform=android` inside `AuthTabIntent`. |
| `ui/chat/ChatScreen.kt` | Chat pane | `LazyColumn` message stream + floating frosted glass top bar + scroll-to-bottom pill + empty state prompts. |
| `ui/chat/MessageRows.kt` | Message renderers | Renders user prompts, assistant markdown/code blocks, collapsible thinking/tool accordions, inline diff cards, and queued messages. |
| `ui/chat/ChatMarkdown.kt` | Markdown renderer | Parses Markdown into styled `Hubot Sans` headings, `Mona Sans` prose, code fences, tables, and clickable links. |
| `ui/chat/Composer.kt` | Mobile prompt bar | Glass composer dock with attachment strip, mic dictation waveform toggle, model/thinking selector pills, and send/stop morphing FAB. |
| `ui/connectors/ConnectorsScreen.kt` | Integrations UI | Searchable Composio SaaS connector grid/list with category chips and connect/disconnect toggles. |
| `ui/sheets/Sheets.kt`, `AttachmentSheet.kt`, `NewProjectSheet.kt`, `TerminalSheet.kt` | Bottom sheets | Account/Budget sheet, Model/Thinking picker sheet, Attachment/Gallery picker sheet, New Project sheet, Interactive ConnectBot Terminal sheet. |
| `ui/components/OrchComponents.kt`, `ArtifactBottomSheet.kt`, `DiffViewer.kt` | Reusable M3 components | `OrchCopyButton` (M3 `IconButton`), `OrchSelectableRow` (M3 `Surface`), file/PDF/image artifact inspector bottom sheet, unified/syntax-tinted diff viewer. |
| `ui/icons/Codicons.kt`, `FileIcon.kt` | Icons | Codicon character glyph map (`R.font.codicon`) and SVG `material-icon-theme` file icons loaded via Coil from `assets/symbols/*`. |
| `ui/theme/Color.kt`, `Type.kt`, `Theme.kt`, `OrchGlass.kt` | Material 3 + Obsidian Glass theme | Deep obsidian surface palette, `OrchExtendedColors` (`OrchTheme.colors`), `HubotSansFontFamily` + `MonaSansFontFamily` typography scale, and Haze-backed glass surfaces/borders. |
| `update/AppUpdater.kt`, `UpdateViewModel.kt`, `UpdateDialog.kt`, `UpdateInstallReceiver.kt` | In-app APK updater | Checks GitHub `android-latest/app-latest.json` directly via OkHttp, downloads APK with SHA-256 verification, and triggers Android `PackageInstaller` session + broadcast receiver. |

#### Android Resources (`apps/mobile/app/src/main/res/` & `assets/`)
- `res/font/`: `codicon.ttf`, `hubot_sans.ttf`, `mona_sans.ttf`
- `res/drawable*`, `res/mipmap*`, `res/values/{colors,strings,themes}.xml`, `res/xml/file_paths.xml`: launcher icons, splash/status colors, `FileProvider` paths
- `assets/symbols/*.svg`: `material-icon-theme` SVG file & folder icons

---

### D. `apps/web/` — Next.js 16 Marketing Site & Single Auth UI (`orch.live`)

Uses `Outfit` font + `lucide-react`, Next.js App Router, Tailwind v4, shadcn/Radix UI primitives, `@sentry/nextjs@^11.27.0`, and Firebase Web SDK. Deployed on Vercel.

| Subfolder / File(s) | Role | What It Does |
| :--- | :--- | :--- |
| `package.json`, `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, `components.json`, `vercel.json` | App & Vercel config | Configures `@sentry/nextjs` (`withSentryConfig`), `Outfit` / Next build, strict CSP/security headers (`baseSecurityHeaders`), and Vercel Git deploy ignore rules. |
| `instrumentation.ts`, `instrumentation-client.ts`, `sentry.server.config.ts`, `sentry.edge.config.ts`, `lib/sentry.ts` | Sentry (`@sentry/nextjs`) | Standard Next.js server/edge/client Sentry initialization & error helpers. |
| `app/layout.tsx`, `globals.css`, `error.tsx`, `global-error.tsx`, `not-found.tsx` | App Router shell | `Outfit` Google Font, `ThemeProvider`, global error boundaries reporting to Sentry. |
| `app/page.tsx`, `about/page.tsx`, `orch-code/page.tsx`, `mobile/page.tsx`, `privacy/page.tsx`, `terms/page.tsx`, `cookies/page.tsx`, `security/page.tsx` | Marketing & legal pages | Product landing pages showcasing Orch Code (`code.orch.live`, desktop) and Orch Mobile (`apps/mobile`). |
| `app/signin/page.tsx`, `components/signin-client.tsx`, `lib/firebase.ts`, `lib/countries.ts`, `components/ui/phone-input.tsx` | **Single Auth Hub** | Unified sign-in page for Web (`__session` cookie -> `code.orch.live`), Desktop (`127.0.0.1` loopback PKCE handoff -> custom token), and Android (`https://orch.live/auth/android-callback` PKCE handoff via `AuthTabIntent`). Supports Google OAuth + Firebase Phone OTP verification. |
| `app/manifest.ts`, `robots.ts`, `sitemap.ts` | SEO & PWA | Dynamic web manifest, `robots.txt`, and `sitemap.xml`. |
| `public/.well-known/assetlinks.json` | Android App Links trust | Verifies `com.orch.app` SHA-256 signing certificate for `AuthTabIntent` & verified web links on `orch.live`. |
| `public/.well-known/security.txt`, `public/{images,connectors,*.png,favicon.ico}` | Static assets | Marketing screenshots, connector SVG logos, site icons. |
| `components/*`, `lib/{content,seo}.ts` | Marketing UI | Header, footer, theme toggle, hero/feature showcase blocks, shadcn `components/ui/*`. |

---

## 5. CI/CD & ROOT WORKSPACE CONFIG

### `.github/workflows/`

Uses native GitHub Actions caching (`setup-node@v4` `cache: "pnpm"`, `setup-gradle@v6`, `actions/cache@v5` for Electron caches).

| Path | Trigger | What It Does |
| :--- | :--- | :--- |
| `.github/workflows/cloud-build.yml` | `workflow_dispatch` | Builds single-bundle `@orch/cloud` (`dist/`) and deploys `orch.service` + `Caddyfile` to the Cloud VM (`api.orch.live`) with healthcheck/rollback. |
| `.github/workflows/app-release.yml` | `workflow_dispatch` | Builds & signs `arm64-v8a` Android release APK (`Orch.apk` + `app-latest.json`) and publishes both `app-v<version>` and rolling `android-latest` GitHub Releases. |
| `.github/workflows/code-release.yml` | `workflow_dispatch` | Builds macOS (`arm64` & `x64` DMGs) and Windows (`Orch-Windows-Setup.exe` + `latest.yml`) Electron installers and publishes GitHub Release `code-v<version>`. |

### Monorepo Root

| Path | What It Does |
| :--- | :--- |
| `package.json` | Root workspace scripts (`dev`, `build`, `typecheck`, `lint`, `gen:api`, `gen:check`) via Turborepo and `pnpm@10.34.10` / Node 24. |
| `pnpm-workspace.yaml` | Defines workspace packages (`apps/ui`, `apps/web`, `apps/desktop`, `packages/*`, `services/*`), `allowBuilds`, and React 19 / TS overrides. |
| `pnpm-lock.yaml` | Lockfile *(needs `pnpm install` online to sync recent `@sentry/nextjs`, `@sentry/electron`, and `typebox` updates)*. |
| `turbo.json` | Task dependency graph (`build`, `build:web`, `typecheck`, `lint`, `dev`). |
| `tsconfig.base.json` | Shared strict TypeScript compiler baseline inherited across packages & apps. |
| `.nvmrc` | Pins Node `24`. |
| `.gitignore` | Ignores `node_modules`, build outputs, local `.env*` secrets, APKs, and local DBs (keeps `.env.example` tracked). |

---

## 6. API KEYS & ENVIRONMENT VARIABLES

One unified `SENTRY_DSN` secret is shared across `services/cloud`, `apps/web`, `apps/ui`, `apps/desktop`, and `apps/mobile`.

### Cloud VM (`/etc/orch.env` -> `services/cloud`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `NVIDIA_API_KEY` | Yes | `services/cloud/src/config.ts` | NVIDIA NIM API key for chat/reasoning models in `OrchHost` |
| `GEMINI_API_KEYS` | Yes | `services/cloud/src/config.ts` | Comma-separated Gemini API keys (`gemini-3.5-flash-lite` round-robin title generation) |
| `TAVILY_API_KEY` | Yes | `services/cloud/src/config.ts` | Tavily web search tool gateway |
| `ASSEMBLYAI_API_KEY` | Yes | `services/cloud/src/config.ts` | AssemblyAI live streaming dictation WebSocket proxy |
| `E2B_API_KEY` | Yes | `services/cloud/src/config.ts` | E2B remote sandbox creation/resume/pause |
| `COMPOSIO_API_KEY` | Yes | `services/cloud/src/config.ts` | Composio SaaS toolkits & OAuth broker |
| `DATABASE_URL` | Yes | `services/cloud/src/config.ts` | PostgreSQL connection URL |
| `VERTEX_PROJECT_ID` | Yes | `services/cloud/src/config.ts`, `auth.ts` | Firebase/GCP project ID for `firebase-admin` (uses GCP ADC) & phone hash salt |
| `WS_TICKET_SECRET` removed | No | — | Direct WebSocket upgrade auth (`__session` cookie, `Authorization: Bearer`, or `orch-bearer` subprotocol) replaced WS tickets |
| `SENTRY_DSN` | Yes | `services/cloud/src/config.ts`, `instrument.ts` | Unified Sentry DSN for `@sentry/node` |
| `PORT`, `E2B_TEMPLATE_ID`, `MAX_SANDBOX_LEASES_PER_USER`, `MAX_SANDBOX_LEASES_TOTAL`, `LOG_LEVEL`, `ORCH_RELEASE` | No | `services/cloud/src/config.ts`, `main.ts`, `instrument.ts` | Runtime overrides (defaults: `8080`, `base`, `4`, `32`, `info`, `1.1.0`; `MONTHLY_BUDGET_USD` and `E2B_IDLE_PAUSE_SECS` come directly from `@orch/protocol`) |

### Web (`apps/web` — Vercel Env Vars for `orch.live`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Yes | `apps/web/lib/firebase.ts` | Firebase Web SDK API key (public client key) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Yes | `apps/web/lib/firebase.ts`, `next.config.ts` | Firebase auth domain / `/__/auth` rewrite host |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Yes | `apps/web/lib/firebase.ts`, `next.config.ts` | Firebase project ID |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Yes | `apps/web/lib/firebase.ts` | Firebase Web app ID |
| `SENTRY_DSN` (or `NEXT_PUBLIC_SENTRY_DSN`) | Recommended | `apps/web/next.config.ts`, `lib/sentry.ts` | Unified Sentry DSN (`next.config.ts` forwards `SENTRY_DSN` -> `NEXT_PUBLIC_SENTRY_DSN`) |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | No | `apps/web/next.config.ts` | Optional Vercel build-time Sentry sourcemap upload |

### Shared UI (`apps/ui` — Vercel Env Vars for `code.orch.live`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `SENTRY_DSN` | Recommended | `apps/ui/src/lib/sentry.ts`, `vite.shared.ts` | Unified Sentry DSN exposed via `RENDERER_ENV_PREFIX` |

### Desktop Electron (`apps/desktop` — GitHub Secrets -> `.github/workflows/code-release.yml`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `FIREBASE_API_KEY` | Yes | `apps/desktop/electron.vite.config.ts`, `src/main/auth.ts` | Firebase API key used by Desktop Identity Toolkit / SecureToken REST auth (shared with Mobile) |
| `SENTRY_DSN` | Recommended | `apps/desktop/electron.vite.config.ts`, `src/main/index.ts`, `apps/ui/src/lib/sentry.ts` | Unified Sentry DSN for Electron Main + Renderer |
| `GH_TOKEN` | Workflow | `.github/workflows/code-release.yml` | Set to `${{ secrets.GITHUB_TOKEN }}` |

### Android Mobile (`apps/mobile` — GitHub Secrets -> `.github/workflows/app-release.yml`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `FIREBASE_API_KEY` | Yes | `apps/mobile/app/build.gradle.kts` | Baked into `BuildConfig.FIREBASE_API_KEY` |
| `FIREBASE_PROJECT_ID` | Yes | `apps/mobile/app/build.gradle.kts` | Baked into `BuildConfig.FIREBASE_PROJECT_ID` |
| `FIREBASE_APP_ID` | Yes | `apps/mobile/app/build.gradle.kts` | Baked into `BuildConfig.FIREBASE_APP_ID` |
| `SENTRY_DSN` | Yes | `apps/mobile/app/build.gradle.kts` | Baked into `BuildConfig.SENTRY_DSN` |
| `RELEASE_KEYSTORE_BASE64`, `RELEASE_KEYSTORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD` | Release | `.github/workflows/app-release.yml`, `build.gradle.kts` (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) | Android release APK keystore & signing credentials |
| `VERSION_CODE`, `VERSION_NAME`, `GH_TOKEN` | Workflow | `.github/workflows/app-release.yml`, `build.gradle.kts` | Computed release version and `${{ secrets.GITHUB_TOKEN }}` |

### Cloud Deploy CI (`.github/workflows/cloud-build.yml`)

| Variable | Required | Where Read | Purpose |
| :--- | :--- | :--- | :--- |
| `VM_HOST` | Yes | `.github/workflows/cloud-build.yml` | Cloud VM hostname / IP |
| `VM_USER` | Yes | `.github/workflows/cloud-build.yml` | SSH deploy user |
| `VM_SSH_KEY` | Yes | `.github/workflows/cloud-build.yml` | SSH private key for VM deploy |

---

## Pending Generated Files (`pnpm gen:api`)

`packages/protocol/openapi.json`, `packages/api-client/src/schema.d.ts`, `apps/mobile/app/src/main/java/com/orch/app/protocol/OrchProtocol.kt`, and `apps/mobile/app/src/main/java/com/orch/app/protocol/OrchClient.kt` are deleted and will be regenerated when you run `pnpm gen:api`.
