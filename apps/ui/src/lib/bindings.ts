import { invoke as __TAURI_INVOKE } from "@tauri-apps/api/core";
import type { InvokeOptions } from "@tauri-apps/api/core";

export type LocalFileBytes = { bytes: number[]; mimeType: string };
export type MacOsUpdateInfo = { version: string; tag: string; downloadUrl: string };
export type UserDisplay = {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  initial: string;
};

export const commands = {
  getAuthUser: (options?: InvokeOptions) =>
    __TAURI_INVOKE<UserDisplay | null>("get_auth_user", undefined, options),
  getAuthToken: (forceRefresh: boolean | null, options?: InvokeOptions) =>
    __TAURI_INVOKE<string>("get_auth_token", { forceRefresh }, options),
  getOauthUrl: (options?: InvokeOptions) =>
    __TAURI_INVOKE<string>("get_oauth_url", undefined, options),
  signOutAuth: (options?: InvokeOptions) =>
    __TAURI_INVOKE<null>("sign_out_auth", undefined, options),
  resolveLocalDir: (path: string, options?: InvokeOptions) =>
    __TAURI_INVOKE<string>("resolve_local_dir", { path }, options),
  createLocalWorkspace: (parentDir: string, folderName: string, initGit: boolean, options?: InvokeOptions) =>
    __TAURI_INVOKE<string>("create_local_workspace", { parentDir, folderName, initGit }, options),
  readLocalFileBytes: (path: string, options?: InvokeOptions) =>
    __TAURI_INVOKE<LocalFileBytes>("read_local_file_bytes", { path }, options),
  stopDictation: (options?: InvokeOptions) =>
    __TAURI_INVOKE<null>("stop_dictation", undefined, options),
  reportError: (message: string, kind: string | null, options?: InvokeOptions) =>
    __TAURI_INVOKE<void>("report_error", { message, kind }, options),
  checkMacosUpdate: (options?: InvokeOptions) =>
    __TAURI_INVOKE<MacOsUpdateInfo | null>("check_macos_update", undefined, options),
  orchStreamStop: (streamKey: string, options?: InvokeOptions) =>
    __TAURI_INVOKE<void>("orch_stream_stop", { streamKey }, options),
  orchTerminalWrite: (id: string, data: string, options?: InvokeOptions) =>
    __TAURI_INVOKE<null>("orch_terminal_write", { id, data }, options),
  orchTerminalResize: (id: string, cols: number, rows: number, options?: InvokeOptions) =>
    __TAURI_INVOKE<null>("orch_terminal_resize", { id, cols, rows }, options),
  orchTerminalClose: (id: string, options?: InvokeOptions) =>
    __TAURI_INVOKE<void>("orch_terminal_close", { id }, options),
};
