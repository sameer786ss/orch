import Storage from "expo-sqlite/kv-store";
import { THINKING_LEVELS, type ThinkingLevel } from "@orch/protocol";

const KEYS = {
  modelId: "default_model",
  thinkingEffort: "thinking_effort",
  activeWorkspaceUri: "active_workspace_uri",
  pkceVerifier: "pkce_code_verifier",
  pkceState: "pkce_state",
  pkceCreatedAt: "pkce_created_at",
} as const;

const PKCE_TTL_MS = 10 * 60 * 1000;

export interface PendingPkce {
  codeVerifier: string;
  state: string;
}

export const preferences = {
  getModelId(): string {
    return Storage.getItemSync(KEYS.modelId) ?? "";
  },

  setModelId(id: string): void {
    if (id) {
      Storage.setItemSync(KEYS.modelId, id);
    } else {
      Storage.removeItemSync(KEYS.modelId);
    }
  },

  getThinkingEffort(): ThinkingLevel | null {
    const raw = Storage.getItemSync(KEYS.thinkingEffort);
    if (raw && (THINKING_LEVELS as readonly string[]).includes(raw)) {
      return raw as ThinkingLevel;
    }
    return null;
  },

  setThinkingEffort(effort: ThinkingLevel): void {
    Storage.setItemSync(KEYS.thinkingEffort, effort);
  },

  getActiveWorkspaceUri(): string | null {
    const val = Storage.getItemSync(KEYS.activeWorkspaceUri);
    return val && val.trim().length > 0 ? val : null;
  },

  setActiveWorkspaceUri(workspaceUri: string | null): void {
    if (!workspaceUri || !workspaceUri.trim()) {
      Storage.removeItemSync(KEYS.activeWorkspaceUri);
    } else {
      Storage.setItemSync(KEYS.activeWorkspaceUri, workspaceUri);
    }
  },

  setPendingPkce(codeVerifier: string, state: string): void {
    Storage.setItemSync(KEYS.pkceVerifier, codeVerifier);
    Storage.setItemSync(KEYS.pkceState, state);
    Storage.setItemSync(KEYS.pkceCreatedAt, String(Date.now()));
  },

  consumePendingPkce(maxAgeMs = PKCE_TTL_MS): PendingPkce | null {
    const verifier = Storage.getItemSync(KEYS.pkceVerifier);
    const state = Storage.getItemSync(KEYS.pkceState);
    const createdRaw = Storage.getItemSync(KEYS.pkceCreatedAt);
    Storage.removeItemSync(KEYS.pkceVerifier);
    Storage.removeItemSync(KEYS.pkceState);
    Storage.removeItemSync(KEYS.pkceCreatedAt);

    const createdAt = createdRaw ? Number.parseInt(createdRaw, 10) : Number.NaN;
    const elapsed = Date.now() - createdAt;
    const fresh = Number.isFinite(createdAt) && elapsed >= 0 && elapsed <= maxAgeMs;
    if (fresh && verifier && state) {
      return { codeVerifier: verifier, state };
    }
    return null;
  },

  clearPendingPkce(): void {
    Storage.removeItemSync(KEYS.pkceVerifier);
    Storage.removeItemSync(KEYS.pkceState);
    Storage.removeItemSync(KEYS.pkceCreatedAt);
  },
};
