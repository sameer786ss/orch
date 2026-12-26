import { Directory, File, Paths } from 'expo-file-system';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import type { ViewerKind } from '@orch/api-client';
import {
  basenameOfPath,
  classifyViewerKind,
  resolveFileMime,
} from '@orch/api-client/pure';
import { getApiBaseUrl, orchApi } from './apiClient';
import { useAuthStore } from './authStore';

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

async function fetchRemoteBinaryToCache(
  workspaceUri: string,
  path: string,
  fileName: string,
): Promise<{ fileUri: string; sizeBytes?: number }> {
  const token = await useAuthStore.getState().getFreshToken(false);
  const cacheDir = new Directory(Paths.cache, 'artifacts');
  if (!cacheDir.exists) {
    cacheDir.create({ intermediates: true, idempotent: true });
  }
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  const destFile = new File(cacheDir, `${Date.now()}_${safeName}`);
  const url = `${getApiBaseUrl()}/v1/files/content?workspaceUri=${encodeURIComponent(workspaceUri)}&path=${encodeURIComponent(path)}&raw=true`;
  const downloaded = await File.downloadFileAsync(url, destFile, {
    idempotent: true,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  return { fileUri: downloaded.uri, sizeBytes: downloaded.size };
}

export async function loadArtifact(req: ArtifactRequest): Promise<ArtifactContent> {
  const title = req.title?.trim() || basenameOfPath(req.path) || 'File';
  const mime = resolveFileMime(req.path, req.mime ?? undefined);
  const viewerKind = classifyViewerKind(req.path, mime);
  const isBinaryLike =
    viewerKind === 'binary' || viewerKind === 'video' || viewerKind === 'audio';

  if (req.localUri) {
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
      return {
        kind: 'Pdf',
        title,
        fileUri: req.localUri,
        filePath: req.path,
        mime,
      };
    }
    if (isBinaryLike) {
      return {
        kind: 'DownloadOnly',
        title,
        fileUri: req.localUri,
        filePath: req.path,
        mime,
      };
    }
    const localFile = new File(req.localUri);
    const text = await localFile.text();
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

  if (content.kind === 'Text' || content.kind === 'Markdown') {
    const dest = new File(targetUri);
    dest.write(content.text);
    return true;
  }

  const srcUri = content.kind === 'Image' ? content.uri : content.fileUri;
  const srcFile = new File(srcUri);
  const bytes = await srcFile.bytes();
  const dest = new File(targetUri);
  dest.write(bytes);
  return true;
}
