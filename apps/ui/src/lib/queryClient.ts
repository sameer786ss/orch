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
  projects: ["projects"] as const,
  threads: (workspaceUri: string) => ["threads", workspaceUri] as const,
  connectors: ["connectors"] as const,
  fileIndex: (workspaceUri: string) => ["files", workspaceUri, "index"] as const,
  fileDir: (workspaceUri: string, dir: string) => ["files", workspaceUri, "dir", dir] as const,
  fileContent: (workspaceUri: string, path: string) => ["files", workspaceUri, "content", path] as const,
  fileBinary: (workspaceUri: string, path: string) => ["files", workspaceUri, "binary", path] as const,
};
