import { create } from "zustand";
import { IS_WEB, WEB_SIGNIN_BASE_URL } from "./env";
import { native } from "./native";
import { cloudApi, errorMessage } from "./transport";

export interface ConnectorDto {
  id: string;
  name: string;
  description: string;
  iconUrl: string | null;
  category: string;
  toolCount: number;
  connected: boolean;
  connectionId: string | null;
}

interface ConnectorsState {
  connectors: ConnectorDto[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

interface ConnectorsActions {
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  connect: (toolkitId: string) => Promise<boolean>;
  disconnect: (toolkitId: string) => Promise<void>;
  setError: (error: string | null) => void;
}

function mapCategory(slug: string): string {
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
        connectors: res.data.toolkits.map((t) => ({
          id: t.slug,
          name: t.name,
          description: t.description,
          iconUrl: t.logo ?? null,
          category: mapCategory(t.slug),
          toolCount: 0,
          connected: t.connected,
          connectionId: t.connectionId ?? null,
        })),
        loading: false,
        loaded: true,
      });
    } catch (e) {
      set({ loading: false, error: errorMessage(e) });
    }
  },

  connect: async (toolkitId: string) => {
    const callbackUrl = IS_WEB
      ? `${WEB_SIGNIN_BASE_URL}/oauth/composio?platform=web`
      : `${WEB_SIGNIN_BASE_URL}/oauth/composio?platform=desktop`;
    const res = await cloudApi.POST("/v1/composio/connect", {
      body: { toolkit: toolkitId, callbackUrl },
    });
    if (res.error || !res.data) {
      throw new Error(errorMessage(res.error ?? "Failed to start OAuth"));
    }

    if (res.data.redirectUrl) {
      await native.openExternal(res.data.redirectUrl);
      return true;
    }
    await get().refresh();
    return false;
  },

  disconnect: async (toolkitId: string) => {
    const conn = get().connectors.find((c) => c.id === toolkitId);
    const connId = conn?.connectionId;
    if (!connId) return;

    const res = await cloudApi.DELETE("/v1/composio/connections/{id}", {
      params: { path: { id: connId } },
    });
    if (res.error) throw new Error(errorMessage(res.error));
    await get().refresh();
  },
}));
