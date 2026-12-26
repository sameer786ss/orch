import type { WorkspaceRefDto } from '@orch/api-client';
import { basenameOfPath, normalizeWorkspacePath } from '@orch/api-client/pure';

export function workspaceDisplayName(ws: Pick<WorkspaceRefDto, 'label' | 'workspaceUri'>): string {
  const cleanLabel = ws.label.trim();
  if (cleanLabel) return cleanLabel;
  const path = normalizeWorkspacePath(null, ws.workspaceUri);
  return basenameOfPath(path) || 'Workspace';
}

export function workspaceSecondaryLabel(
  ws: Pick<WorkspaceRefDto, 'repoUrl' | 'workspaceUri'>,
): string {
  const repo = ws.repoUrl?.trim();
  if (repo) {
    return repo
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '');
  }
  return normalizeWorkspacePath(null, ws.workspaceUri);
}
