import { useMemo } from 'react';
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
    chat.draftWorkspaceUri ??
    session.activeWorkspaceUri ??
    session.workspaces[0]?.workspaceUri ??
    null
  );
}

export function useActiveThread(): ThreadSummaryDto | null {
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const threads = useSessionStore((s) => s.threads);
  return useMemo(
    () => (activeThreadId ? threads.find((t) => t.id === activeThreadId) ?? null : null),
    [activeThreadId, threads],
  );
}

export function useResolvedChatWorkspaceUri(): string | null {
  const activeThread = useActiveThread();
  const draftWorkspaceUri = useChatStore((s) => s.draftWorkspaceUri);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const firstWorkspaceUri = useSessionStore((s) => s.workspaces[0]?.workspaceUri ?? null);
  return (
    activeThread?.workspaceUri ??
    draftWorkspaceUri ??
    activeWorkspaceUri ??
    firstWorkspaceUri
  );
}

export function useResolvedChatWorkspace(): WorkspaceRefDto | null {
  const uri = useResolvedChatWorkspaceUri();
  const workspaces = useSessionStore((s) => s.workspaces);
  return useMemo(
    () => (uri ? workspaces.find((w) => w.workspaceUri === uri) ?? null : null),
    [workspaces, uri],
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
