import type { NavigatorScreenParams } from '@react-navigation/native';
import type { ThreadSummaryDto } from '@orch/api-client';
import type { ArtifactRequest } from '../data/artifactLoader';

export type InspectorTarget =
  | { type: 'files'; workspaceUri: string }
  | { type: 'terminal'; workspaceUri: string }
  | { type: 'work'; runId: string; blockId: string; threadId?: string | null }
  | { type: 'artifact'; request: ArtifactRequest; allowMention?: boolean };

export type HomeTabsParamList = {
  RunsTab: undefined;
  WorkspacesTab: undefined;
  ConnectorsTab: undefined;
};

export type RootStackParamList = {
  Auth: undefined;
  Home: NavigatorScreenParams<HomeTabsParamList> | undefined;
  Search: undefined;
  Workspace: { workspaceUri: string };
  Chat: { threadId?: string } | undefined;
  Inspector: { target: InspectorTarget };
  AccountSheet: undefined;
  AttachmentSheet: undefined;
  ModelSheet: undefined;
  WorkspacePickerSheet: undefined;
  NewWorkspaceSheet: undefined;
  UsageSheet: undefined;
  ContextSheet: undefined;
  ToolRulesSheet: undefined;
  RenameRunSheet: { thread: ThreadSummaryDto };
  UpdateSheet: undefined;
};
