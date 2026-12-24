# Orch Android · Material 3 Expressive migration plan

**Scope** — Existing experiences in `apps/mobile` only. This is a source review and implementation plan. No builds, compilation, tests, device runs or profiling were performed. The code establishes the control flow and repeated work below. It cannot establish how often a user sees a glitch, the cost in milliseconds or the cause of every dropped frame.

**Recommendation** — Keep the existing Expressive theme, remove the competing styling and interaction rules, and make Runs → Search → Chat the first complete migration. That path exercises navigation, lists, focus, the keyboard, streaming and Back. It will expose gaps in the shared components before the remaining screens adopt them.

Preserve the orange brand, warm surfaces, Hubot Sans, Mona Sans, Monaspace, rounded symbols, System/Light/Dark modes and dark terminal. Preserve destinations, actions, data formats, user choices, destructive confirmations and the distinction between a modal tool and a docked inspector. No new product features, parallel design system, compatibility switch or backend changes.

## 1. What the source establishes

Kotlin paths below are relative to [com.orch.app](app/src/main/java/com/orch/app/). Line numbers refer to the source at review time.

### Correctness and immediate interaction

P0 marks cases that can block recovery, display the wrong content or target the wrong workspace. P1 marks interaction and feedback problems. These are proposed implementation priorities. Production frequency is unknown.

| Priority | Current path | Change and completion condition |
| --- | --- | --- |
| P0 | [Thread load failure](app/src/main/java/com/orch/app/ui/ChatStreamController.kt#L277) sets `loadFailed` and `errorMessage`. [Row projection](app/src/main/java/com/orch/app/chat/ChatRows.kt#L204) turns a nonblank error into a row. [MessageList](app/src/main/java/com/orch/app/ui/chat/ChatScreen.kt#L462) renders the retry screen only when rows are empty. | Separate initial load failure, refresh failure with history, and run/send errors. An initial failure always reaches **Try again**. A failed refresh retains history and offers retry. Run errors remain inline. |
| P0 | [File search](app/src/main/java/com/orch/app/data/CoreBridge.kt#L658) admits several line matches for one path. [FilesPanelContent](app/src/main/java/com/orch/app/ui/sheets/Sheets.kt#L250) keys them only by path and renders the same name/path with the same open action. | Project one result per file for this file-opening UI. Preserve first-match order and the original open path. Keep content matching in the data layer. No duplicate lazy keys or indistinguishable rows. |
| P0 | [Files](app/src/main/java/com/orch/app/ui/sheets/Sheets.kt#L143) owns query and debounce separately from [browseFiles](app/src/main/java/com/orch/app/ui/WorkspaceController.kt#L306). While search is in flight, the previous tree's `loadedKey` can survive. Clearing the query can skip the new browse. Breadcrumbs request an empty query without clearing the field. | Use one workspace, directory and query identity for requests and visible results. A changed intent cancels prior work immediately. A pending result can never replace a newer tree or search. Breadcrumbs clear the query in the same action. |
| P0 | [Explicit workspace tools](app/src/main/java/com/orch/app/ui/OrchAppHosts.kt#L337) use the chat workspace whenever an entry lookup misses. [Mention search](app/src/main/java/com/orch/app/ui/chat/Composer.kt#L207) lacks workspace identity in its effect keys and leaves old suggestions selectable while the new query waits. | Distinguish a chat target from an explicit workspace. Resolve that exact workspace, show its loading or unavailable state, and close an invalid target. Never open another workspace's shell or insert a stale suggestion. |
| P0 | [PDF pages](app/src/main/java/com/orch/app/ui/components/ArtifactSheet.kt#L519) use `null` for both first load and render failure. The same branch shows the loader indefinitely on failure. | Model page loading, ready and failed separately. Reuse the existing failure notice and download action. Keep cancellation distinct from failure. |
| P1 | [Runs](app/src/main/java/com/orch/app/ui/runs/RunsScreen.kt#L101) can show “No runs yet” before initial sync. [Sessions](app/src/main/java/com/orch/app/ui/SessionsController.kt#L84) and [workspaces](app/src/main/java/com/orch/app/ui/WorkspaceController.kt#L126) flag refresh failures only when the respective list is empty. | Track initial sync and refresh separately for each collection. Only a successful empty result earns an empty state. Keep existing content through refresh and show its retry notice when refresh fails. |
| P1 | [Search](app/src/main/java/com/orch/app/ui/runs/SearchScreen.kt#L68) and [composer launch](app/src/main/java/com/orch/app/ui/chat/Composer.kt#L283) both wait 220 ms before focus. Insert, New workspace and Terminal wait a frame. The [route transition](app/src/main/java/com/orch/app/ui/OrchApp.kt#L314) uses a 220 ms slide. | Request focus once when the destination is active, the field is attached and enabled, and any covering modal has released focus. Cancel obsolete requests on Back, tab or conversation change. The transition duration never gates input. |

### Design and layout

- [Theme.kt](app/src/main/java/com/orch/app/ui/theme/Theme.kt#L164) already installs `MaterialExpressiveTheme`, `MotionScheme.expressive()`, brand typography and shapes. [Color.kt](app/src/main/java/com/orch/app/ui/theme/Color.kt#L19) exposes a second set of names for many Material roles. Screens mix both. The extra palette also supplies a dark default outside the provider.
- [OrchComponents.kt](app/src/main/java/com/orch/app/ui/components/OrchComponents.kt#L129) has 1,254 lines covering URI handling, formatting, shape calculations, controls, screen layout, sheets and feedback. The primary issue is how much styling every caller still owns. Five button styles all route through `Button`. Callers can choose arbitrary heights, colors, corner positions and minimum target behavior.
- [OrchListScaffold](app/src/main/java/com/orch/app/ui/components/OrchComponents.kt#L245) overlays the bar and calculates status-bar height plus 60 dp. [Chat](app/src/main/java/com/orch/app/ui/chat/ChatScreen.kt#L155) repeats that calculation. Artifact and Terminal each build a separate bar. Home fixes the navigation bar to 56 dp and hides it for the keyboard only on Connectors. These rules can disagree as constraints change.
- [Compose navigation](app/src/main/java/com/orch/app/ui/OrchApp.kt#L123) infers a destination from independent flags. A sheet enum, local visibility flags, independent artifact state and the root update sheet all control presentation. Account can compose a second sheet for sign-out. [The dock](app/src/main/java/com/orch/app/ui/OrchAppHosts.kt#L377) writes `lastPanel` during composition, yet outgoing content still reads live data that may already be cleared.
- [Composer](app/src/main/java/com/orch/app/ui/chat/Composer.kt#L322) puts suggestions, task progress, every pending interaction and the editor into one column. The message list takes the remaining height. Multiple questions, a long command and the keyboard can compete with the editor for space. Local height caps on individual panels do not bound their combined height.

### Contrast from the declared colors

These are calculated sRGB ratios for solid source colors using the [relative luminance formula](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). They do not measure a rendered screen. Use [Android's accessibility guidance](https://developer.android.com/guide/topics/ui/accessibility/apps) for text size and contrast. Target at least 4.5 to 1 for ordinary small text.

| Current use | Light | Dark | Decision |
| --- | ---: | ---: | --- |
| Tertiary text on background, including timestamps | 2.80 | 4.17 | Use a readable secondary role for useful metadata. |
| Tertiary text on container, including search placeholders | 2.50 | 3.83 | Use the field's readable placeholder role. The existing light secondary on container is 5.07. |
| On-accent text on the primary button | 3.67 | 5.55 | Correct the light action pair together. Keep the recognizable orange for brand accents. |

## 2. The shared system

Keep the single Android app module and existing `ui/theme` and `ui/components` packages. The [version catalog](gradle/libs.versions.toml) declares Compose BOM `2026.11.01`. Its [published dependency list](https://mvnrepository.com/artifact/androidx.compose/compose-bom/2026.11.01) lists Material 3 `1.5.0`. Local dependency resolution was outside this review. Use the [Material 3 release notes](https://developer.android.com/jetpack/androidx/releases/compose-material3#1.5.0) and API signatures for that line. No upgrade is planned.

| Owner | Responsibility | Remove during migration |
| --- | --- | --- |
| `ui/theme` | One light/dark `ColorScheme`, Material type scale, shapes and motion. Keep small named extensions for success, code syntax, file identity and terminal rendering. Reconcile the XML splash and system-bar appearance with the selected mode. | Duplicate background, text, action, inverse and error aliases. Silent dark theme defaults. Repeated font-size and line-height overrides for the same purpose. |
| Shared layout | Own gutters, readable width, bar slots, dock spacing and input clearance. Derive spacing from repeated uses. Keep geometry specific to drawing or file rendering local. | Repeated `ContentMaxWidth + 20.dp`, hard-coded top padding, negative alignment offsets and per-screen keyboard rules. |
| Shared controls | Choose Material controls by action, emphasis and selection. Expose label, state, action and slots. Use a wrapper only where Orch adds a repeated behavior or design decision. | Free-form style arguments, hand-computed press radii, repeated menu surfaces, hard-coded disabled alpha and per-screen hit-target overrides. |
| Presentation state | The app shell owns navigation, modal priority, Back and active notice placement. Each feature owns its content and commands. A conversation owns its draft and follow state. | Independent flags for the same destination, sheet stacks from unrelated hosts, stale input commands and the outgoing-panel workaround. |
| Feature rendering | Keep the composer editor, waveform, activity timeline, Markdown, syntax highlighting, PDF pages and terminal emulator specialized. Give them shared bars, actions, semantics, states and typography. | Feature-specific copies of standard controls. Keep essential renderer limits and file type handling. |

### Material component choices

| Existing surfaces | Shared implementation |
| --- | --- |
| Auth, update, confirmations, connect, send, copy and quick keys | Use the corresponding filled, tonal, text, icon and toggle button APIs. Centralize loading, disabled and destructive states. Preserve a stable action footprint during progress. Use Material press shapes and size defaults. |
| Workspace actions, model/effort, effort choices, Markdown mode, approval | Distinguish independent actions from single selection. Use [connected button defaults](https://developer.android.com/reference/kotlin/androidx/compose/material3/ButtonGroupDefaults), single-choice semantics and the native split-button pattern for approval. Keep **Deny**, **Allow once** and the two broader grants distinct. Reflow long actions before labels become ambiguous. |
| Runs, workspaces, connectors, files, account, model, appearance and picker | Use interactive `ListItem` for actions, [SegmentedListItem](https://developer.android.com/reference/kotlin/androidx/compose/material3/SegmentedListItem.composable) for groups, and native selection for radio rows. Compute position from visible siblings. “New workspace” remains an action. Remove per-row clipping and manually assigned corner radii. |
| Filters, workspace chooser, breadcrumbs and attachments | Reserve `FilterChip` for filtering. Use an action chip for opening a picker, action semantics for breadcrumb navigation and removable input chips for files. Preserve image previews. |
| Search, repository URL, new workspace and free-text answers | Share state-based `TextField` styling through [TextFieldDefaults](https://developer.android.com/reference/kotlin/androidx/compose/material3/TextFieldDefaults). Use rounded tonal fields with distinguishable focused, disabled and error states. Retire the [blanket transparent indicators](app/src/main/java/com/orch/app/ui/components/OrchComponents.kt#L924). Keep keyboard types, validation and submit actions. Allow the default keyboard action when no handler is provided. Keep one stable editor for the composer. |
| Menus, indicators and feedback | Share menu defaults across workspace, model and approval. Give effort items selection semantics. Retain `LoadingIndicator`, wavy progress and determinate rings. Separate task completion from context warning thresholds. Scope experimental opt-ins to the components requiring them. Use a single visible snackbar host and persistent inline failures where retry is required. |

Reserve a full 48 dp touch area in both dimensions even for small glyphs. In particular, remove the 24/32 dp attachment opt-outs and the 44 dp group constraint. Compose can expand a small hit area automatically, so visual size alone does not establish the effective target. Leave enough space to avoid overlap. Use [Compose accessibility defaults](https://developer.android.com/develop/ui/compose/accessibility/api-defaults) for roles and selected state. Give swipe deletion an equivalent accessibility action through the same confirmation. Move repeated action and state labels into Android string resources as their controls migrate.

## 3. Implementation order

Each step replaces the relevant path in place. Move all callers of a changed contract and delete its obsolete implementation in the same change. Keep a single source of state throughout.

### Step 1 · Correct misleading states and wrong targets

Address the P0 paths in section 1 first. Separate request failure from timeline content in `ChatStreamReducer.kt` and `ChatStreamController.kt`. Derive loading, empty, ready, refresh and failure views in each feature from the actual request state. Reuse the existing loader, notice and retry components. Apply the initial sync distinction to Runs, Workspaces, workspace detail and Search.

For Files and mentions, scope pending work and results to the requested workspace. Include directory and query for Files, and conversation plus active token for mentions. Keep displayed results only while they belong to the current request. Reject stale results at publication and selection. Carry the conversation key through attachment picking, asynchronous metadata lookup and microphone permission results as well.

**Done when** every request has a defined visible outcome, the existing retry actions are reachable, and a late result cannot change the active workspace or another run's draft.

### Step 2 · Establish the theme and controls

Resolve the color pairs first, including secondary text, disabled versus active metadata, buttons, selected states, links, code and success. Let Material roles propagate through `LocalContentColor`. Preserve the terminal's scoped dark surface without leaking it to the surrounding app. Give display, body, tabular metadata and code styles a clear owner in `Type.kt`.

Split `OrchComponents.kt` by responsibility as its callers move. Keep screen layout, controls, fields, rows, sheets and feedback separately readable. Move formatting and external URI handling out of the component file without changing allowed schemes. Centralize shared control behavior from section 2. Replace manual connected shapes in Workspace and Composer, and repeated menu styling in those screens and Approval.

**Done when** changing a role at the theme or shared component updates all uses of that role. A feature supplies content, meaning and action handlers without rebuilding its own pressed, loading and disabled styles.

### Step 3 · Migrate Runs → Search → Chat through one shell

1. Give the active screen a measured Material `Scaffold` with top, content, bottom and snackbar slots. Pass measured padding into lazy content and empty states. Keep the existing visual hierarchy, including the lower launcher and search placement. Remove the duplicate height arithmetic and gradient used to cover scrolling content.
2. Assign each edge once per window using [Compose inset consumption](https://developer.android.com/develop/ui/compose/system/insets-ui). The top bar handles the status bar, the screen protects horizontal cutouts, and the active bottom region handles navigation bars and keyboard. A modal window owns its own insets. Use one keyboard rule for the Workspaces and Connectors text fields. Keep the active field visible without a second tab-bar resize animation.
3. Replace independent route flags with explicit saveable destination history. Preserve the selected tab, per-tab scroll, search query, workspace identity and the originating screen on Back. Scope Chat to the existing conversation key, including notification opens. Record only restorable identifiers. Resolve restored content before enabling its actions.
4. Use the theme's [spatial motion](https://developer.android.com/reference/kotlin/androidx/compose/material3/MotionScheme) for bounds, position and scale, and effects motion for alpha and color. Remove the six hard-coded route, tab and inspector tweens. Drive predictive Back and commit from one transition. Cancellation restores the current destination and focus. Avoid resetting progress and replaying an unrelated slide.
5. Replace the [route, tab and sheet effect](app/src/main/java/com/orch/app/ui/OrchApp.kt#L246) that clears focus outside Chat and Search with [destination-owned focus requests](https://developer.android.com/develop/ui/compose/touch-input/focus/request-focus). Scope Type, Attach, Dictate and Insert to their launch destination. Consume each once. Returning to a restored search or dismissing a tool must respect the user's last focus choice.

**Done when** this flow has one inset calculation per edge, one active Back owner, no duration-dependent focus and one visible destination for notices, including Search.

### Step 4 · Make overlays and adaptive tools deterministic

- Give `OrchApp.kt` and `OrchAppHosts.kt` one presentation model with a destination, an optional inspector and a current modal. Include confirmations, usage, the Runs filter and the root update sheet in the priority rules. Keep form data with its feature. A required installing state retains its dismiss guard. Preserve the prior account content when sign-out confirmation is cancelled.
- Route close buttons, outside taps, gestures and Back through the same dismissal lifecycle. For programmatic close, remove a [modal sheet](https://developer.android.com/develop/ui/compose/components/bottom-sheets) after it hides. For related content changes, replace content in the existing host. Dispatch each action exactly once. Keep outgoing presentation data until exit finishes and remove `lastPanel` writes during composition.
- Use a shared header and bounded scrolling body for ordinary sheets. Use a full-window presentation for Terminal and artifact viewers, independent of bottom-sheet drag geometry. Reuse the existing Files, Work, Terminal and artifact content for the expanded chat pane. Derive pane width from available space and preserve the current tool, directory, query and selected work when the window changes.
- Preserve the current return paths. Opening a file from compact Files or Work closes that sheet. In expanded Chat the artifact covers the current inspector and closing it reveals the underlying tool. Back first targets the topmost dismissible surface, then the destination, then the home tab. Android retains normal keyboard dismissal.

**Done when** at most one modal surface is active, each dismissal is handled once, and changing window size cannot reopen a tool against a different workspace.

### Step 5 · Reduce work during streaming and keep the editor reachable

The strongest performance candidate is the work repeated for each response delta. The [event collector](app/src/main/java/com/orch/app/ui/OrchViewModel.kt#L105) runs in `viewModelScope`. A [text delta](app/src/main/java/com/orch/app/ui/ChatStreamController.kt#L603) searches the blocks, copies the list and concatenates the text. [updateChat](app/src/main/java/com/orch/app/ui/ChatStreamController.kt#L87) then calls [rowsOfTimeline](app/src/main/java/com/orch/app/chat/ChatRows.kt#L80), which rebuilds turns and joins response text for copy actions, including the turn still streaming. While Files is open, [changed paths](app/src/main/java/com/orch/app/ui/OrchAppHosts.kt#L319) are also collected by scanning work rows on chat emissions. This work grows with history even if only one block changed.

1. Preserve event ordering, sequence checks, snapshot replay, resync, cancellation, approvals and completion. Process every event. Keep one serialized owner for timeline mutation. Move CPU-heavy projection off the UI thread and publish immutable results keyed by conversation and revision. Discard obsolete projections without dropping input events.
2. Build an index by block and work-item ID. Reuse completed turns and update the affected turn on a delta. Reproject affected neighbors when a block moves or a turn boundary changes. Use the same projection rules for initial snapshots and resync. Calculate copy text when a turn becomes eligible and changed-file summaries when relevant tool data changes.
3. Collect timeline, header, composer controls, activity and usage independently where rendered. Preserve stable row keys and content types. Keep Markdown state, selection and code-copy actions. Limit highlight work to changed content and cancel superseded work. Keep the existing background dispatch for code highlighting. Avoid a second live renderer that changes typography on completion.
4. Consolidate the [scroll effects](app/src/main/java/com/orch/app/ui/chat/ChatScreen.kt#L367) into a conversation-scoped follow policy. A deliberate scroll up pauses following. Reaching the end, sending a new prompt or tapping Jump resumes it. Reconcile a changed last item or viewport once while following. Preserve the reading anchor during keyboard, dock and pane changes. Only one owner issues programmatic scrolls.
5. Keep the editor and primary action reachable. Put suggestions, steps, approval and question content in a bounded scrollable region above them. Preserve interaction IDs, command visibility, answer state, partial dictation edits and attachment restoration on failure. Keep the same editor through collapsed and expanded layouts. Remove duplicated controls and the negative copy-row offset.

**Done when** a single text delta leaves unrelated history, file summaries and input state unchanged. A reader can scroll away from a live response without being pulled back. Every pending decision stays reachable in a short window with the keyboard open.

### Step 6 · Finish the remaining surfaces and remove superseded code

| Area | Final migration work |
| --- | --- |
| Runs, Search, Workspaces and detail | Share row slots, metadata, empty states and swipe confirmation. Preserve filter versus active workspace behavior. Reuse parsed update times and avoid re-sorting every session on a single upsert. Keep refresh merging and deletion protection in `SessionsController`. |
| Connectors | Prepare stable category labels and sort order when definitions change. Filter by query and connection state without sorting the catalog on every keystroke or busy-state change. Keep OAuth, disconnect confirmation and refresh states. |
| Account, Appearance, model, usage, workspace picker, create and attach | Adopt shared selection, form, progress, action and sheet contracts. Replace hand-numbered positions, fixed-width attachment targets and fixed body heights with layouts that fit available space. Preserve creation cancellation and current selections. |
| Activity, files and previews | Defer large tool-result formatting until needed. Keep file identity and scroll state through same-file refresh. Reserve measured space for “Mention in run” across viewer types. Keep file metadata reads out of composition. Preserve existing preview limits, zoom, download and save behavior. |
| Terminal | [TerminalSheet](app/src/main/java/com/orch/app/ui/sheets/TerminalSheet.kt#L194) delays estimated resizes 100 ms, while [SandboxTerminal](app/src/main/java/com/orch/app/terminal/SandboxTerminal.kt#L136) also receives emulator size callbacks. Use measured grid dimensions for connection and one session-scoped resize path. Deduplicate identical sizes and reject stale sessions. Remove the competing estimated updates and guessed reconnect dimensions. Preserve close versus disconnect, shortcuts and input. |
| Splash, sign-in and update | Keep branding, legal links, sign-in state, installation restrictions and progress. Share typography, buttons, notices and insets. Preserve account-scoped state isolation and existing external callbacks. |

Remove the superseded layout helpers, duplicate style parameters, disconnected presentation flags and unused opt-ins after their last caller moves. Review the five manual lazy cache windows in Runs, Chat, Work, PDF and code individually. Use [Compose list guidance](https://developer.android.com/develop/ui/compose/lists) and [performance guidance](https://developer.android.com/develop/ui/compose/performance/bestpractices). Keep any special cache settings tied to evidence for that workload. PDF bitmaps and text rows have different memory costs.

## 4. Completion criteria

- **Consistency** — One role determines the same control's appearance, feedback, touch spacing and semantics across every screen. All ordinary controls use Material APIs. Custom drawing is confined to content that requires it.
- **Responsiveness** — No fixed sleep or empty frame wait coordinates navigation, focus, sheet changes or scrolling. Keep network backoff, file-query debouncing, copy feedback, elapsed-time updates and dictation finalization separate from animation timing. Pause invisible clocks and update only the labels that need them.
- **Continuity** — Rapid Back or cancellation, a notification opening another thread, compact-to-expanded changes and an interrupted picker cannot transfer focus, draft text, results or tool actions to the wrong destination.
- **Accessibility** — Light and dark roles remain legible. Large fonts, narrow windows, right-to-left layout, cutouts, the keyboard and reduced motion leave critical labels and actions usable. TalkBack distinguishes action, selection, progress and failure.
- **Performance evidence** — No speedup is claimed from source review. Frame timing during streaming and scrolling, time to editable input, repeated projection work and peak preview memory remain unmeasured. Any later runtime comparison belongs in a separately authorized session.
