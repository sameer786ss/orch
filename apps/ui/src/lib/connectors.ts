import type { ComposioToolkitDto } from "@orch/api-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { useAuthStore } from "./auth";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import { addSentryBreadcrumb, captureSentryError, captureSentryMessage } from "./sentry";
import { api, errorMessage } from "./transport";

export function connectorCategories(connector: ComposioToolkitDto): string[] {
  const categories = (connector.categories ?? [])
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  return categories.length > 0 ? categories : ["Other"];
}

export async function fetchConnectors(): Promise<ComposioToolkitDto[]> {
  const res = await api.GET("/v1/gateway/composio/toolkits");
  if (res.error || !res.data) {
    const err = Object.assign(
      new Error(errorMessage(res.error ?? "Failed to load connectors"), { cause: res.error }),
      { status: res.response.status },
    );
    captureSentryError(err, { area: "connectors", action: "refresh" });
    throw err;
  }
  return res.data.toolkits;
}

export function refreshConnectors(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
}

export const useConnectorErrorStore = create<{
  error: string | null;
  setError: (error: string | null) => void;
}>((set) => ({
  error: null,
  setError: (error) => set({ error }),
}));

export async function handleConnectorsOAuthCallback(
  params: URLSearchParams,
): Promise<string | null> {
  const status = params.get("status")?.trim().toLowerCase() ?? "";
  const errorParam =
    params.get("error_description")?.trim() ||
    params.get("error")?.trim() ||
    "";
  const detail = params.get("message")?.trim() || errorParam;
  addSentryBreadcrumb("connectors", "handle oauth callback", { status });
  await queryClient.refetchQueries({ queryKey: queryKeys.connectors });
  if (status === "failed" || status === "error" || status === "cancelled" || errorParam) {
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

export function useConnectorsQuery(opts?: { enabled?: boolean }) {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery({
    queryKey: queryKeys.connectors,
    queryFn: fetchConnectors,
    enabled: authStatus === "signedIn" && (opts?.enabled ?? true),
    staleTime: 60_000,
  });
}

export function useConnectToolkitMutation() {
  return useMutation({
    mutationFn: async (toolkitSlug: string) => {
      addSentryBreadcrumb("connectors", `connect ${toolkitSlug}`);
      const callbackUrl = await runtime.prepareConnectorCallbackUrl();
      const res = await api.POST("/v1/gateway/composio/connect", {
        body: { toolkit: toolkitSlug, callbackUrl },
      });
      if (res.error || !res.data) {
        const err = new Error(errorMessage(res.error ?? "Failed to start OAuth"), {
          cause: res.error,
        });
        captureSentryError(err, {
          area: "connectors",
          action: "connect_toolkit",
          status: res.response.status,
          extra: { toolkitSlug },
        });
        throw err;
      }
      if (res.data.redirectUrl) {
        await runtime.openConnectorRedirect(res.data.redirectUrl);
        return true;
      }
      await refreshConnectors();
      return false;
    },
  });
}

export function useDisconnectToolkitMutation() {
  return useMutation({
    mutationFn: async (input: { slug: string; connectionId: string }) => {
      addSentryBreadcrumb("connectors", `disconnect ${input.slug}`);
      const res = await api.DELETE("/v1/gateway/composio/connections/{id}", {
        params: { path: { id: input.connectionId } },
      });
      if (res.error) {
        const err = new Error(errorMessage(res.error), { cause: res.error });
        captureSentryError(err, {
          area: "connectors",
          action: "disconnect_toolkit",
          status: res.response.status,
          extra: { toolkitSlug: input.slug },
        });
        throw err;
      }
      await refreshConnectors();
    },
  });
}
