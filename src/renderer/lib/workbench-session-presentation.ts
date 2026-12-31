import { NEW_CHAT_TITLE } from "../../shared/session-title";
import type {
  PanelId,
  ProjectSession,
  ProjectSessionSummary,
  WorkbenchPanelState,
  WorkbenchTabProjection,
} from "../../shared/types";
import type { WorkbenchSceneSnapshot } from "../../shared/workbench-scene";
import { presentWorkbenchSessionDomainWithScene } from "./workbench-scene-presentation";

/**
 * A Project Session is Core-owned domain state. Its Workbench view belongs to
 * one Window Session. Keeping both records named prevents callers from
 * accidentally treating panel placement as server state.
 */
export interface WorkbenchSessionPresentation {
  readonly domain: ProjectSession;
  readonly scene: WorkbenchSceneSnapshot;
}

/**
 * Read-only compatibility projection for leaf views that have not yet adopted
 * WorkbenchSessionPresentation. Never pass this projection to a mutation API.
 */
export type WorkbenchSessionRenderProjection = ProjectSession & {
  /** Moves and first sends need the Session Core admits, even while its composer is ready. */
  readonly draftConfirmation?: Promise<ProjectSession>;
  panels: Record<PanelId, WorkbenchPanelState>;
  tabs: WorkbenchTabProjection[];
};

/** Panel projection can describe a restored Scene before its exact Session detail is hydrated. */
export type WorkbenchSessionPanelProjection = Pick<
  WorkbenchSessionRenderProjection,
  "id" | "panels" | "tabs"
> & {
  readonly projectId?: string | null;
};

export function projectSessionSummaryToDomain(
  summary: ProjectSessionSummary,
  current?: ProjectSession,
): ProjectSession {
  const thread = summary.thread
    ? current?.thread?.threadId === summary.thread.threadId
      ? { ...current.thread, ...summary.thread }
      : {
          ...summary.thread,
          executionProfile: null,
          managedWorktreePath: null,
          projectlessOutputDirectory: null,
          projectlessWorkspaceBrowserRoot: null,
        }
    : null;

  return {
    ...summary,
    thread,
  };
}

export function presentWorkbenchSession(
  presentation: WorkbenchSessionPresentation,
): WorkbenchSessionRenderProjection {
  return presentWorkbenchSessionDomainWithScene(presentation.domain, presentation.scene);
}

/** A window can present the composer before Core creates the Session. */
export function createDraftSession(projectId: string | null, id: string): ProjectSession {
  const timestamp = new Date(0).toISOString();
  return {
    id,
    projectId,
    noThreadFallbackTitle: NEW_CHAT_TITLE,
    displayTitle: NEW_CHAT_TITLE,
    activityAt: 0,
    managed: false,
    pinned: false,
    pinnedOrder: null,
    archived: false,
    archivedAt: null,
    snooze: null,
    wokeAt: null,
    pageTurn: null,
    canManage: true,
    canStop: true,
    unread: false,
    thread: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}
