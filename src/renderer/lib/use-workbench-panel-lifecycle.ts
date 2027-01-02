import { makeWorkbenchSceneKey } from "../../shared/workbench-scene";
import { beginWorkbenchFocus, panelTabFocusTarget } from "./workbench-focus-landing";
import { getIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import {
  useLayoutEffect,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type MutableRefObject,
} from "react";
import { toast } from "@/components/ui/toast";
import {
  materializeWorkbenchImageEditorSurfaceConfig,
  trackImageEditorPinOutcome,
} from "@/lib/content-image";
import { requestTerminalFocus, terminalHoldsFocus } from "./terminal-focus";
import { terminalSessionStore } from "./terminal-session-store";
import { makeWorkbenchSessionPanelSlotKey } from "./workbench-panel-slot-key";
import { resolveSameLeafInsertionIndex } from "@/components/workbench/panel-tab-dnd";
import {
  makePinnedPreviewTabCreateInput,
  sameWorkbenchPreviewInstance,
} from "./workbench-panel-preview";
import { resolveSessionPanelActiveLeafId } from "./workbench-panel-placement";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import type { WorkbenchPanelController } from "./use-workbench-panel-controller";
import type { ExecuteWorkbenchUiCommand } from "./use-workbench-scene-commands";
import type { WorkbenchWindowOwner } from "./workbench-window-owner";
import type { WorkbenchSessionRenderProjection } from "./workbench-session-presentation";
import type { ThreadStageActions } from "@/features/local-conversation";
import type {
  WorkbenchPanelSplitSide,
  WorkbenchTabCreateInput,
  WorkbenchTabProjection,
} from "./types";

type ProjectSession = WorkbenchSessionRenderProjection;
interface WorkbenchPanelLifecycleInput {
  readonly activeSession: ProjectSession | null;
  readonly controller: WorkbenchPanelController;
  readonly createSessionViewTab: (
    input: WorkbenchTabCreateInput,
  ) => Promise<WorkbenchTabProjection | null>;
  readonly pinningPreviewTabIdsRef: MutableRefObject<Set<string>>;
  readonly executeSceneCommand: ExecuteWorkbenchUiCommand;
  readonly windowOwner: WorkbenchWindowOwner;
}

/** UI intent adapter for the same owner-addressed executor used by Agent commands. */
export function useWorkbenchPanelLifecycle({
  activeSession,
  controller,
  createSessionViewTab,
  pinningPreviewTabIdsRef,
  executeSceneCommand,
  windowOwner,
}: WorkbenchPanelLifecycleInput) {
  const panelControllerRef = useRef(controller);
  useLayoutEffect(() => {
    panelControllerRef.current = controller;
  }, [controller]);
  const { imageEditorTabsBySession, planTabsBySession } = controller;
  const readPresentation = useCallback(
    () =>
      activeSession
        ? readWorkbenchAgentContext(windowOwner.read(), {
            kind: "session",
            sessionId: activeSession.id,
          })
        : null,
    [activeSession, windowOwner],
  );
  const execute = useCallback(
    async (
      command: Parameters<ExecuteWorkbenchUiCommand>[1],
      options?: Parameters<ExecuteWorkbenchUiCommand>[2],
    ) => {
      if (!activeSession) return null;
      return executeSceneCommand(
        { kind: "session", sessionId: activeSession.id },
        command,
        options,
      );
    },
    [activeSession, executeSceneCommand],
  );

  const updateActivePanel = useCallback(
    async (input: Partial<ProjectSession["panel"]>) => {
      const receipt = await execute({
        kind: "set_panel_state",
        ...(input.side === undefined ? {} : { side: input.side }),
        ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
        ...(input.size === undefined ? {} : { size: input.size }),
      });
      return receipt && !receipt.error ? activeSession : null;
    },
    [activeSession, execute],
  );
  const setActivePanelCollapsed = useCallback(
    (collapsed: boolean) => updateActivePanel({ collapsed }),
    [updateActivePanel],
  );
  const clearPanelPreviewTab = useCallback((sessionId: string, leafId?: string | null) => {
    panelControllerRef.current.updatePreviewTabsByPanel((current) => {
      const keys = leafId
        ? [
            makeWorkbenchSessionPanelSlotKey(sessionId, leafId),
            makeWorkbenchSessionPanelSlotKey(sessionId),
          ]
        : [makeWorkbenchSessionPanelSlotKey(sessionId)];
      if (!keys.some((key) => key in current)) return current;
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });
  }, []);
  const selectPanelTab = useCallback(
    async (tabId: string) => {
      await execute({ kind: "activate_tab", tabId });
    },
    [execute],
  );
  const reorderTabs = useCallback(
    async (tabId: string, targetIndex: number, leafId?: string) => {
      const presentation = readPresentation();
      const group = presentation?.groups.find((candidate) =>
        leafId ? candidate.groupId === leafId : candidate.tabIds.includes(tabId),
      );
      if (!group) return;
      const nextIndex = resolveSameLeafInsertionIndex({
        tabIds: group.tabIds,
        sourceTabId: tabId,
        targetIndex,
      });
      if (nextIndex === null || group.tabIds.indexOf(tabId) === nextIndex) return;
      const tabIds = group.tabIds.filter((id) => id !== tabId);
      tabIds.splice(nextIndex, 0, tabId);
      await execute({ kind: "reorder_tabs", groupId: group.groupId, tabIds });
    },
    [execute, readPresentation],
  );
  const closeTab = useCallback(
    async (
      tabId: string,
      options: {
        preserveEmptyLeafIds?: string[];
        preferredActiveLeafId?: string | null;
        preferredActiveTabId?: string | null;
      } = {},
    ) => {
      await execute(
        { kind: "close_tab", tabId },
        { remove: { ...options, preferredActiveSurfaceId: options.preferredActiveTabId } },
      );
    },
    [execute],
  );
  const closeEphemeralPanelTab = useCallback(
    async (tabId: string, replacementTabId: string | null = null): Promise<boolean> => {
      const tab = readPresentation()?.tabs.find((candidate) => candidate.tabId === tabId);
      if (!tab?.auxiliary) return false;
      const receipt = await execute(
        { kind: "close_tab", tabId },
        replacementTabId ? { remove: { preferredActiveSurfaceId: replacementTabId } } : undefined,
      );
      return Boolean(receipt && !receipt.error);
    },
    [execute, readPresentation],
  );
  const closeExitedTerminalTab = useEffectEvent(async (terminalSessionId: string) => {
    const tab = readPresentation()?.tabs.find(
      (candidate) =>
        candidate.surface?.kind === "terminal" &&
        candidate.surface.config.terminalSessionId === terminalSessionId,
    );
    if (!tab) return;
    const heldFocus = terminalHoldsFocus(terminalSessionId);
    const focus = heldFocus ? beginWorkbenchFocus() : null;
    const location = windowOwner.read().windowState.location;
    await closeTab(tab.tabId);
    if (!focus || focus.moved() || windowOwner.read().windowState.location !== location) return;
    // The cursor was in the shell that ended, so it moves on rather than dropping to the page.
    const presentation = readPresentation();
    const selectedTabId = presentation?.groups.find(
      (group) => group.groupId === tab.groupId,
    )?.selectedTabId;
    const next = presentation?.tabs.find((candidate) => candidate.tabId === selectedTabId);
    if (next?.surface?.kind === "terminal") requestTerminalFocus(next.surface);
    else if (next && presentation && tab.groupId)
      windowOwner.focusLanding.request(
        panelTabFocusTarget(
          makeWorkbenchSceneKey(presentation.sceneOwner),
          tab.groupId,
          next.tabId,
        ),
        focus,
      );
    else windowOwner.landOnScene("composer", focus);
  });
  useEffect(() => {
    terminalSessionStore.ensureEventSubscriptions();
    return terminalSessionStore.subscribeExit((event) => {
      void closeExitedTerminalTab(event.sessionId);
    });
  }, []);
  const closePlanSidePanel = useCallback<NonNullable<ThreadStageActions["onClosePlanSidePanel"]>>(
    async (input) => {
      if (!activeSession) return;
      const plan = planTabsBySession[activeSession.id]?.find(
        (tab) => tab.id === "plan" && tab.planKey === input.planKey,
      );
      if (plan) await closeEphemeralPanelTab(plan.id);
    },
    [activeSession, closeEphemeralPanelTab, planTabsBySession],
  );
  const pinPreviewTab = async (tabId: string, leafId?: string) => {
    if (!activeSession) return;
    const targetLeafId =
      leafId ??
      readPresentation()?.tabs.find((tab) => tab.tabId === tabId)?.groupId ??
      resolveSessionPanelActiveLeafId(activeSession);
    const imagePreview = (imageEditorTabsBySession[activeSession.id] ?? []).find(
      (tab) =>
        tab.id === tabId && tab.preview === true && (tab.leafId ?? targetLeafId) === targetLeafId,
    );
    if (imagePreview) {
      if (pinningPreviewTabIdsRef.current.has(tabId)) return;
      pinningPreviewTabIdsRef.current.add(tabId);
      await runWithCleanup(
        async () => {
          const config = await materializeWorkbenchImageEditorSurfaceConfig(imagePreview.options);
          if (!config) {
            trackImageEditorPinOutcome({
              entrypoint: imagePreview.options.entrypoint,
              imageSource: imagePreview.options.imageSource,
              outcome: "failed",
              reason: "asset-materialization",
            });
            toast.danger(
              getIntl().formatMessage({
                id: "lib.useWorkbenchPanelLifecycle.toast.keepImageTabFailed",
                defaultMessage: "Could not keep this image tab open",
              }),
            );
            return;
          }
          const created = await createSessionViewTab({
            sessionId: activeSession.id,
            targetLeafId,
            clientTabId: imagePreview.id,
            title: imagePreview.title,
            kind: "image_editor",
            config,
          });
          if (!created) {
            trackImageEditorPinOutcome({
              entrypoint: imagePreview.options.entrypoint,
              imageSource: imagePreview.options.imageSource,
              outcome: "failed",
              reason: "scene-create",
            });
            toast.danger(
              getIntl().formatMessage({
                id: "lib.useWorkbenchPanelLifecycle.toast.keepImageTabFailed",
                defaultMessage: "Could not keep this image tab open",
              }),
            );
            return;
          }
          panelControllerRef.current.removeEphemeralTab({
            sessionId: activeSession.id,
            leafId: targetLeafId,
            tabId,
          });
          trackImageEditorPinOutcome({
            entrypoint: imagePreview.options.entrypoint,
            imageSource: imagePreview.options.imageSource,
            outcome: "pinned",
          });
        },
        {
          cleanup: () => {
            pinningPreviewTabIdsRef.current.delete(tabId);
          },
        },
      );
      return;
    }
    const previewTabsByPanel = windowOwner.read().ephemeralPanels.previewTabsByPanel;
    const previewTab =
      previewTabsByPanel[makeWorkbenchSessionPanelSlotKey(activeSession.id, targetLeafId)] ??
      previewTabsByPanel[makeWorkbenchSessionPanelSlotKey(activeSession.id)];
    if (!previewTab || previewTab.id !== tabId) return;
    if (pinningPreviewTabIdsRef.current.has(tabId)) return;

    pinningPreviewTabIdsRef.current.add(tabId);
    await runWithCleanup(
      async () => {
        panelControllerRef.current.durable.activateTab(activeSession, targetLeafId);
        const createInput = makePinnedPreviewTabCreateInput(
          activeSession,
          targetLeafId,
          previewTab,
        );
        const created = await createSessionViewTab(createInput);
        if (!created) return;
        const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id, targetLeafId);
        panelControllerRef.current.updatePreviewTabsByPanel((current) => {
          if (!sameWorkbenchPreviewInstance(current[slotKey], previewTab)) return current;
          const next = { ...current };
          delete next[slotKey];
          return next;
        });
      },
      {
        cleanup: () => {
          pinningPreviewTabIdsRef.current.delete(tabId);
        },
      },
    );
  };

  const moveTabToPanel = useCallback(
    async (
      tabId: string,
      targetLeafId?: string,
      targetIndex?: number,
      splitTarget?: { leafId: string; side: WorkbenchPanelSplitSide },
    ) => {
      const presentation = readPresentation();
      const groupId = splitTarget?.leafId ?? targetLeafId ?? presentation?.panel.activeGroupId;
      if (!groupId || !presentation) return;
      const group = presentation.groups.find((candidate) => candidate.groupId === groupId);
      if (!group) return;
      const index = splitTarget
        ? 0
        : Math.min(
            targetIndex ?? group.tabIds.length,
            group.tabIds.filter((id) => id !== tabId).length,
          );
      await execute({
        kind: "move_tab",
        tabId,
        groupId,
        index,
        ...(splitTarget ? { splitSide: splitTarget.side } : {}),
      });
    },
    [execute, readPresentation],
  );
  const splitPanelGroup = useCallback(
    async (leafId: string, side: WorkbenchPanelSplitSide, tabId?: string) => {
      await execute({
        kind: "split_group",
        groupId: leafId,
        side,
        ...(tabId ? { tabId } : {}),
      });
    },
    [execute],
  );
  const activatePanelGroup = useCallback(
    async (leafId: string, tabId?: string | null) => {
      if (tabId) {
        await execute({ kind: "activate_tab", tabId });
        return;
      }
      if (!activeSession) return;
      panelControllerRef.current.durable.activateTab(activeSession, leafId);
    },
    [activeSession, execute],
  );
  const resizePanelGroup = useCallback(
    async (branchId: string, ratio: number) => {
      if (!activeSession) return;
      panelControllerRef.current.durable.resizeBranch(activeSession, { branchId, ratio });
    },
    [activeSession],
  );
  const ensureActivePanelOpenWithoutRefresh = useCallback(async () => {
    if (!activeSession?.panel.collapsed) return;
    await updateActivePanel({ collapsed: false });
  }, [activeSession, updateActivePanel]);
  return {
    updateActivePanel,
    setActivePanelCollapsed,
    clearPanelPreviewTab,
    selectPanelTab,
    reorderTabs,
    closeTab,
    closeEphemeralPanelTab,
    closePlanSidePanel,
    pinPreviewTab,
    moveTabToPanel,
    splitPanelGroup,
    activatePanelGroup,
    resizePanelGroup,
    ensureActivePanelOpenWithoutRefresh,
  };
}
