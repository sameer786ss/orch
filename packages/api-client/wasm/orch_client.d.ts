/* tslint:disable */
/* eslint-disable */

export class WasmTimelineEngine {
    free(): void;
    [Symbol.dispose](): void;
    activeRun(): any;
    appendOptimisticRun(run: any, user_block: any): void;
    applyEvent(event: any): boolean;
    blocks(): any;
    clear(): void;
    loadSnapshot(snapshot: any): void;
    constructor();
    pendingInteractions(): any;
    rows(): any;
    taskStatus(): any;
}

export class WasmWorkspaceFileIndex {
    free(): void;
    [Symbol.dispose](): void;
    allEntries(): any;
    allFilePaths(): any;
    applyChangedPaths(paths: any): void;
    mergeSearch(needle: string, content_matches: any, content_truncated: boolean): any;
    constructor();
    replaceEntries(entries: any): void;
    searchNames(query: string, limit: number): any;
}

export function approvalOptionsForCommand(workspace_name: string): any;

export function basenameOfPath(path: string): string;

export function classifyAttachmentModality(name: string, mime?: string | null): any;

export function classifyViewerKind(file_path: string, mime: string | null | undefined, is_binary: boolean): string;

export function fileExt(path: string): string;

export function formatBudgetResetDate(month_start: string): string;

export function formatDurationSeconds(ms: number | null | undefined, live: boolean): string | undefined;

export function formatRelativeIso(iso_ts: string, now_ms: number): string;

export function formatRelativeTimeMs(epoch_ms: number, now_ms: number): string;

export function formatTokens(tokens: number): string;

export function formatUsd(amount: number): string;

export function getClientConstants(): any;

export function mergeFilesAndContent(needle: string, file_paths: any, content_matches: any, content_truncated: boolean): any;

export function normalizeWorkspacePath(workspace_root: string | null | undefined, raw: string): string;

export function projectTimelineRows(blocks: any, active_run_id?: string | null): any;

export function resolveFileMime(file_path: string, override_mime?: string | null): string;

export function searchFileNames(paths: any, query: string, limit: number): any;

export function toRelativeWorkspacePath(file_path: string, workspace_root?: string | null): string;

export function validateAttachments(existing_paths: any, existing_total_bytes: number, candidates: any, limits: any, modalities: any): any;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmtimelineengine_free: (a: number, b: number) => void;
    readonly __wbg_wasmworkspacefileindex_free: (a: number, b: number) => void;
    readonly approvalOptionsForCommand: (a: number, b: number, c: number) => void;
    readonly basenameOfPath: (a: number, b: number, c: number) => void;
    readonly classifyAttachmentModality: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly classifyViewerKind: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly fileExt: (a: number, b: number, c: number) => void;
    readonly formatBudgetResetDate: (a: number, b: number, c: number) => void;
    readonly formatDurationSeconds: (a: number, b: number, c: number, d: number) => void;
    readonly formatRelativeIso: (a: number, b: number, c: number, d: number) => void;
    readonly formatRelativeTimeMs: (a: number, b: number, c: number) => void;
    readonly formatTokens: (a: number, b: number) => void;
    readonly formatUsd: (a: number, b: number) => void;
    readonly getClientConstants: (a: number) => void;
    readonly mergeFilesAndContent: (a: number, b: number, c: number, d: any, e: any, f: number) => void;
    readonly normalizeWorkspacePath: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly projectTimelineRows: (a: number, b: any, c: number, d: number) => void;
    readonly resolveFileMime: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly searchFileNames: (a: number, b: any, c: number, d: number, e: number) => void;
    readonly toRelativeWorkspacePath: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly validateAttachments: (a: number, b: any, c: number, d: any, e: any, f: any) => void;
    readonly wasmtimelineengine_activeRun: (a: number, b: number) => void;
    readonly wasmtimelineengine_appendOptimisticRun: (a: number, b: number, c: any, d: any) => void;
    readonly wasmtimelineengine_applyEvent: (a: number, b: number, c: any) => void;
    readonly wasmtimelineengine_blocks: (a: number, b: number) => void;
    readonly wasmtimelineengine_clear: (a: number) => void;
    readonly wasmtimelineengine_loadSnapshot: (a: number, b: number, c: any) => void;
    readonly wasmtimelineengine_new: () => number;
    readonly wasmtimelineengine_pendingInteractions: (a: number, b: number) => void;
    readonly wasmtimelineengine_rows: (a: number, b: number) => void;
    readonly wasmtimelineengine_taskStatus: (a: number, b: number) => void;
    readonly wasmworkspacefileindex_allEntries: (a: number, b: number) => void;
    readonly wasmworkspacefileindex_allFilePaths: (a: number, b: number) => void;
    readonly wasmworkspacefileindex_applyChangedPaths: (a: number, b: number, c: any) => void;
    readonly wasmworkspacefileindex_mergeSearch: (a: number, b: number, c: number, d: number, e: any, f: number) => void;
    readonly wasmworkspacefileindex_new: () => number;
    readonly wasmworkspacefileindex_replaceEntries: (a: number, b: number, c: any) => void;
    readonly wasmworkspacefileindex_searchNames: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
