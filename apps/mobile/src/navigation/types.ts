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
  Chat: { threadId?: string; workspaceUri?: string | null } | undefined;
  Inspector: { target: InspectorTarget };
  AccountSheet: undefined;
  AttachmentSheet: { workspaceUri?: string | null } | undefined;
  ModelSheet: undefined;
  WorkspacePickerSheet: undefined;
  NewWorkspaceSheet: { returnToChat?: boolean } | undefined;
  UsageSheet: undefined;
  ToolRulesSheet: undefined;
  RunActionsSheet: { thread: ThreadSummaryDto };
  RenameRunSheet: { thread: ThreadSummaryDto };
  ChatMenuSheet: undefined;
  UpdateSheet: undefined;
};
