import { fetch as expoFetch } from "expo/fetch";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { ViewerKind } from "@orch/api-client";
import {
  basenameOfPath,
  classifyViewerKind,
  createWorkspacePathNormalizer,
  fileExt,
} from "@orch/protocol";
import { create } from "zustand";
import { api, errorMessage, getValidFirebaseToken } from "../api/client";
import { registerAuthResetHandler } from "../auth/authReset";
import { ENV } from "../config/env";
import { captureSentryError } from "../telemetry/sentry";
import { normalizeWorkspaceUri } from "./workspaceStore";

export type ArtifactContent =
  | {
      kind: "text" | "markdown";
      text: string;
      ext: string;
      mime: string;
      truncated: boolean;
      sizeBytes: number;
    }
  | {
      kind: "image";
      localUri: string;
      mime: string;
      isSvg: boolean;
      svgXml?: string;
      sizeBytes: number;
    }
  | {
      kind: "pdf";
      localUri: string;
      sizeBytes: number;
    }
  | {
      kind: "video" | "audio";
      localUri: string;
      mime: string;
      sizeBytes: number;
    }
  | {
      kind: "binary";
      localUri: string;
      mime: string;
      sizeBytes: number;
    };

export type ArtifactViewState =
  | { status: "hidden" }
  | { status: "loading"; path: string; title: string; viewerKind: ViewerKind }
  | { status: "ready"; path: string; title: string; content: ArtifactContent }
  | { status: "error"; path: string; title: string; message: string };

interface ArtifactStore {
  state: ArtifactViewState;
  saving: boolean;
  openArtifact: (workspaceUri: string, rawPath: string) => Promise<void>;
  shareCurrentArtifact: () => Promise<void>;
  close: () => void;
  reset: () => void;
}

const cloudNormalizer = createWorkspacePathNormalizer("/home/user/workspace");
let openEpoch = 0;

function artifactFileName(filePath: string): string {
  const base = basenameOfPath(filePath) || "artifact";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function downloadArtifactToCache(
  workspaceUri: string,
  relPath: string,
  epoch: number,
): Promise<{ localUri: string; sizeBytes: number }> {
  const token = await getValidFirebaseToken(false);
  const url = new URL(`${ENV.cloudApiUrl}/v1/files/content`);
  url.searchParams.set("workspaceUri", workspaceUri);
  url.searchParams.set("path", relPath);
  url.searchParams.set("raw", "true");

  const doFetch = expoFetch as unknown as typeof globalThis.fetch;
  let res = await doFetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    const freshToken = await getValidFirebaseToken(true);
    res = await doFetch(url.toString(), {
      headers: { Authorization: `Bearer ${freshToken}` },
    });
  }
  if (!res.ok) {
    throw new Error(`Download failed (HTTP ${res.status})`);
  }

  const bytes = await res.bytes();
  if (epoch !== openEpoch) {
    throw new Error("Cancelled");
  }

  const dir = new Directory(Paths.cache, "artifacts");
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  const safeName = `${Date.now()}_${artifactFileName(relPath)}`;
  const dest = new File(dir, safeName);
  dest.create({ overwrite: true });
  dest.write(bytes);
  return { localUri: dest.uri, sizeBytes: bytes.byteLength };
}

export const useArtifactStore = create<ArtifactStore>((set, get) => ({
  state: { status: "hidden" },
  saving: false,

  openArtifact: async (workspaceUri, rawPath) => {
    const normWs = normalizeWorkspaceUri(workspaceUri);
    const relPath = cloudNormalizer(rawPath.trim().replace(/^file:\/\//, ""));
    if (!relPath || relPath === ".") return;

    const epoch = ++openEpoch;
    const title = basenameOfPath(relPath) || relPath;
    const initialKind = classifyViewerKind(relPath);

    set({
      state: { status: "loading", path: relPath, title, viewerKind: initialKind },
    });

    try {
      const { data, error } = await api.GET("/v1/files/content", {
        params: { query: { workspaceUri: normWs, path: relPath } },
      });
      if (epoch !== openEpoch) return;
      if (error || !data || typeof data === "string") {
        throw new Error(errorMessage(error ?? "Failed to load file"));
      }

      const kind = data.viewerKind ?? classifyViewerKind(relPath, data.mime, data.isBinary);
      const ext = fileExt(relPath);

      if (kind === "text" || kind === "markdown") {
        set({
          state: {
            status: "ready",
            path: relPath,
            title,
            content: {
              kind,
              text: data.content ?? "",
              ext,
              mime: data.mime,
              truncated: data.truncated,
              sizeBytes: data.sizeBytes,
            },
          },
        });
        return;
      }

      const downloaded = await downloadArtifactToCache(normWs, relPath, epoch);
      if (epoch !== openEpoch) return;

      if (kind === "image") {
        const isSvg = ext === "svg" || data.mime.toLowerCase().includes("svg");
        let svgXml: string | undefined;
        if (isSvg) {
          svgXml = await new File(downloaded.localUri).text();
        }
        set({
          state: {
            status: "ready",
            path: relPath,
            title,
            content: {
              kind: "image",
              localUri: downloaded.localUri,
              mime: data.mime,
              isSvg,
              svgXml,
              sizeBytes: data.sizeBytes || downloaded.sizeBytes,
            },
          },
        });
        return;
      }

      if (kind === "pdf") {
        set({
          state: {
            status: "ready",
            path: relPath,
            title,
            content: {
              kind: "pdf",
              localUri: downloaded.localUri,
              sizeBytes: data.sizeBytes || downloaded.sizeBytes,
            },
          },
        });
        return;
      }

      if (kind === "video" || kind === "audio") {
        set({
          state: {
            status: "ready",
            path: relPath,
            title,
            content: {
              kind,
              localUri: downloaded.localUri,
              mime: data.mime,
              sizeBytes: data.sizeBytes || downloaded.sizeBytes,
            },
          },
        });
        return;
      }

      set({
        state: {
          status: "ready",
          path: relPath,
          title,
          content: {
            kind: "binary",
            localUri: downloaded.localUri,
            mime: data.mime,
            sizeBytes: data.sizeBytes || downloaded.sizeBytes,
          },
        },
      });
    } catch (err) {
      if (epoch !== openEpoch) return;
      captureSentryError(err, { area: "artifacts", action: "open" });
      set({
        state: {
          status: "error",
          path: relPath,
          title,
          message: errorMessage(err),
        },
      });
    }
  },

  shareCurrentArtifact: async () => {
    const current = get().state;
    if (current.status !== "ready" || get().saving) return;
    set({ saving: true });
    try {
      const available = await Sharing.isAvailableAsync();
      if (!available) return;

      const content = current.content;
      if ("text" in content) {
        const dir = new Directory(Paths.cache, "share");
        if (!dir.exists) {
          dir.create({ intermediates: true, idempotent: true });
        }
        const file = new File(dir, artifactFileName(current.path));
        file.create({ overwrite: true });
        file.write(content.text);
        await Sharing.shareAsync(file.uri, { mimeType: content.mime, dialogTitle: current.title });
      } else {
        await Sharing.shareAsync(content.localUri, {
          mimeType: content.kind === "pdf" ? "application/pdf" : content.mime,
          dialogTitle: current.title,
        });
      }
    } catch (err) {
      captureSentryError(err, { area: "artifacts", action: "share" });
    } finally {
      set({ saving: false });
    }
  },

  close: () => {
    openEpoch += 1;
    set({ state: { status: "hidden" }, saving: false });
  },

  reset: () => {
    openEpoch += 1;
    set({ state: { status: "hidden" }, saving: false });
  },
}));

registerAuthResetHandler(() => useArtifactStore.getState().reset());
