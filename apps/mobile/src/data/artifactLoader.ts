import { Directory, File, Paths } from 'expo-file-system';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import type { ViewerKind } from '@orch/api-client';
import {
  basenameOfPath,
  classifyViewerKind,
  resolveFileMime,
} from '@orch/api-client/pure';
import {
  OrchHttpError,
  createAuthorizedFetch,
  getApiBaseUrl,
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

const authorizedFetch = createAuthorizedFetch();

function ensureArtifactCacheDir(): Directory {
  const cacheDir = new Directory(Paths.cache, 'artifacts');
  if (!cacheDir.exists) {
    cacheDir.create({ intermediates: true, idempotent: true });
  }
  return cacheDir;
}

function decodeDataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) {
    throw new Error('Malformed data URI');
  }
  const meta = dataUrl.slice(0, comma).toLowerCase();
  const body = dataUrl.slice(comma + 1);
  if (meta.includes(';base64')) {
    const binary = globalThis.atob(body.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

function materializeDataUrlToCache(dataUrl: string, fileName: string): {
  fileUri: string;
  sizeBytes: number;
} {
  const bytes = decodeDataUrlToBytes(dataUrl);
  const cacheDir = ensureArtifactCacheDir();
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  const destFile = new File(cacheDir, `att_${Date.now()}_${safeName}`);
  destFile.create({ intermediates: true, overwrite: true });
  destFile.write(bytes);
  return { fileUri: destFile.uri, sizeBytes: bytes.byteLength };
}

async function fetchRemoteBinaryToCache(
  workspaceUri: string,
  path: string,
  fileName: string,
): Promise<{ fileUri: string; sizeBytes?: number }> {
  const url = `${getApiBaseUrl()}/v1/files/content?workspaceUri=${encodeURIComponent(workspaceUri)}&path=${encodeURIComponent(path)}&raw=true`;
  const res = await authorizedFetch(url);
  if (!res.ok) {
    throw new OrchHttpError(res.status, `HTTP_${res.status}`, `Failed to load file (${res.status})`);
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const cacheDir = ensureArtifactCacheDir();
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  const destFile = new File(cacheDir, `${Date.now()}_${safeName}`);
  destFile.create({ intermediates: true, overwrite: true });
  destFile.write(bytes);
  return { fileUri: destFile.uri, sizeBytes: bytes.byteLength };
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
        ? materializeDataUrlToCache(req.localUri, title).fileUri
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
        ? materializeDataUrlToCache(req.localUri, title)
        : { fileUri: req.localUri, sizeBytes: undefined };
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

export async function saveArtifactToDevice(content: ArtifactContent): Promise<boolean> {
  const perm = await StorageAccessFramework.requestDirectoryPermissionsAsync();
  if (!perm.granted || !perm.directoryUri) return false;

  const fileName = content.title || basenameOfPath(content.filePath) || 'file';
  const targetUri = await StorageAccessFramework.createFileAsync(
    perm.directoryUri,
    fileName,
    content.mime || 'application/octet-stream',
  );

  const dest = new File(targetUri);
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
