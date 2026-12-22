import type { ComposioToolkitDto } from "@orch/api-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { create } from "zustand";
import { api, errorMessage } from "../api/client";
import { registerAuthResetHandler } from "../auth/authReset";
import { useAuthStore } from "../auth/authStore";
import { ENV } from "../config/env";
import { addSentryBreadcrumb, captureSentryError, captureSentryMessage } from "../telemetry/sentry";
import { queryClient, queryKeys } from "./queryClient";

export function connectorCategories(connector: ComposioToolkitDto): string[] {
  const categories = (connector.categories ?? [])
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  return categories.length > 0 ? categories : ["Other"];
}

export function formatCategoryLabel(raw: string): string {
  return raw
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export const useConnectorErrorStore = create<{
  error: string | null;
  busySlugs: Record<string, boolean>;
  setError: (error: string | null) => void;
  setBusy: (slug: string, busy: boolean) => void;
  reset: () => void;
}>((set) => ({
  error: null,
  busySlugs: {},
  setError: (error) => set({ error }),
  setBusy: (slug, busy) =>
    set((s) => {
      const next = { ...s.busySlugs };
      if (busy) next[slug] = true;
      else delete next[slug];
      return { busySlugs: next };
    }),
  reset: () => set({ error: null, busySlugs: {} }),
}));

registerAuthResetHandler(() => useConnectorErrorStore.getState().reset());

export async function handleConnectorsOAuthUrl(rawUrl: string): Promise<string | null> {
  let params: URLSearchParams;
  try {
    params = new URL(rawUrl).searchParams;
  } catch {
    return null;
  }
  const status = params.get("status")?.trim().toLowerCase() ?? "";
  const detail =
    params.get("message")?.trim() ||
    params.get("error_description")?.trim() ||
    params.get("error")?.trim() ||
    "";
  addSentryBreadcrumb("connectors", "handle oauth callback", { status });
  await queryClient.refetchQueries({ queryKey: queryKeys.connectors });

  if (status === "failed" || status === "error" || detail) {
    const msg = detail || "Connector authorization was not completed.";
    useConnectorErrorStore.getState().setError(msg);
    captureSentryMessage(msg, {
      area: "connectors",
      action: "oauth_callback",
      level: "error",
      extra: { status },
    });
    return msg;
  }
  useConnectorErrorStore.getState().setError(null);
  return null;
}

export function useConnectorsQuery(enabled = true) {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ComposioToolkitDto[]>({
    queryKey: queryKeys.connectors,
    queryFn: async () => {
      const res = await api.GET("/v1/gateway/composio/toolkits");
      if (res.error || !res.data) {
        const err = new Error(errorMessage(res.error ?? "Failed to load connectors"));
        captureSentryError(err, {
          area: "connectors",
          action: "refresh",
          status: res.response.status,
        });
        throw err;
      }
      return res.data.toolkits;
    },
    enabled: authStatus === "signedIn" && enabled,
    staleTime: 60_000,
  });
}

export function useConnectToolkitMutation() {
  return useMutation({
    mutationFn: async (toolkitSlug: string) => {
      const callbackUrl = `${ENV.webBaseUrl}/oauth/composio`;
      useConnectorErrorStore.getState().setBusy(toolkitSlug, true);
      useConnectorErrorStore.getState().setError(null);
      try {
        addSentryBreadcrumb("connectors", `connect ${toolkitSlug}`);
        const res = await api.POST("/v1/gateway/composio/connect", {
          body: { toolkit: toolkitSlug, callbackUrl },
        });
        if (res.error || !res.data) {
          throw new Error(errorMessage(res.error ?? "Failed to start OAuth"));
        }
        if (res.data.redirectUrl) {
          const authResult = await WebBrowser.openAuthSessionAsync(
            res.data.redirectUrl,
            callbackUrl,
          );
          if (authResult.type === "success" && authResult.url) {
            await handleConnectorsOAuthUrl(authResult.url);
          } else {
            await queryClient.refetchQueries({ queryKey: queryKeys.connectors });
          }
        } else {
          await queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
        }
      } catch (err) {
        captureSentryError(err, {
          area: "connectors",
          action: "connect_toolkit",
          extra: { toolkitSlug },
        });
        throw err;
      } finally {
        useConnectorErrorStore.getState().setBusy(toolkitSlug, false);
      }
    },
  });
}

export function useDisconnectToolkitMutation() {
  return useMutation({
    mutationFn: async (input: { slug: string; connectionId: string }) => {
      useConnectorErrorStore.getState().setBusy(input.slug, true);
      try {
        addSentryBreadcrumb("connectors", `disconnect ${input.slug}`);
        const res = await api.DELETE("/v1/gateway/composio/connections/{id}", {
          params: { path: { id: input.connectionId } },
        });
        if (res.error) {
          throw new Error(errorMessage(res.error));
        }
        queryClient.setQueryData<ComposioToolkitDto[]>(queryKeys.connectors, (prev) =>
          (prev ?? []).map((item) =>
            item.slug === input.slug
              ? { ...item, connected: false, connectionId: null }
              : item,
          ),
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
      } catch (err) {
        captureSentryError(err, {
          area: "connectors",
          action: "disconnect_toolkit",
          extra: { toolkitSlug: input.slug },
        });
        throw err;
      } finally {
        useConnectorErrorStore.getState().setBusy(input.slug, false);
      }
    },
  });
}
