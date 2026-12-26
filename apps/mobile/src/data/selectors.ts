import { useCallback, useMemo } from 'react';
import type { ModelOptionDto, ThinkingLevel, ThreadSummaryDto, WorkspaceRefDto } from '@orch/api-client';
import { useChatStore } from './chatStore';
import { useSessionStore } from './sessionStore';

export function resolveChatWorkspaceUriSnapshot(): string | null {
  const chat = useChatStore.getState();
  const session = useSessionStore.getState();
  const activeThread = chat.activeThreadId
    ? session.threads.find((t) => t.id === chat.activeThreadId) ?? null
    : null;
  return (
    activeThread?.workspaceUri ??
    session.activeWorkspaceUri ??
    session.workspaces[0]?.workspaceUri ??
    null
  );
}

export function useActiveThread(): ThreadSummaryDto | null {
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  return useSessionStore(
    useCallback(
      (s) => (activeThreadId ? s.threads.find((t) => t.id === activeThreadId) ?? null : null),
      [activeThreadId],
    ),
  );
}

export function useActiveChatModel(): {
  modelId: string;
  model: ModelOptionDto | null;
  thinkingLevel: ThinkingLevel;
} {
  const activeThread = useActiveThread();
  const draftModelId = useChatStore((s) => s.draftModelId);
  const draftThinkingLevel = useChatStore((s) => s.draftThinkingLevel);
  const defaultModelId = useSessionStore((s) => s.defaultModelId);
  const thinkingEffort = useSessionStore((s) => s.thinkingEffort);
  const models = useSessionStore((s) => s.models);

  const modelId = activeThread?.modelId ?? draftModelId ?? defaultModelId;
  const thinkingLevel: ThinkingLevel =
    activeThread?.thinkingLevel ?? draftThinkingLevel ?? thinkingEffort;
  const model = useMemo(
    () => models.find((m) => m.id === modelId) ?? null,
    [models, modelId],
  );

  return { modelId, model, thinkingLevel };
}

export function useChatScreenContext(): {
  activeThread: ThreadSummaryDto | null;
  workspaces: WorkspaceRefDto[];
  resolvedWorkspaceUri: string | null;
  activeWorkspace: WorkspaceRefDto | null;
  modelId: string;
  model: ModelOptionDto | null;
  thinkingLevel: ThinkingLevel;
} {
  const activeThread = useActiveThread();
  const draftModelId = useChatStore((s) => s.draftModelId);
  const draftThinkingLevel = useChatStore((s) => s.draftThinkingLevel);

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const defaultModelId = useSessionStore((s) => s.defaultModelId);
  const thinkingEffort = useSessionStore((s) => s.thinkingEffort);
  const models = useSessionStore((s) => s.models);

  const resolvedWorkspaceUri =
    activeThread?.workspaceUri ??
    activeWorkspaceUri ??
    workspaces[0]?.workspaceUri ??
    null;

  const activeWorkspace = useMemo(
    () =>
      resolvedWorkspaceUri
        ? workspaces.find((w) => w.workspaceUri === resolvedWorkspaceUri) ?? null
        : null,
    [workspaces, resolvedWorkspaceUri],
  );

  const modelId = activeThread?.modelId ?? draftModelId ?? defaultModelId;
  const thinkingLevel: ThinkingLevel =
    activeThread?.thinkingLevel ?? draftThinkingLevel ?? thinkingEffort;
  const model = useMemo(
    () => models.find((m) => m.id === modelId) ?? null,
    [models, modelId],
  );

  return {
    activeThread,
    workspaces,
    resolvedWorkspaceUri,
    activeWorkspace,
    modelId,
    model,
    thinkingLevel,
  };
}
