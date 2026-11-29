import type { ConversationAgent } from "../../shared/conversation-identity";
import type { WorkspaceFilesTab } from "@/features/workspace-files";
import type { NormalizedUserAttachmentImageEditorOptions } from "@/lib/content-image";
import type {
  ThreadMcpAppSidePanelInput,
  ThreadOpenSubagentPayload,
} from "@/features/local-conversation/thread-stage-types";
import type {
  CodexEvent,
  AutomationCreateInput,
  AutomationUpdateInput,
  CodexSelectedSubagentHydrateResult,
  PanelId,
  WorkbenchTabProjection,
  CodexPromptInput,
} from "@/lib/types";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";

export type ProjectSessionFilesPreviewTab = WorkspaceFilesTab & {
  preview: true;
  readonly previewInstanceId: string;
  kind: "files";
  config: WorkspaceFilesTab["config"] & {
    hostId: string;
    workspaceRoot: string | null;
    cwd: string | null;
    path: string;
  };
};

export type DurableProjectSessionRenderableTab = WorkbenchTabProjection & {
  preview?: true;
};

export type WorkbenchTabProjectionPanelTab =
  | DurableProjectSessionRenderableTab
  | ProjectSessionFilesPreviewTab;

export type SideChatPanelTabStatus = "loading" | "ready" | "expired" | "failed";

/**
 * A temporary side chat of an explicitly attached remote conversation, whose native host owns it.
 * Agent Runtime side chats are durable `side_chat` Scene surfaces instead.
 */
export interface SideChatPanelTab {
  sideChat: true;
  id: string;
  sessionId: string;
  panelId: PanelId;
  leafId?: string;
  parentThreadId: string;
  parentNavigationPath: string;
  threadId: string | null;
  title: string;
  status: SideChatPanelTabStatus;
  errorMessage?: string;
  stateKey: number;
  draftPromptInput?: CodexPromptInput;
  draftAttachmentMode?: "append";
}

/**
 * Starting an Agent Runtime side chat, keyed by the side chat's own Session. Its tab is already a
 * durable surface; this records only what that surface shows until the Session exists and what
 * its first send carries. A retry repeats the same request, so it keeps the same capture.
 */
export interface SideChatCreation {
  readonly sourceSessionId: string;
  readonly request: import("../../shared/agent-runtime-api").AgentRuntimeSideChatCreateInput;
  readonly status: "creating" | "failed" | "ready";
  readonly errorMessage?: string;
  readonly draftPrompt?: string;
  readonly draftPromptInput?: CodexPromptInput;
  readonly draftAttachmentMode?: "append";
  /** The opening message, sent once by the side chat's panel after the Session exists. */
  readonly initialSubmission?: import("../features/conversation-launch/outgoing-message-owner").OutgoingMessageIdentity & {
    readonly acceptedAt: number;
    readonly presentationTicket?: import("../../shared/schemas/agent-runtime-api").CodexTurnPresentationTicket;
  };
}

export interface McpAppPanelTab {
  mcpApp: true;
  id: string;
  sessionId: string;
  projectId: string;
  panelId: PanelId;
  leafId?: string;
  title: string;
  stateKey: number;
  app: ThreadMcpAppSidePanelInput;
}

export interface PlanPanelTab {
  planPanel: true;
  id: "plan";
  sessionId: string;
  projectId: string;
  panelId: "right";
  leafId?: string;
  title: "Plan";
  stateKey: number;
  planKey: string;
  threadId: string;
  turnId: string;
  itemId: string;
  content: string;
  cwd: string | null;
  hideCodeBlocks?: boolean;
}

export interface AutomationPanelTab {
  automationPanel: true;
  id: string;
  sessionId: string;
  projectId: string | null;
  panelId: "right";
  leafId?: string;
  title: string;
  stateKey: number;
  automationId: string | null;
  createInput: AutomationCreateInput | null;
  mode: "open" | "suggested-create" | "suggested-update";
  updateInput: AutomationUpdateInput | null;
}

export interface BackgroundAgentPanelTab {
  backgroundAgent: true;
  id: string;
  sessionId: string;
  projectId: string | null;
  panelId: "right";
  leafId?: string;
  threadId: string;
  title: string;
  stateKey: number;
  subagent: ThreadOpenSubagentPayload;
}

export type SelectedSubagentHydrationState =
  | { status: "pending"; requestId: number; showLoading?: boolean }
  | {
      status: "ready";
      revision: number;
      fidelity: CodexSelectedSubagentHydrateResult["fidelity"];
      checkpoint: string | null;
    };

export interface SubagentsPanelTab {
  subagentsPanel: true;
  id: string;
  sessionId: string;
  projectId: string | null;
  panelId: "right";
  leafId?: string;
  rootThreadId: string;
  selectedThreadId: string | null;
  selectedDisplayName: string | null;
  selectedCanInteract?: boolean;
  /** This provider-owned batch has detail records in place of a child transcript. */
  selectedNativeWork?: ConversationAgent;
  /** The selected thread holds a workflow run, which shows as its plan, never as a chat. */
  selectedWorkflowRun?: true;
  /** The run the selected subagent works for; Back returns to it. */
  selectedWorkflowParent?: { readonly threadId: string; readonly displayName: string };
  selectedHydration: SelectedSubagentHydrationState | null;
  title: "Subagents";
  stateKey: number;
}

export type AgentPanelTab = BackgroundAgentPanelTab | SubagentsPanelTab;

/**
 * Settles only the pending route that still owns this hydration request. A close, Session prune,
 * or newer selection removes that authority, so an old async completion cannot recreate a tab.
 */
export function settlePendingSubagentsPanelTab(
  tabsBySession: Readonly<Record<string, AgentPanelTab[]>>,
  input: {
    readonly sessionId: string;
    readonly tabId: string;
    readonly requestId: number;
    readonly tab: SubagentsPanelTab;
  },
): Record<string, AgentPanelTab[]> {
  const currentTabs = tabsBySession[input.sessionId];
  if (!currentTabs) return tabsBySession;

  const index = currentTabs.findIndex((candidate) => {
    if (!("subagentsPanel" in candidate) || candidate.id !== input.tabId) return false;
    return (
      candidate.selectedHydration?.status === "pending" &&
      candidate.selectedHydration.requestId === input.requestId
    );
  });
  if (index < 0) return tabsBySession;

  const currentTab = currentTabs[index];
  if (!currentTab) return tabsBySession;
  const nextTabs = [...currentTabs];
  nextTabs[index] = {
    ...input.tab,
    stateKey: currentTab.stateKey + 1,
  };
  return {
    ...tabsBySession,
    [input.sessionId]: nextTabs,
  };
}

/**
 * Returns the owning host's Subagents tabs selecting a deleted child to their metadata overview.
 * The panel model owns this route repair so it also covers hidden tabs and the
 * hydration gap before the detail view has mounted an event subscription.
 */
export function routeDeletedSelectedSubagentsToOverview(
  tabsBySession: Readonly<Record<string, AgentPanelTab[]>>,
  deleted: Extract<CodexEvent, { type: "threadDeleted" }>,
  sessionHostIds: ReadonlyMap<string, string | undefined>,
): Record<string, AgentPanelTab[]> {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(tabsBySession).map(([sessionId, tabs]) => {
      if (sessionHostIds.get(sessionId) !== deleted.hostId) return [sessionId, tabs];
      return [
        sessionId,
        tabs.map((tab) => {
          if (!("subagentsPanel" in tab) || tab.selectedThreadId !== deleted.threadId) return tab;
          changed = true;
          return {
            ...tab,
            selectedThreadId: null,
            selectedDisplayName: null,
            selectedCanInteract: false,
            selectedHydration: null,
            stateKey: tab.stateKey + 1,
          } satisfies SubagentsPanelTab;
        }),
      ];
    }),
  );
  return changed ? next : tabsBySession;
}

export interface ProcessOutputPanelTab {
  processOutputPanel: true;
  id: string;
  sessionId: string;
  projectId: string | null;
  panelId: "right";
  leafId?: string;
  threadId: string;
  turnId: string | null;
  itemId: string;
  title: string;
  stateKey: number;
  command: string;
  cwd: string | null;
  terminalSessionId: string | null;
}

export interface ImageEditorPanelTab {
  imageEditor: true;
  id: `image:${string}`;
  sessionId: string;
  projectId: string | null;
  threadId: string | null;
  panelId: "right";
  leafId?: string;
  title: string;
  tooltip: string;
  stateKey: number;
  preview: true;
  pinBehavior: "automatic";
  options: NormalizedUserAttachmentImageEditorOptions;
}

export interface ProcessOutputPanelTarget {
  threadId: string;
  turnId?: string | null;
  itemId: string;
  command: string;
  cwd: string | null;
  terminalSessionId?: string | null;
}

export type ProjectSessionRenderableTab =
  | DurableProjectSessionRenderableTab
  | ProjectSessionFilesPreviewTab
  | SideChatPanelTab
  | McpAppPanelTab
  | PlanPanelTab
  | AutomationPanelTab
  | BackgroundAgentPanelTab
  | SubagentsPanelTab
  | ProcessOutputPanelTab
  | ImageEditorPanelTab;

export function isSideChatPanelTab(tab: ProjectSessionRenderableTab): tab is SideChatPanelTab {
  return "sideChat" in tab && tab.sideChat === true;
}

export function isPanelTabClosable(tab: ProjectSessionRenderableTab): boolean {
  return !isSideChatPanelTab(tab) || tab.status !== "loading";
}

export const EVERY_PANEL: readonly PanelId[] = ["right", "bottom"];
const RIGHT_PANEL: readonly PanelId[] = ["right"];
const NO_PANEL: readonly PanelId[] = [];

/**
 * The panels a tab may be dragged, moved, or split into; none keeps it in place. Placement does
 * not depend on persistence or preview state: durable surfaces, previews, and conversations (side
 * chats, MCP apps) go to either panel, tools that present a right-panel surface stay in the right
 * panel, and a side chat that cannot close yet cannot move either.
 */
export function getPanelTabPlacement(tab: ProjectSessionRenderableTab): readonly PanelId[] {
  if (!isPanelTabClosable(tab)) return NO_PANEL;
  if (!isTransientPanelTab(tab) || isSideChatPanelTab(tab) || isMcpAppPanelTab(tab)) {
    return EVERY_PANEL;
  }
  return RIGHT_PANEL;
}

export function isMcpAppPanelTab(tab: ProjectSessionRenderableTab): tab is McpAppPanelTab {
  return "mcpApp" in tab && tab.mcpApp === true;
}

export function isPlanPanelTab(tab: ProjectSessionRenderableTab): tab is PlanPanelTab {
  return "planPanel" in tab && tab.planPanel === true;
}

export function isAutomationPanelTab(tab: ProjectSessionRenderableTab): tab is AutomationPanelTab {
  return "automationPanel" in tab && tab.automationPanel === true;
}

export function isBackgroundAgentPanelTab(
  tab: ProjectSessionRenderableTab,
): tab is BackgroundAgentPanelTab {
  return "backgroundAgent" in tab && tab.backgroundAgent === true;
}

export function isSubagentsPanelTab(tab: ProjectSessionRenderableTab): tab is SubagentsPanelTab {
  return "subagentsPanel" in tab && tab.subagentsPanel === true;
}

export function isProcessOutputPanelTab(
  tab: ProjectSessionRenderableTab,
): tab is ProcessOutputPanelTab {
  return "processOutputPanel" in tab && tab.processOutputPanel === true;
}

export function isImageEditorPanelTab(
  tab: ProjectSessionRenderableTab,
): tab is ImageEditorPanelTab {
  return "imageEditor" in tab && tab.imageEditor === true;
}

export function isProjectSessionFilesPreviewTab(
  tab: ProjectSessionRenderableTab,
): tab is ProjectSessionFilesPreviewTab {
  return (
    "kind" in tab && tab.kind === "files" && tab.preview === true && "workspaceRoot" in tab.config
  );
}

export function isTransientPanelTab(
  tab: ProjectSessionRenderableTab,
): tab is
  | SideChatPanelTab
  | McpAppPanelTab
  | PlanPanelTab
  | AutomationPanelTab
  | AgentPanelTab
  | ProcessOutputPanelTab
  | ImageEditorPanelTab {
  return (
    isSideChatPanelTab(tab) ||
    isMcpAppPanelTab(tab) ||
    isPlanPanelTab(tab) ||
    isAutomationPanelTab(tab) ||
    isBackgroundAgentPanelTab(tab) ||
    isSubagentsPanelTab(tab) ||
    isProcessOutputPanelTab(tab) ||
    isImageEditorPanelTab(tab)
  );
}

export function isRootThreadRightPanelComposerOverlayEligibleTab(
  tab: ProjectSessionRenderableTab | null,
): boolean {
  if (!tab) return false;
  if (isImageEditorPanelTab(tab)) {
    return (
      tab.options.composerTarget?.placement === "root" ||
      (tab.options.composerTarget === null && tab.threadId !== null)
    );
  }
  if (isTransientPanelTab(tab)) return false;

  return (
    tab.kind === "review" ||
    tab.kind === "browser" ||
    tab.kind === "db_view" ||
    tab.kind === "page_stage" ||
    tab.kind === "page_file" ||
    tab.kind === "skill" ||
    tab.kind === "canvas_stage" ||
    (tab.kind === "image_editor" && tab.config.composerTarget?.placement === "root")
  );
}

export function makeBackgroundAgentPanelTabId(threadId: string): string {
  return `background-agent:${threadId}`;
}

export function makeSubagentsPanelTabId(rootThreadId: string): string {
  return `subagents:${rootThreadId}`;
}

export function makeProcessOutputPanelTabId(threadId: string, itemId: string): string {
  return `process-output:${encodeURIComponent(threadId)}:${encodeURIComponent(itemId)}`;
}

export function makeImageEditorPanelTabId(): `image:${string}` {
  return `image:${crypto.randomUUID()}`;
}

export function updateImageEditorPanelTabTitle(
  tabs: readonly ImageEditorPanelTab[],
  tabId: string,
  title: string,
): ImageEditorPanelTab[] {
  const normalizedTitle = title.trim();
  if (normalizedTitle.length === 0) return [...tabs];
  return tabs.map((tab) =>
    tab.id === tabId && (tab.title !== normalizedTitle || tab.tooltip !== normalizedTitle)
      ? {
          ...tab,
          title: normalizedTitle,
          tooltip: normalizedTitle,
        }
      : tab,
  );
}

export function resolveProcessOutputPanelTitle(command: string): string {
  const trimmed = command.trim();
  return trimmed.length > 0 ? trimmed : "Process output";
}

export function getSideChatTabTitle(index: number): string {
  return index === 1 ? "Side chat" : `Side chat ${index}`;
}

/** An accepted message names only its still-open side tab, without changing its draft identity. */
export function updateSideChatPanelTabTitle(
  tabs: SideChatPanelTab[],
  tabId: string,
  title: string,
): SideChatPanelTab[] {
  if (!title.trim() || !tabs.some((tab) => tab.id === tabId && tab.title !== title)) return tabs;
  return tabs.map((tab) => (tab.id === tabId ? { ...tab, title } : tab));
}

export function buildSideChatParentNavigationPath(
  session: WorkbenchSessionRenderProjection,
  parentThreadId: string,
): string {
  const sessionPath = `session:${session.id}/thread:${parentThreadId}`;
  return session.projectId === null ? sessionPath : `project:${session.projectId}/${sessionPath}`;
}
