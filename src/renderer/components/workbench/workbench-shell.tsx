import { isRemoteSpace } from "@/lib/renderer-space";
import { getWorkbenchSceneReturnLocation } from "../../../shared/workbench-layout";
import { getIntl, useIntl } from "@/lib/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useApplicationReady } from "@/bootstrap/application-surface";
import { WorkbenchRuntime } from "./workbench-runtime";
import { useProjects } from "@/lib/use-projects";
import { beginWorkbenchFocus } from "@/lib/workbench-focus-landing";
import { useWorkbenchWindowState } from "@/lib/use-workbench-window-state";
import { useWorkbenchProfilePreferences } from "@/lib/use-workbench-profile-preferences";
import {
  shouldUseRendererWorkbenchCommandFallback,
  useWorkbenchShortcuts,
} from "@/lib/use-workbench-shortcuts";
import { useCommandKeymapState } from "@/lib/use-command-keymap-state";
import {
  openWorkbenchWindow,
  type OpenPageInNewWindowHandler,
} from "@/lib/workbench-shell-operations";
import {
  reminderOpenToPageDeepLink,
  useWorkbenchCommandIngress,
  type WorkbenchIncomingNodexLink,
  type WorkbenchPageDeepLinkRequest,
  type WorkbenchReminderOpenRequest,
  type WorkbenchSessionDeepLinkRequest,
  type WorkbenchViewDeepLinkRequest,
} from "@/lib/use-workbench-command-ingress";
import { registerAppCloseFlushHandler } from "@/lib/app-close-flush";
import { flushSkillFiles } from "@/features/skills/skill-file-lifecycle";
import { workspaceTextDocumentRegistry } from "@/features/workspace-files/workspace-text-document-controller";
import { documentSessionRegistry } from "@/lib/document-session-registry";
import { flushContentInteractionHistories } from "@/lib/content-interaction-history";
import { canvasSceneSurfaceRegistry } from "@/lib/canvas-scene-surface-runtime";
import { useSessionOpenUsage } from "@/lib/use-session-open-usage";
import { useWindowSessionLayoutPersistence } from "@/lib/use-window-session-layout-persistence";
import type { OpenPageStageOptions } from "@/components/board/open-page-stage";
import type { PageStageSessionSnapshot } from "@/components/board/page-stage/types";
import type {
  Project,
  ProjectCreateInput,
  ProjectOrderInput,
  ProjectPinnedInput,
  ProjectPinnedOrderInput,
  ProjectUpdateInput,
  WindowSessionBootstrap,
} from "@/lib/types";
import { WorkbenchLayoutSnapshotSchema } from "../../../shared/schemas/workbench-layout";
import { CAPTURE_TO_INBOX_COMMAND_ID } from "../../../shared/workbench-commands";
import { toast } from "@/components/ui/toast";

const WORKBENCH_V2_FLAG_KEY = "workbenchV2";

function readWorkbenchV2Flag(): boolean {
  try {
    return localStorage.getItem(WORKBENCH_V2_FLAG_KEY) !== "false";
  } catch {
    return true;
  }
}

function findProjectById(projects: readonly Project[], projectId: string | null): Project | null {
  if (!projectId) return null;
  return projects.find((project) => project.id === projectId) ?? null;
}

function readProjectQueryParam(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = new URL(window.location.href).searchParams.get("project")?.trim();
    return value || null;
  } catch {
    return null;
  }
}

function replaceProjectQueryParam(projectId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("project") === projectId) return;
    if (projectId) url.searchParams.set("project", projectId);
    else url.searchParams.delete("project");
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  } catch {
    // Ignore URL replacement failures; state reconciliation still selects the canonical project.
  }
}

export function WorkbenchShell({
  windowSessionBootstrap,
}: {
  windowSessionBootstrap: WindowSessionBootstrap;
}) {
  const intl = useIntl();
  const workbenchV2Enabled = readWorkbenchV2Flag();
  const initialWindowLayoutSnapshot = useMemo(() => {
    const layout = WorkbenchLayoutSnapshotSchema.parse(windowSessionBootstrap.session.layout);
    if (!isRemoteSpace()) return layout;
    const { customize, ...scenesByOwnerKey } = layout.scenesByOwnerKey;
    const location =
      getWorkbenchSceneReturnLocation(layout.location).kind === "customize"
        ? layout.homeLocation
        : layout.location;
    return customize || location !== layout.location
      ? { ...layout, location, scenesByOwnerKey }
      : layout;
  }, [windowSessionBootstrap.session.layout]);
  const workbenchWindow = useWorkbenchWindowState(initialWindowLayoutSnapshot);
  const windowOwner = workbenchWindow.owner;
  useLayoutEffect(() => {
    const url = new URL(window.location.href);
    const sessionId = url.searchParams.get("focusChat");
    if (!sessionId) return;
    url.searchParams.delete("focusChat");
    window.history.replaceState(window.history.state, "", url);
    const location = windowOwner.read().windowState.location;
    if (location.kind === "session" && location.sessionId === sessionId)
      windowOwner.focusLanding.request({ kind: "session", sessionId }, undefined, {
        waitForWindow: true,
      });
  }, [windowOwner]);
  const {
    projects,
    hasMoreProjects,
    loadingMoreProjects,
    loadMoreProjectsFailed,
    loadMoreProjects,
    loading,
    error: projectsError,
    refresh: refreshProjects,
    createProjectOrThrow,
    archiveProject,
    updateProjectOrThrow,
    reorderProjects,
    setProjectPinned,
    setPinnedProjectOrder,
    projectCatalogRenderToken,
    markProjectCatalogRendered,
  } = useProjects();
  useApplicationReady(!loading && !workbenchV2Enabled);
  useLayoutEffect(() => {
    if (projectCatalogRenderToken === null) return;
    markProjectCatalogRendered(projectCatalogRenderToken);
  }, [markProjectCatalogRendered, projectCatalogRenderToken]);
  const {
    sidebar,
    recentPageSessions,
    setSidebarCollapsed,
    setSidebarWidth,
    setSidebarCollapsibleSectionCollapsed,
    setSidebarListExtraPages,
    setSidebarChatOrder,
    setSidebarOrganize,
    rememberHomeScope,
    setSidebarHiddenShelves,
    setSidebarPreviewLines,
    setSidebarProjectsPerRow,
    setSidebarAutoSettleDays,
    recordRecentPageLeave,
  } = useWorkbenchProfilePreferences();
  const projectOrder = useMemo(() => projects.map((project) => project.id), [projects]);
  const setDbProjectState = workbenchWindow.selectProject;
  const [projectPickerOpenTick, setProjectPickerOpenTick] = useState(0);
  const pageStageCloseRef = useRef<(() => Promise<void>) | null>(null);
  const pageStagePersistRef = useRef<(() => Promise<void>) | null>(null);
  const pageStageSessionSnapshotRef = useRef<PageStageSessionSnapshot | null>(null);

  const [pendingDeepLinkOpen, setPendingDeepLinkOpen] = useState<{
    projectId: string;
    pageId: string;
  } | null>(null);
  const [incomingNodexLink, setIncomingNodexLink] = useState<WorkbenchIncomingNodexLink | null>(
    null,
  );
  const reconciledProjectQueryRef = useRef<string | null>(null);

  useEffect(() => {
    if (projects.length === 0) return;
    const queryProjectId = readProjectQueryParam();
    if (!queryProjectId || reconciledProjectQueryRef.current === queryProjectId) return;
    const project = findProjectById(projects, queryProjectId);
    if (!project) return;
    reconciledProjectQueryRef.current = queryProjectId;
    setDbProjectState(project.id);
    replaceProjectQueryParam(project.id);
  }, [projects, setDbProjectState]);

  useSessionOpenUsage(workbenchWindow.owner);

  const { flush: flushWindowSessionLayout } = useWindowSessionLayoutPersistence({
    sessionId: windowSessionBootstrap.session.id,
    initialRevision: windowSessionBootstrap.session.layoutRevision,
    initialLayout: initialWindowLayoutSnapshot,
    owner: workbenchWindow.owner,
  });

  useEffect(() => {
    return registerAppCloseFlushHandler(async () => {
      await flushContentInteractionHistories();
      await pageStagePersistRef.current?.();
      await documentSessionRegistry.persistAll();
      await canvasSceneSurfaceRegistry.persistAllDurable();
      await workspaceTextDocumentRegistry.flushAll();
      await flushSkillFiles();
      await flushWindowSessionLayout();
    });
  }, [flushWindowSessionLayout]);

  const handleCreateProject = useCallback(
    async (input: ProjectCreateInput) => {
      const result = await createProjectOrThrow(input);
      if (result) {
        setDbProjectState(result.id);
      }
      return result;
    },
    [createProjectOrThrow, setDbProjectState],
  );

  const handleArchiveProject = useCallback(
    async (projectId: string) => await archiveProject(projectId),
    [archiveProject],
  );

  const handleUpdateProject = useCallback(
    async (projectId: string, updates: ProjectUpdateInput) =>
      await updateProjectOrThrow(projectId, updates),
    [updateProjectOrThrow],
  );

  const handleReorderProjects = useCallback(
    async (input: ProjectOrderInput) => await reorderProjects(input),
    [reorderProjects],
  );

  const handleSetProjectPinned = useCallback(
    async (projectId: string, input: ProjectPinnedInput) =>
      await setProjectPinned(projectId, input),
    [setProjectPinned],
  );

  const handleSetPinnedProjectOrder = useCallback(
    async (input: ProjectPinnedOrderInput) => await setPinnedProjectOrder(input),
    [setPinnedProjectOrder],
  );

  const recordPageLeave = useCallback(
    (snapshot: PageStageSessionSnapshot) => {
      recordRecentPageLeave(snapshot.projectId, snapshot.pageId, snapshot.titleSnapshot);
    },
    [recordRecentPageLeave],
  );

  const handlePageDeepLinkHandled = useCallback(
    (payload: { projectId: string; pageId: string }) => {
      setPendingDeepLinkOpen((current) => {
        if (!current) return null;
        if (current.projectId !== payload.projectId || current.pageId !== payload.pageId) {
          return current;
        }
        return null;
      });
    },
    [],
  );

  const handleOpenProjectPicker = useCallback(() => {
    setProjectPickerOpenTick((tick) => tick + 1);
  }, []);

  const { landOnScene } = workbenchWindow;
  const navigateToProject = useCallback(
    (projectId: string) => {
      const focus = beginWorkbenchFocus();
      setDbProjectState(projectId);
      landOnScene("composer", focus);
    },
    [landOnScene, setDbProjectState],
  );

  const navigateToProjectIndex = useCallback(
    (index: number) => {
      const projectId = projectOrder[index];
      if (!projectId) return;
      navigateToProject(projectId);
    },
    [navigateToProject, projectOrder],
  );

  const navigateToPage = useCallback(
    async (
      projectId: string,
      pageId: string,
      _titleSnapshot?: string,
      options?: OpenPageStageOptions & {
        setDbProjectId?: string;
        activePagesTabId?: string;
        activeRecentSessionId?: string | null;
      },
    ) => {
      setPendingDeepLinkOpen({ projectId, pageId });
      setDbProjectState(options?.setDbProjectId ?? projectId);
    },
    [setDbProjectState],
  );

  // Links from the system, reminders and other windows open through the reference router.
  const handlePageDeepLinkOpen = useCallback((request: WorkbenchPageDeepLinkRequest) => {
    setIncomingNodexLink({
      destination: {
        kind: "page",
        pageId: request.pageId,
        ...(request.blockId ? { blockId: request.blockId } : {}),
      },
      projectId: request.projectId,
    });
  }, []);

  const handleReminderOpen = useCallback(
    (request: WorkbenchReminderOpenRequest) => {
      handlePageDeepLinkOpen(reminderOpenToPageDeepLink(request));
    },
    [handlePageDeepLinkOpen],
  );

  const handleSessionDeepLinkOpen = useCallback((request: WorkbenchSessionDeepLinkRequest) => {
    setIncomingNodexLink({
      destination: { kind: "session", sessionId: request.sessionId },
      projectId: request.projectId,
    });
  }, []);

  const handleViewDeepLinkOpen = useCallback((request: WorkbenchViewDeepLinkRequest) => {
    setIncomingNodexLink({
      destination: { kind: "view", viewId: request.viewId },
      projectId: request.projectId,
    });
  }, []);

  const flushBeforeWindowClone = useCallback(async () => {
    await pageStagePersistRef.current?.();
    await flushWindowSessionLayout();
  }, [flushWindowSessionLayout]);

  const handleRequestNewWindow = useCallback(async () => {
    await flushBeforeWindowClone();
    await openWorkbenchWindow({});
  }, [flushBeforeWindowClone]);

  const workbenchCommands = useWorkbenchCommandIngress({
    onReminderOpen: handleReminderOpen,
    onPageDeepLinkOpen: handlePageDeepLinkOpen,
    onSessionDeepLinkOpen: handleSessionDeepLinkOpen,
    onViewDeepLinkOpen: handleViewDeepLinkOpen,
    onRequestNewWindow: () => {
      void handleRequestNewWindow();
    },
  });

  const handleOpenPageInNewWindow = useCallback<OpenPageInNewWindowHandler>(
    (page, pageDestination) => {
      void flushBeforeWindowClone()
        .then(() => openWorkbenchWindow({ page, pageDestination }))
        .catch((error: unknown) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "workbench.workbenchShell.openPageInWindowFailed",
                  defaultMessage: "Could not open Page in a new window",
                }),
          );
        });
    },
    [flushBeforeWindowClone],
  );

  const handleOpenContentSearch = useCallback(() => {
    workbenchCommands.openContentSearch("keyboard_shortcut");
  }, [workbenchCommands]);

  const handleOpenProjectSessionInNewWindow = useCallback(
    async (session: { id: string; projectId: string | null }) => {
      await flushBeforeWindowClone();
      await openWorkbenchWindow({
        activeProjectSessionId: session.id,
        activeProjectId: session.projectId,
        focus: "composer",
      });
    },
    [flushBeforeWindowClone],
  );

  const commandKeymapQuery = useCommandKeymapState();

  useWorkbenchShortcuts({
    projectOrder,
    switchToProjectIndex: navigateToProjectIndex,
    onRequestNewWindow: window.api?.onRequestNewWindow
      ? undefined
      : () => {
          void handleRequestNewWindow();
        },
    onRequestCommandPalette: workbenchCommands.openCommandPalette,
    onRequestGoToPages: workbenchCommands.goToPages,
    onRequestGoToInsights: workbenchCommands.goToInsights,
    onRequestGoToSettled: workbenchCommands.goToSettled,
    onRequestGoToSettings: workbenchCommands.goToSettings,
    onRequestLatestToastAction: toast.runLatestAction,
    onRequestContentSearch: handleOpenContentSearch,
    onRequestSettingsToggle: workbenchCommands.toggleSettings,
    onRequestKeyboardShortcuts: workbenchCommands.openKeyboardShortcuts,
    onRequestInboxCapture: () =>
      workbenchCommands.execute({
        commandId: CAPTURE_TO_INBOX_COMMAND_ID,
        source: "keyboard_shortcut",
      }),
    navigateBack: (source) => {
      workbenchCommands.navigate("back", source);
    },
    navigateForward: (source) => {
      workbenchCommands.navigate("forward", source);
    },
    onToggleSidebar: workbenchCommands.toggleSidebar,
    onRequestRenameThread: workbenchCommands.renameThread,
    onRequestWorkbenchCommand: shouldUseRendererWorkbenchCommandFallback(
      Boolean(window.api?.onWorkbenchCommand),
    )
      ? (commandId) => workbenchCommands.execute({ commandId, source: "keyboard_shortcut" })
      : undefined,
    commandKeymapState: commandKeymapQuery.data,
  });

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-(--background)">
        <div className="text-sm text-(--foreground-secondary)">
          {intl.formatMessage({
            id: "workbench.workbenchShell.loading",
            defaultMessage: "Loading...",
          })}
        </div>
      </div>
    );
  }

  if (!workbenchV2Enabled) {
    return (
      <div className="flex h-screen items-center justify-center bg-(--background) text-sm text-(--foreground-secondary)">
        {intl.formatMessage({
          id: "workbench.workbenchShell.workbenchDisabled",
          defaultMessage:
            "workbenchV2 is disabled. Set localStorage `workbenchV2=true` to use the new shell.",
        })}
      </div>
    );
  }

  return (
    <WorkbenchRuntime
      windowSessionId={windowSessionBootstrap.session.id}
      initialWindowLayoutSnapshot={initialWindowLayoutSnapshot}
      projects={projects}
      hasMoreProjects={hasMoreProjects}
      loadingMoreProjects={loadingMoreProjects}
      loadMoreProjectsFailed={loadMoreProjectsFailed}
      onLoadMoreProjects={loadMoreProjects}
      projectCatalogError={projectsError}
      onRetryProjects={refreshProjects}
      recentPageSessions={recentPageSessions}
      sidebar={sidebar}
      pageStageCloseRef={pageStageCloseRef}
      pageStagePersistRef={pageStagePersistRef}
      pendingPageDeepLinkOpen={pendingDeepLinkOpen}
      onPageDeepLinkHandled={handlePageDeepLinkHandled}
      incomingNodexLink={incomingNodexLink}
      onOpenProjectSessionInNewWindow={handleOpenProjectSessionInNewWindow}
      onOpenPageInNewWindow={handleOpenPageInNewWindow}
      openPageStage={navigateToPage}
      setSidebarCollapsed={setSidebarCollapsed}
      setSidebarWidth={setSidebarWidth}
      setSidebarCollapsibleSectionCollapsed={setSidebarCollapsibleSectionCollapsed}
      setSidebarListExtraPages={setSidebarListExtraPages}
      setSidebarChatOrder={setSidebarChatOrder}
      setSidebarOrganize={setSidebarOrganize}
      rememberHomeScope={rememberHomeScope}
      setSidebarHiddenShelves={setSidebarHiddenShelves}
      setSidebarPreviewLines={setSidebarPreviewLines}
      setSidebarProjectsPerRow={setSidebarProjectsPerRow}
      setSidebarAutoSettleDays={setSidebarAutoSettleDays}
      onLeavePageStage={recordPageLeave}
      pageStageSessionSnapshotRef={pageStageSessionSnapshotRef}
      onRequestProjectPickerOpen={handleOpenProjectPicker}
      projectPickerOpenTick={projectPickerOpenTick}
      taskSearchOpenTick={0}
      threadSearchOpenTick={0}
      onRegisterCommandPort={workbenchCommands.register}
      onCreateProject={handleCreateProject}
      onArchiveProject={handleArchiveProject}
      onUpdateProject={handleUpdateProject}
      onReorderProjects={handleReorderProjects}
      onSetProjectPinned={handleSetProjectPinned}
      onSetPinnedProjectOrder={handleSetPinnedProjectOrder}
      commandKeymapState={commandKeymapQuery.data}
    />
  );
}
