import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { ViewerKind } from '@orch/api-client';
import {
  basenameOfPath,
  classifyViewerKind,
  resolveFileMime,
} from '@orch/api-client/pure';
import { decodeDataUrlToBytes } from '../utils/formatting';
import {
  getAccessToken,
  getRawFileContentUrl,
  orchApi,
} from './apiClient';

export interface ArtifactRequest {
  path: string;
  title?: string;
  workspaceUri?: string | null;
  localUri?: string | null;
  mime?: string | null;
}

export type ArtifactContent =
  | {
      kind: 'Text';
      title: string;
      text: string;
      filePath: string;
      mime: string;
      viewerKind: ViewerKind;
      truncated?: boolean;
    }
  | {
      kind: 'Markdown';
      title: string;
      text: string;
      filePath: string;
      mime: string;
    }
  | {
      kind: 'Image';
      title: string;
      uri: string;
      filePath: string;
      mime: string;
    }
  | {
      kind: 'Pdf';
      title: string;
      fileUri: string;
      filePath: string;
      mime: string;
    }
  | {
      kind: 'DownloadOnly';
      title: string;
      fileUri: string;
      filePath: string;
      mime: string;
      sizeBytes?: number;
    };

const MAX_ARTIFACT_CACHE_FILES = 40;

function ensureArtifactCacheDir(): Directory {
  const cacheDir = new Directory(Paths.cache, 'artifacts');
  if (!cacheDir.exists) {
    cacheDir.create({ intermediates: true, idempotent: true });
  }
  return cacheDir;
}

function pruneArtifactCache(cacheDir: Directory): void {
  try {
    const items = cacheDir.list().filter((e): e is File => e instanceof File);
    if (items.length <= MAX_ARTIFACT_CACHE_FILES) return;
    items.sort((a, b) => (a.modificationTime ?? 0) - (b.modificationTime ?? 0));
    const excess = items.length - MAX_ARTIFACT_CACHE_FILES;
    for (let i = 0; i < excess; i += 1) {
      try {
        items[i]?.delete();
      } catch {
        // Ignore individual file delete failure
      }
    }
  } catch {
    // Non-fatal cache pruning failure
  }
}

async function cacheKeyFor(input: string, fileName: string): Promise<string> {
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    input,
  );
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  return `${digest.slice(0, 16)}_${safeName}`;
}

async function materializeDataUrlToCache(
  dataUrl: string,
  fileName: string,
): Promise<{ fileUri: string; sizeBytes: number }> {
  const bytes = decodeDataUrlToBytes(dataUrl);
  const cacheDir = ensureArtifactCacheDir();
  const key = await cacheKeyFor(`${fileName}:${bytes.byteLength}:${dataUrl.slice(0, 64)}`, fileName);
  const destFile = new File(cacheDir, `att_${key}`);
  if (!destFile.exists || destFile.size !== bytes.byteLength) {
    destFile.create({ intermediates: true, overwrite: true });
    destFile.write(bytes);
    pruneArtifactCache(cacheDir);
  }
  return { fileUri: destFile.uri, sizeBytes: bytes.byteLength };
}

async function fetchRemoteBinaryToCache(
  workspaceUri: string,
  path: string,
  fileName: string,
): Promise<{ fileUri: string; sizeBytes?: number }> {
  const url = getRawFileContentUrl(workspaceUri, path);
  const cacheDir = ensureArtifactCacheDir();
  const cacheFileName = await cacheKeyFor(`${workspaceUri}::${path}`, fileName);
  const destFile = new File(cacheDir, cacheFileName);

  const attemptDownload = async (forceRefresh: boolean) => {
    const token = await getAccessToken(forceRefresh);
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return File.downloadFileAsync(url, destFile, {
      headers,
      idempotent: true,
    });
  };

  let downloaded: File;
  try {
    downloaded = await attemptDownload(false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('401')) {
      downloaded = await attemptDownload(true);
    } else {
      throw err;
    }
  }

  pruneArtifactCache(cacheDir);
  return {
    fileUri: downloaded.uri,
    sizeBytes: downloaded.size ?? undefined,
  };
}

export async function loadArtifact(req: ArtifactRequest): Promise<ArtifactContent> {
  const title = req.title?.trim() || basenameOfPath(req.path) || 'File';
  const mime = resolveFileMime(req.path, req.mime ?? undefined);
  const viewerKind = classifyViewerKind(req.path, mime);
  const isBinaryLike =
    viewerKind === 'binary' || viewerKind === 'video' || viewerKind === 'audio';

  if (req.localUri) {
    const isDataUri = req.localUri.startsWith('data:');

    if (viewerKind === 'image') {
      return {
        kind: 'Image',
        title,
        uri: req.localUri,
        filePath: req.path,
        mime,
      };
    }

    if (viewerKind === 'pdf') {
      const fileUri = isDataUri
        ? (await materializeDataUrlToCache(req.localUri, title)).fileUri
        : req.localUri;
      return {
        kind: 'Pdf',
        title,
        fileUri,
        filePath: req.path,
        mime,
      };
    }

    if (isBinaryLike) {
      const resolved = isDataUri
        ? await materializeDataUrlToCache(req.localUri, title)
        : { fileUri: req.localUri, sizeBytes: new File(req.localUri).size ?? undefined };
      return {
        kind: 'DownloadOnly',
        title,
        fileUri: resolved.fileUri,
        filePath: req.path,
        mime,
        sizeBytes: resolved.sizeBytes,
      };
    }

    const text = isDataUri
      ? new TextDecoder().decode(decodeDataUrlToBytes(req.localUri))
      : await new File(req.localUri).text();

    if (viewerKind === 'markdown') {
      return { kind: 'Markdown', title, text, filePath: req.path, mime };
    }
    return {
      kind: 'Text',
      title,
      text,
      filePath: req.path,
      mime,
      viewerKind,
    };
  }

  const workspaceUri = req.workspaceUri?.trim() || '';
  if (!workspaceUri) {
    throw new Error('No workspace available to load file');
  }

  if (viewerKind === 'image' || viewerKind === 'pdf' || isBinaryLike) {
    const { fileUri, sizeBytes } = await fetchRemoteBinaryToCache(
      workspaceUri,
      req.path,
      title,
    );
    if (viewerKind === 'image') {
      return { kind: 'Image', title, uri: fileUri, filePath: req.path, mime };
    }
    if (viewerKind === 'pdf') {
      return { kind: 'Pdf', title, fileUri, filePath: req.path, mime };
    }
    return {
      kind: 'DownloadOnly',
      title,
      fileUri,
      filePath: req.path,
      mime,
      sizeBytes,
    };
  }

  const res = await orchApi.getFileContent(workspaceUri, req.path);
  const text = res.content ?? '';
  if (viewerKind === 'markdown') {
    return { kind: 'Markdown', title, text, filePath: req.path, mime };
  }
  return {
    kind: 'Text',
    title,
    text,
    filePath: req.path,
    mime,
    viewerKind,
    truncated: res.truncated,
  };
}

export async function previewArtifactLocally(fileUri: string): Promise<boolean> {
  if (fileUri.startsWith('data:')) return false;
  const file = new File(fileUri);
  const supported = await File.canPreview(file);
  if (!supported) return false;
  await File.preview(file);
  return true;
}

export async function saveArtifactToDevice(content: ArtifactContent): Promise<boolean> {
  let pickedDir: Directory;
  try {
    pickedDir = await Directory.pickDirectoryAsync();
  } catch {
    return false;
  }

  const fileName = content.title || basenameOfPath(content.filePath) || 'file';
  const dest = pickedDir.createFile(
    fileName,
    content.mime || 'application/octet-stream',
  );

  if (content.kind === 'Text' || content.kind === 'Markdown') {
    dest.write(content.text);
    return true;
  }

  const srcUri = content.kind === 'Image' ? content.uri : content.fileUri;
  const bytes = srcUri.startsWith('data:')
    ? decodeDataUrlToBytes(srcUri)
    : await new File(srcUri).bytes();
  dest.write(bytes);
  return true;
}
