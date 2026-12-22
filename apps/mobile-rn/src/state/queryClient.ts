import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
});

export const queryKeys = {
  bootstrap: ["bootstrap"] as const,
  budget: ["budget"] as const,
  threads: ["threads"] as const,
  thread: (id: string) => ["thread", id] as const,
  workspaces: ["workspaces"] as const,
  policies: ["policies"] as const,
  connectors: ["connectors"] as const,
  fileIndex: (workspaceUri: string) => ["files", workspaceUri, "index"] as const,
  fileDir: (workspaceUri: string, dir: string) => ["files", workspaceUri, "dir", dir] as const,
  fileContent: (workspaceUri: string, path: string) => ["files", workspaceUri, "content", path] as const,
  fileSearch: (workspaceUri: string, query: string) => ["files", workspaceUri, "search", query] as const,
};
