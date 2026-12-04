import { create } from "zustand";
import { IS_WEB } from "./env";
import { native } from "./native";
import { cloudApi, errorMessage } from "./transport";

export interface ConnectorDto {
  id: string;
  name: string;
  description: string;
  category: string;
  iconUrl: string | null;
  connected: boolean;
  toolCount: number;
}

interface ConnectorsState {
  connectors: ConnectorDto[];
  loaded: boolean;
  loadFailed: boolean;
  error: string | null;
}

interface ConnectorsActions {
  refresh: () => Promise<void>;
  connect: (connectorId: string) => Promise<void>;
  disconnect: (connectorId: string) => Promise<void>;
  setError: (message: string | null) => void;
  reset: () => void;
}

let refreshSeq = 0;

export const useConnectorsStore = create<ConnectorsState & ConnectorsActions>()((set, get) => ({
  connectors: [],
  loaded: false,
  loadFailed: false,
  error: null,

  refresh: async () => {
    const seq = ++refreshSeq;
    try {
      const [catalogRes, accountsRes] = await Promise.all([
        cloudApi.GET("/composio/catalog"),
        cloudApi.GET("/composio/accounts"),
      ]);
      if (seq !== refreshSeq) return;
      if (!catalogRes.data) {
        throw new Error(errorMessage(catalogRes.error ?? "Failed to load connector catalog"));
      }
      const connectedToolkits = new Set(
        (accountsRes.data?.accounts ?? [])
          .filter((a) => (a.status ?? "").toUpperCase() === "ACTIVE")
          .map((a) => a.toolkit.toLowerCase()),
      );
      const connectors: ConnectorDto[] = catalogRes.data.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        category: c.category,
        iconUrl: c.iconUrl ?? null,
        connected: connectedToolkits.has(c.id.toLowerCase()),
        toolCount: c.toolCount ?? 0,
      }));
      set({
        connectors,
        loaded: true,
        loadFailed: false,
      });
    } catch (e) {
      if (seq !== refreshSeq) return;
      set({ loaded: true, loadFailed: true, error: errorMessage(e) });
    }
  },

  connect: async (connectorId: string) => {
    const { data, error } = await cloudApi.POST("/composio/connect", {
      body: { toolkit: connectorId, platform: IS_WEB ? "web" : "desktop" },
    });
    if (error || !data) throw new Error(errorMessage(error ?? "Failed to start connector OAuth"));
    await native.openConnectorOAuth(data.redirectUrl);
  },

  disconnect: async (connectorId: string) => {
    const { data } = await cloudApi.GET("/composio/accounts");
    const matching = (data?.accounts ?? []).filter(
      (a) => a.toolkit.toLowerCase() === connectorId.toLowerCase() || a.id === connectorId,
    );
    await Promise.all(
      matching.map((acc) =>
        cloudApi.DELETE("/composio/accounts/{id}", { params: { path: { id: acc.id } } }),
      ),
    );
    await get().refresh();
  },

  setError: (message) => set({ error: message }),

  reset: () => {
    refreshSeq += 1;
    set({ connectors: [], loaded: false, loadFailed: false, error: null });
  },
}));
