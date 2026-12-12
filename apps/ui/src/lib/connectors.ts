import type { ComposioToolkitDto } from "@orch/api-client";
import { create } from "zustand";
import { IS_WEB, WEB_SIGNIN_BASE_URL } from "./env";
import { native } from "./native";
import { cloudApi, errorMessage } from "./transport";

interface ConnectorsState {
  connectors: ComposioToolkitDto[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

interface ConnectorsActions {
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  handleOAuthCallback: (params: URLSearchParams) => Promise<void>;
  connect: (toolkitSlug: string) => Promise<boolean>;
  disconnect: (toolkitSlug: string) => Promise<void>;
  setError: (error: string | null) => void;
  reset: () => void;
}

export function connectorCategory(slug: string): string {
  const s = slug.toLowerCase();
  if (s === "github" || s === "linear" || s === "jira") return "code";
  if (s === "slack" || s === "gmail") return "communication";
  return "productivity";
}

export const useConnectorsStore = create<ConnectorsState & ConnectorsActions>()((set, get) => ({
  connectors: [],
  loading: false,
  loaded: false,
  error: null,

  setError: (error) => set({ error }),

  reset: () =>
    set({
      connectors: [],
      loading: false,
      loaded: false,
      error: null,
    }),

  load: async () => {
    if (get().loading) return;
    await get().refresh();
  },

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const res = await cloudApi.GET("/v1/composio/toolkits");
      if (res.error || !res.data) {
        throw new Error(errorMessage(res.error ?? "Failed to load connectors"));
      }
      set({
        connectors: res.data.toolkits,
        loading: false,
        loaded: true,
      });
    } catch (e) {
      set({ loading: false, error: errorMessage(e) });
    }
  },

  handleOAuthCallback: async (params: URLSearchParams) => {
    const status = params.get("status")?.trim().toLowerCase() ?? "";
    const detail =
      params.get("message")?.trim() ||
      params.get("error_description")?.trim() ||
      params.get("error")?.trim() ||
      "";
    await get().refresh();
    if (status === "failed" || status === "error" || detail) {
      set({ error: detail || "Connector authorization was not completed." });
    }
  },

  connect: async (toolkitSlug: string) => {
    const callbackUrl = IS_WEB
      ? `${WEB_SIGNIN_BASE_URL}/oauth/composio?platform=web`
      : `${WEB_SIGNIN_BASE_URL}/oauth/composio?platform=desktop`;
    const res = await cloudApi.POST("/v1/composio/connect", {
      body: { toolkit: toolkitSlug, callbackUrl },
    });
    if (res.error || !res.data) {
      throw new Error(errorMessage(res.error ?? "Failed to start OAuth"));
    }

    if (res.data.redirectUrl) {
      if (IS_WEB) {
        window.location.assign(res.data.redirectUrl);
      } else {
        await native.openExternal(res.data.redirectUrl);
      }
      return true;
    }
    await get().refresh();
    return false;
  },

  disconnect: async (toolkitSlug: string) => {
    const conn = get().connectors.find((c) => c.slug === toolkitSlug);
    const connId = conn?.connectionId;
    if (!connId) return;

    const res = await cloudApi.DELETE("/v1/composio/connections/{id}", {
      params: { path: { id: connId } },
    });
    if (res.error) throw new Error(errorMessage(res.error));
    await get().refresh();
  },
}));
