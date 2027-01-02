import { errorMessage } from "./error-message";
import { getIntl } from "@/lib/i18n";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import type { WorkbenchPageStageSurfaceConfig } from "../../shared/workbench-scene";
import { localProjectSourceRoots } from "../../shared/project-sources";
import { runWithCleanup } from "./run-with-cleanup";
import { omitRecordKey } from "./utils";
import type { prepareWorkbenchSceneSurfaceClose } from "./workbench-scene-command-lifecycle";
import { openSessionPageFileTab, type OpenPageFileTabHandler } from "./workbench-page-file-opener";
export type { OpenPageFileTabInput, OpenPageFileTabHandler } from "./workbench-page-file-opener";
import { presentWorkbenchSessionDomainWithScene } from "./workbench-scene-presentation";
import { composerDraftIntents } from "./composer-draft-intents";
import { agentRuntimeActivityStore } from "./agent-runtime-session-activity";
import { readLocalConversation } from "@/features/local-conversation/local-conversation-store";
import { selectReusableSideChat, type SideChatSelectionCandidate } from "./side-chat-selection";
import type { FileReferenceRouterPort } from "./file-reference-router";
import {
  canonicalWorkbenchFilePath,
  workbenchFileResourceId,
} from "../../shared/workbench-resource-identity";
import { useLayoutEffect, useCallback, useEffect, useRef } from "react";
import { recordWorkspaceSearchFile } from "./workspace-search-recent-files";
import { createUuidV7 } from "../../shared/uuid-v7";
import { sideChatRequestTitle } from "../../shared/side-chat-title";
import { beginWorkbenchFocus, type WorkbenchFocusAttempt } from "./workbench-focus-landing";
import { nativeSideChatTabId } from "../../shared/side-chat-tab";
import {
  captureCodexTurnPresentation,
  readCodexSubmissionPresentation,
} from "./codex-turn-presentation";
import { useWorkbenchWindowOwner } from "./use-workbench-window-state";
import {
  normalizeUserAttachmentImageEditorOptions,
  resolveImagePreviewOpenDisposition,
  type NormalizedUserAttachmentImageEditorOptions,
  type OpenUserAttachmentImagePreviewOptions,
} from "@/lib/content-image";

import { toast } from "@/components/ui/toast";
import { workspaceTextDocumentRegistry } from "@/features/workspace-files/workspace-text-document-controller";
import {
  decideWorkspaceFileTabOpen,
  getWorkspaceFileName,
  isWorkspacePathInsideRoot,
} from "@/features/workspace-files";
import { getWorkspaceFileParentPath, normalizeOptionalPath } from "./workbench-workspace-context";
import {
  resolveLeafIdForPanelTab,
  resolveSessionPanelSurfaceTarget,
  resolveSessionPanelActiveLeafId,
  resolveSessionPanelActiveTabId,
  type WorkbenchPanelSurfaceSlot,
  type WorkbenchSurfaceRelativePlacement,
} from "./workbench-panel-placement";
import {
  buildSideChatParentNavigationPath,
  getSideChatTabTitle,
  isSideChatPanelTab,
  isTransientPanelTab,
  makeImageEditorPanelTabId,
  type AutomationPanelTab,
  type ImageEditorPanelTab,
  type McpAppPanelTab,
  type PlanPanelTab,
  type SideChatCreation,
  type SideChatPanelTab,
} from "./workbench-panel-tab-model";
import {
  makePreviewPageStageTab,
  makePreviewWorkspaceFileTab,
  sameWorkbenchPreviewInstance,
} from "./workbench-panel-preview";
import {
  buildSessionPanelRenderModel,
  getRenderablePanelPreviewTab,
} from "./workbench-panel-projection";
import { makeWorkbenchSessionPanelSlotKey } from "./workbench-panel-slot-key";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { readCurrentProjectSessionDetail } from "./project-session-query-cache";
import { sessionExecutionThreadId } from "./session-execution";
import { listWorkbenchPanelLeaves } from "../../shared/workbench-panel-layout";
import type { WorkbenchPanelController } from "./use-workbench-panel-controller";
import type { WorkbenchSessionRenderProjection } from "./workbench-session-presentation";
import type { useCodexAppServerControl } from "@/features/local-conversation";
import type {
  ThreadMcpAppSidePanelInput,
  ThreadOpenSideChatInput,
  ThreadPlanSidePanelTarget,
  ThreadSummaryPanelAutomationOpenInput,
} from "@/features/local-conversation/thread-stage-types";
import type { OpenPageTabHandler } from "@/components/workbench/workbench-page-stage-panel";
import type { OpenPageStageOptions } from "@/components/board/open-page-stage";
import type {
  CodexCollaborationModeKind,
  Project,
  WorkbenchTabUpdateInput,
  WorkbenchTabCreateInput,
  WorkbenchTabProjection,
} from "./types";
import {
  workspaceFileOpenState,
  type WorkspaceFileRevealLocation,
  type WorkspaceFileShowChanges,
} from "@/features/workspace-files/workspace-file-types";
import type { useWorkbenchPanelLifecycle } from "./use-workbench-panel-lifecycle";

type ProjectSession = WorkbenchSessionRenderProjection;

/** A side chat of the active Session, named by its native Thread or temporary Runtime Session. */
export type ExistingSideChatTarget =
  | {
      readonly kind: "native";
      readonly threadId: string;
      readonly parentThreadId: string;
      readonly parentNavigationPath: string;
    }
  | { readonly kind: "runtime"; readonly sessionId: string; readonly parentThreadId: string };
export interface SideChatSurfaceOpenInput {
  readonly sourceSessionId: string;
  readonly sideChatSessionId: string;
  /** The tab title when it is not open yet. */
  readonly title: string;
  readonly leafId?: string;
  /**
   * `background` adds the tab without selecting it, and reveals its panel only when that panel
   * closed for want of tabs.
   */
  readonly presentation?: "activate" | "background";
}

/** A side chat that selected text could join: a durable Runtime tab or a native remote one. */
type SideChatReuseCandidate = SideChatSelectionCandidate &
  (
    | { readonly native: SideChatPanelTab; readonly sideChatSessionId: null }
    | { readonly native: null; readonly sideChatSessionId: string }
  );

export const IMAGE_SIDE_PANEL_AUTO_EXPANDED_STORAGE_KEY = "image-side-panel-auto-expanded-v1";

function resolvePreviewSurfaceSlot(
  session: WorkbenchSessionRenderProjection,
  sourceSurfaceId: string | undefined,
  previewTabsByPanel: WorkbenchPanelController["previewTabsByPanel"],
): WorkbenchPanelSurfaceSlot | null {
  if (!sourceSurfaceId) return null;
  for (const leaf of listWorkbenchPanelLeaves(session.panel.layout)) {
    const preview = getRenderablePanelPreviewTab(session, leaf.id, previewTabsByPanel);
    if (preview?.id === sourceSurfaceId) return { leafId: leaf.id };
  }
  return null;
}

async function readCreatedSideChatSession(
  result: Awaited<ReturnType<typeof agentRuntimeRuntime.createSideChat>>,
) {
  const session = await readCurrentProjectSessionDetail(result.sessionId);
  if (session?.executionRef?.threadId !== result.threadId)
    throw new Error("The side chat execution binding changed");
  return session;
}

function describeSideChatOpenFailure(error: unknown): string {
  return errorMessage(
    error,
    getIntl().formatMessage({
      id: "lib.useWorkbenchPanelOpeners.sideChatUnavailable",
      defaultMessage: "The side chat could not be opened.",
    }),
  );
}

type ImagePanelExpansionStorage = Pick<Storage, "getItem" | "setItem">;

function resolveImagePanelExpansionStorage(): ImagePanelExpansionStorage | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

/** Marks and reports the one-time image side-panel expansion affordance. */
export function consumeImagePanelAutoExpansion(
  storage: ImagePanelExpansionStorage | null = resolveImagePanelExpansionStorage(),
): boolean {
  if (!storage) return true;
  try {
    const stored = storage.getItem(IMAGE_SIDE_PANEL_AUTO_EXPANDED_STORAGE_KEY);
    if (stored === "true" || stored === "1") return false;
    storage.setItem(IMAGE_SIDE_PANEL_AUTO_EXPANDED_STORAGE_KEY, "true");
    return true;
  } catch {
    return true;
  }
}

export function createImageEditorPanelTab(input: {
  readonly id?: `image:${string}`;
  readonly sessionId: string;
  readonly leafId: string;
  readonly options: NormalizedUserAttachmentImageEditorOptions;
  readonly stateKey?: number;
}): ImageEditorPanelTab {
  return {
    imageEditor: true,
    id: input.id ?? makeImageEditorPanelTabId(),
    sessionId: input.sessionId,
    projectId: input.options.projectId,
    threadId: input.options.threadId,
    leafId: input.leafId,
    title: input.options.title,
    tooltip: input.options.tooltip,
    stateKey: input.stateKey ?? Date.now(),
    preview: true,
    pinBehavior: "automatic",
    options: input.options,
  };
}

export function removeImageEditorPreviewsFromLeaf(
  tabs: readonly ImageEditorPanelTab[],
  leafId: string,
): ImageEditorPanelTab[] {
  return tabs.filter((tab) => tab.preview !== true || (tab.leafId ?? leafId) !== leafId);
}

export interface OpenCanvasStageOptions {
  readonly targetLeafId?: string;
  readonly placement?: WorkbenchSurfaceRelativePlacement;
}

export type OpenCanvasStageHandler = (
  projectId: string,
  canvasBlockId: string,
  titleSnapshot?: string,
  options?: OpenCanvasStageOptions,
) => Promise<boolean>;

export function findCanvasStageTab(
  session: Pick<WorkbenchSessionRenderProjection, "tabs">,
  projectId: string,
  canvasBlockId: string,
): WorkbenchTabProjection | null {
  return (
    session.tabs.find(
      (tab) =>
        tab.kind === "canvas_stage" &&
        tab.config.routingContext.kind === "project" &&
        tab.config.routingContext.projectId === projectId &&
        tab.config.canvasBlockId === canvasBlockId,
    ) ?? null
  );
}

type PanelLifecycle = Pick<
  ReturnType<typeof useWorkbenchPanelLifecycle>,
  | "clearPanelPreviewTab"
  | "closeTab"
  | "ensureActivePanelOpenWithoutRefresh"
  | "pinPreviewTab"
  | "selectPanelTab"
  | "updateActivePanel"
>;

interface WorkbenchPanelOpenersInput {
  readonly activeProjectId: string | null;
  readonly activeSession: ProjectSession | null;
  readonly preparePageFilePreviewClose: typeof prepareWorkbenchSceneSurfaceClose;
  readonly presentOwnedScenePageFile: OpenPageFileTabHandler;
  readonly presentOwnedSceneFile: FileReferenceRouterPort["openWorkspaceFileTab"];
  readonly controller: WorkbenchPanelController;
  readonly lifecycle: PanelLifecycle;
  readonly codexControl: ReturnType<typeof useCodexAppServerControl>;
  readonly projects: readonly Project[];
  readonly rightPanelFullWidth: boolean;
  readonly createSessionViewTab: (
    input: WorkbenchTabCreateInput,
  ) => Promise<WorkbenchTabProjection | null>;
  readonly updateTab: (
    tabId: string,
    patch: WorkbenchTabUpdateInput,
  ) => WorkbenchTabProjection | null;
  /** Opens a side chat's durable tab in its source Session, or reveals the one already open. */
  readonly openSideChatSurface: (input: SideChatSurfaceOpenInput) => Promise<string | null>;
  readonly refreshProjectSessions: (projectId: string | null) => Promise<unknown>;
  /** Selects the target Project and queues Page navigation at the shell ingress boundary. */
  readonly requestPageStageNavigation: (
    projectId: string,
    pageId: string,
    titleSnapshot?: string,
    options?: OpenPageStageOptions,
  ) => void;
  /** Consumes a selected-Project request by materializing the Page in its Project Scene. */
  readonly presentProjectScenePage: OpenPageTabHandler;
  readonly presentPageSearchHit: OpenPageTabHandler;
  readonly presentSessionPageBeside: (
    sessionId: string,
    page: WorkbenchPageStageSurfaceConfig,
    placement: Extract<WorkbenchSurfaceRelativePlacement, { kind: "adjacent-right" }>,
  ) => Promise<void>;
  readonly pendingPageDeepLinkOpen:
    | {
        readonly projectId: string;
        readonly pageId: string;
      }
    | null
    | undefined;
  readonly onPageDeepLinkHandled?: (payload: {
    readonly projectId: string;
    readonly pageId: string;
  }) => void;
}

/**
 * Owns creation and replacement policy for durable previews and auxiliary
 * panel surfaces. Callers provide lifecycle and owner ports, never raw state
 * setters.
 */
export function useWorkbenchPanelOpeners({
  activeProjectId,
  activeSession,
  presentOwnedSceneFile,
  presentOwnedScenePageFile,
  preparePageFilePreviewClose,
  controller,
  lifecycle,
  codexControl: workbenchCodexControl,
  projects,
  rightPanelFullWidth,
  createSessionViewTab,
  updateTab,
  openSideChatSurface,
  refreshProjectSessions,
  requestPageStageNavigation,
  presentProjectScenePage,
  presentPageSearchHit,
  presentSessionPageBeside,
  pendingPageDeepLinkOpen,
  onPageDeepLinkHandled,
}: WorkbenchPanelOpenersInput) {
  const workbenchOwner = useWorkbenchWindowOwner();
  const { focusLanding } = workbenchOwner;
  const panelControllerRef = useRef(controller);
  useLayoutEffect(() => {
    panelControllerRef.current = controller;
  }, [controller]);
  const { previewTabsByPanel, sideChatTabsBySession } = controller;
  const {
    clearPanelPreviewTab,
    closeTab,
    ensureActivePanelOpenWithoutRefresh,
    pinPreviewTab,
    selectPanelTab,
    updateActivePanel,
  } = lifecycle;

  const normalizeImageEditorOptions = useCallback(
    (
      options: OpenUserAttachmentImagePreviewOptions,
    ): NormalizedUserAttachmentImageEditorOptions | null => {
      if (!activeSession) return null;
      return normalizeUserAttachmentImageEditorOptions({
        ...options,
        composerChatKey: options.composerTarget?.chatKey ??
          options.composerChatKey ?? { kind: "session", sessionId: activeSession.id },
        projectId: options.projectId === undefined ? activeSession.projectId : options.projectId,
        threadId:
          options.threadId === undefined
            ? (activeSession.thread?.threadId ?? null)
            : options.threadId,
      });
    },
    [activeSession],
  );

  const openNormalizedImageEditor = useCallback(
    async (options: NormalizedUserAttachmentImageEditorOptions): Promise<boolean> => {
      if (!activeSession) return false;
      if (options.policy === "disabled") return false;

      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const tab = createImageEditorPanelTab({
        sessionId: activeSession.id,
        leafId,
        options,
      });

      // Only the current ephemeral image preview is replaceable. A preview that
      // has been pinned is already a durable Scene surface and is left intact.
      panelControllerRef.current.updateImageEditorTabsBySession((current) => {
        const tabs = current[activeSession.id] ?? [];
        const nextTabs = removeImageEditorPreviewsFromLeaf(tabs, leafId);
        if (nextTabs.length === tabs.length) return current;
        return {
          ...current,
          [activeSession.id]: nextTabs,
        };
      });
      panelControllerRef.current.upsertEphemeralTab(tab);

      await updateActivePanel({
        size: {
          ...activeSession.panel.size,
          fullWidth: options.initialView === "playground",
        },
      });

      if (consumeImagePanelAutoExpansion()) {
        panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
          const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id);
          return {
            ...current,
            [slotKey]: false,
          };
        });
      }
      await ensureActivePanelOpenWithoutRefresh();
      return true;
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh, updateActivePanel],
  );

  const openUserAttachmentImageEditor = useCallback(
    async (options: OpenUserAttachmentImagePreviewOptions): Promise<boolean> => {
      const normalized = normalizeImageEditorOptions({
        ...options,
        openInEditor: true,
      });
      if (!normalized) return false;
      return openNormalizedImageEditor(normalized);
    },
    [normalizeImageEditorOptions, openNormalizedImageEditor],
  );

  /**
   * Routes editor-capable image opens. A false preview-dialog disposition is
   * intentionally left to the renderer-window dialog owner.
   */
  const openImagePreview = useCallback(
    async (options: OpenUserAttachmentImagePreviewOptions): Promise<boolean> => {
      const normalized = normalizeImageEditorOptions(options);
      if (!normalized) return false;
      const disposition = resolveImagePreviewOpenDisposition(normalized, "local-thread");
      if (disposition !== "editor") return false;
      return openNormalizedImageEditor(normalized);
    },
    [normalizeImageEditorOptions, openNormalizedImageEditor],
  );

  /**
   * Creates an Agent Runtime side chat's Session behind its already open tab. A retry repeats the
   * same request, so it keeps the same identity and captured conversation.
   */
  const startSideChatCreation = useCallback(
    async (sideChatSessionId: string) => {
      const read = () => workbenchOwner.read().ephemeralPanels.sideChatCreations[sideChatSessionId];
      const update = (next: (creation: SideChatCreation) => SideChatCreation | null) =>
        panelControllerRef.current.updateSideChatCreations((current) => {
          const creation = current[sideChatSessionId];
          if (!creation) return current;
          const updated = next(creation);
          return updated
            ? { ...current, [sideChatSessionId]: updated }
            : omitRecordKey(current, sideChatSessionId);
        });
      const creation = read();
      if (!creation) return;
      update((current) => ({ ...current, status: "creating", errorMessage: undefined }));
      const submittedPresentation = readCodexSubmissionPresentation(workbenchOwner);
      await runWithCleanup(
        async () => {
          const result = await agentRuntimeRuntime.createSideChat(creation.request);
          await readCreatedSideChatSession(result);
          const opening = read()?.initialSubmission;
          const presentationTicket =
            opening && !opening.presentationTicket
              ? await captureCodexTurnPresentation(
                  workbenchOwner,
                  { kind: "thread", threadId: result.threadId },
                  submittedPresentation,
                )
              : opening?.presentationTicket;
          const created = read();
          if (!created) return;
          composerDraftIntents.set(
            { kind: "session", sessionId: sideChatSessionId },
            created.initialSubmission
              ? // The panel sends the opening message; the composer only takes focus.
                { prompt: "", attachmentMode: "append", focusNonce: Date.now() }
              : {
                  prompt: created.draftPrompt ?? "",
                  promptInput: created.draftPromptInput,
                  attachmentMode: created.draftAttachmentMode,
                  focusNonce: Date.now(),
                },
          );
          // Only an opening message outlives creation, until the panel sends it.
          update((current) =>
            current.initialSubmission
              ? {
                  ...current,
                  status: "ready",
                  initialSubmission: { ...current.initialSubmission, presentationTicket },
                }
              : null,
          );
        },
        {
          onError: (error) =>
            update((current) => ({
              ...current,
              status: "failed",
              errorMessage: describeSideChatOpenFailure(error),
            })),
        },
      );
    },
    [workbenchOwner],
  );

  const openSideChat = useCallback(
    async (
      request: ThreadOpenSideChatInput & {
        targetLeafId?: string;
        retryTabId?: string;
        collaborationMode?: CodexCollaborationModeKind;
      } = {},
    ) => {
      const input =
        request.kind === "selection"
          ? {
              ...request,
              kind: "draft" as const,
              draftPrompt: "",
              promptInput: {
                text: "",
                selectedTextAttachments: [{ id: createUuidV7(), text: request.text.trim() }],
              },
            }
          : request;
      if (request.kind === "selection" && !request.text.trim()) return;
      if (request.kind === "selection" && activeSession) {
        const controller = panelControllerRef.current;
        const model = buildSessionPanelRenderModel({ ...controller, session: activeSession });
        const candidates = Object.entries(model.renderableTabsByLeaf).flatMap(([leafId, tabs]) =>
          tabs.flatMap((tab): SideChatReuseCandidate[] => {
            const active = model.activeTabIdsByLeaf[leafId] === tab.id;
            if (isSideChatPanelTab(tab))
              return [
                {
                  tabId: tab.id,
                  active,
                  accepting:
                    (tab.status === "loading" && tab.draftAttachmentMode === "append") ||
                    (tab.status === "ready" &&
                      Boolean(
                        tab.threadId &&
                        readLocalConversation(tab.threadId, activeSession.thread?.executionHostId)
                          ?.statusType === "idle",
                      )),
                  native: tab,
                  sideChatSessionId: null,
                },
              ];
            if (isTransientPanelTab(tab) || tab.kind !== "side_chat") return [];
            const sideChatSessionId = tab.config.sessionId;
            const creation = controller.sideChatCreations[sideChatSessionId];
            return [
              {
                tabId: tab.id,
                active,
                accepting:
                  creation?.status === "creating"
                    ? creation.draftAttachmentMode === "append"
                    : creation?.status !== "failed" &&
                      agentRuntimeActivityStore.read(sideChatSessionId) === null,
                native: null,
                sideChatSessionId,
              },
            ];
          }),
        );
        const reusable = selectReusableSideChat(candidates);
        const selections = input.promptInput?.selectedTextAttachments ?? [];
        if (reusable?.sideChatSessionId) {
          const sideChatSessionId = reusable.sideChatSessionId;
          if (controller.sideChatCreations[sideChatSessionId]?.status === "creating")
            controller.updateSideChatCreations((current) => {
              const creation = current[sideChatSessionId];
              if (!creation) return current;
              return {
                ...current,
                [sideChatSessionId]: {
                  ...creation,
                  draftPromptInput: {
                    ...creation.draftPromptInput,
                    text: creation.draftPromptInput?.text ?? "",
                    selectedTextAttachments: [
                      ...(creation.draftPromptInput?.selectedTextAttachments ?? []),
                      ...selections,
                    ],
                  },
                },
              };
            });
          else
            composerDraftIntents.set(
              { kind: "session", sessionId: sideChatSessionId },
              {
                prompt: "",
                promptInput: input.promptInput,
                attachmentMode: "append",
                focusNonce: Date.now(),
              },
            );
          await selectPanelTab(reusable.tabId);
          await ensureActivePanelOpenWithoutRefresh();
          return;
        }
        if (reusable?.native) {
          const native = reusable.native;
          const leafId = native.leafId ?? resolveSessionPanelActiveLeafId(activeSession);
          controller.updateSideChatTabsBySession((current) => ({
            ...current,
            [activeSession.id]: (current[activeSession.id] ?? []).map((tab) =>
              tab.id === native.id
                ? {
                    ...tab,
                    draftAttachmentMode: "append",
                    draftPromptInput: {
                      ...input.promptInput,
                      text: "",
                      selectedTextAttachments: [
                        ...(tab.status === "loading"
                          ? (tab.draftPromptInput?.selectedTextAttachments ?? [])
                          : []),
                        ...selections,
                      ],
                    },
                    stateKey: tab.stateKey + 1,
                  }
                : tab,
            ),
          }));
          const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id, leafId);
          controller.updateSideChatActiveTabByPanel((current) => ({
            ...current,
            [slotKey]: native.id,
          }));
          if (native.threadId)
            composerDraftIntents.set(
              {
                kind: "remote-thread",
                hostId: activeSession.thread?.executionHostId ?? "local",
                threadId: native.threadId,
              },
              {
                prompt: "",
                promptInput: input.promptInput,
                attachmentMode: "append",
                focusNonce: Date.now(),
              },
            );
          await ensureActivePanelOpenWithoutRefresh();
          return;
        }
      }
      const localSourceThreadId =
        activeSession?.executionRef?.threadId ?? activeSession?.thread?.threadId;
      const sourceHostId = activeSession?.thread?.executionHostId ?? "local";
      if (
        activeSession &&
        localSourceThreadId &&
        (activeSession.executionRef || sourceHostId === "local")
      ) {
        const sideChatSessionId = createUuidV7();
        const initialSubmission =
          input.kind !== "draft" && input.prompt?.trim()
            ? {
                launchId: createUuidV7(),
                clientUserMessageId: createUuidV7(),
                acceptedAt: Date.now(),
              }
            : undefined;
        const title =
          (input.kind !== "draft" && initialSubmission
            ? sideChatRequestTitle(input.prompt ?? "")
            : null) ??
          getSideChatTabTitle(
            activeSession.tabs.filter((tab) => tab.kind === "side_chat").length + 1,
          );
        panelControllerRef.current.updateSideChatCreations((current) => ({
          ...current,
          [sideChatSessionId]: {
            sourceSessionId: activeSession.id,
            request: {
              source: { sessionId: activeSession.id, threadId: localSourceThreadId },
              sessionId: sideChatSessionId,
              requestId: createUuidV7(),
              acceptedAt: Date.now(),
            },
            status: "creating",
            initialSubmission,
            draftPrompt: input.kind === "draft" ? input.draftPrompt : input.prompt,
            draftPromptInput: input.promptInput,
            draftAttachmentMode: request.kind === "selection" ? "append" : undefined,
          },
        }));
        const tabId = await openSideChatSurface({
          sourceSessionId: activeSession.id,
          sideChatSessionId,
          title,
          leafId: input.targetLeafId,
        });
        if (!tabId) {
          panelControllerRef.current.updateSideChatCreations((current) =>
            omitRecordKey(current, sideChatSessionId),
          );
          toast.danger(
            getIntl().formatMessage({
              id: "lib.useWorkbenchPanelOpeners.toast.sideChatFailed",
              defaultMessage: "Failed to open side chat",
            }),
            { id: "side-chat-open-failed" },
          );
          return;
        }
        await startSideChatCreation(sideChatSessionId);
        return;
      }

      if (!activeSession?.thread) {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchPanelOpeners.toast.sideChatFailed",
            defaultMessage: "Failed to open side chat",
          }),
          { id: "side-chat-open-failed" },
        );
        return;
      }
      const focus = beginWorkbenchFocus();
      const sourceLocation = workbenchOwner.read().windowState.location;
      const submittedPresentation = workbenchCodexControl.captureSubmissionPresentation();
      const leafId = input.targetLeafId ?? resolveSessionPanelActiveLeafId(activeSession);
      const parentThreadId = activeSession.thread.threadId;
      const index = (sideChatTabsBySession[activeSession.id] ?? []).length + 1;
      const title =
        (input.kind !== "draft" ? sideChatRequestTitle(input.prompt ?? "") : null) ??
        getSideChatTabTitle(index);
      const loadingTabId = `sidechat-loading:${parentThreadId}:${index}`;
      const parentNavigationPath = buildSideChatParentNavigationPath(activeSession, parentThreadId);
      const loadingTab: SideChatPanelTab = {
        sideChat: true,
        id: loadingTabId,
        sessionId: activeSession.id,
        leafId,
        parentThreadId,
        parentNavigationPath,
        threadId: null,
        title,
        status: "loading",
        stateKey: Date.now(),
        draftPromptInput: input.promptInput,
        draftAttachmentMode: request.kind === "selection" ? "append" : undefined,
      };

      panelControllerRef.current.upsertEphemeralTab(loadingTab);
      await ensureActivePanelOpenWithoutRefresh();

      await runWithCleanup(
        async () => {
          const draftPrompt = input.kind === "draft" ? input.draftPrompt.trim() : "";
          const result = await workbenchCodexControl.startSideChat(
            {
              parentThreadId,
              parentNavigationPath,
              ...(input.kind === "draft"
                ? {}
                : {
                    prompt: input.prompt,
                    promptInput: input.promptInput,
                  }),
              collaborationMode: input.collaborationMode,
            },
            submittedPresentation,
          );
          const readyTabId = nativeSideChatTabId(result.threadId);
          panelControllerRef.current.settleSideChatTab({
            sessionId: activeSession.id,
            tabId: loadingTabId,
            settle: (tab) => ({
              ...tab,
              id: readyTabId,
              threadId: result.threadId,
              status: "ready",
              errorMessage: undefined,
              stateKey: tab.stateKey + 1,
            }),
          });
          const chat = {
            kind: "remote-thread",
            hostId: sourceHostId,
            threadId: result.threadId,
          } as const;
          if (input.kind === "draft" && (draftPrompt.length > 0 || input.promptInput)) {
            composerDraftIntents.set(chat, {
              prompt: draftPrompt,
              promptInput:
                panelControllerRef.current.sideChatTabsBySession[activeSession.id]?.find(
                  (tab) => tab.id === loadingTabId || tab.id === readyTabId,
                )?.draftPromptInput ?? input.promptInput,
              attachmentMode: request.kind === "selection" ? "append" : undefined,
              focusNonce: Date.now(),
            });
          } else if (
            (input.kind === "draft" || (!input.prompt?.trim() && !input.promptInput)) &&
            workbenchOwner.read().windowState.location === sourceLocation
          ) {
            focusLanding.request(
              { kind: "side-chat", sessionId: activeSession.id, tabId: readyTabId, chat },
              focus,
            );
          }
        },
        {
          onError: (error) => {
            const errorMessage = describeSideChatOpenFailure(error);
            panelControllerRef.current.updateSideChatTabsBySession((current) => {
              const tabs = current[activeSession.id] ?? [];
              return {
                ...current,
                [activeSession.id]: tabs.map((tab) =>
                  tab.id === loadingTabId
                    ? {
                        ...tab,
                        status: "failed",
                        errorMessage,
                        stateKey: tab.stateKey + 1,
                      }
                    : tab,
                ),
              };
            });
            toast.danger(
              getIntl().formatMessage({
                id: "lib.useWorkbenchPanelOpeners.toast.sideChatFailed",
                defaultMessage: "Failed to open side chat",
              }),
              { id: "side-chat-open-failed" },
            );
          },
        },
      );
    },
    [
      activeSession,
      ensureActivePanelOpenWithoutRefresh,
      openSideChatSurface,
      selectPanelTab,
      sideChatTabsBySession,
      startSideChatCreation,
      focusLanding,
      workbenchOwner,
      workbenchCodexControl,
    ],
  );

  /**
   * Selects a side chat of `sourceSession`, reopening its tab when it is closed. The source is
   * named explicitly because callers reach it across navigation, after this render's Session.
   */
  const openExistingSideChat = useCallback(
    async (
      target: ExistingSideChatTarget,
      sourceSession: ProjectSession,
      focus?: WorkbenchFocusAttempt,
    ): Promise<boolean> => {
      if (sessionExecutionThreadId(sourceSession) !== target.parentThreadId) return false;
      const sourceLocation = workbenchOwner.read().windowState.location;
      const land = (tabId: string, chat: import("./composer-draft-intents").ComposerChatKey) => {
        if (!focus || workbenchOwner.read().windowState.location !== sourceLocation) return;
        focusLanding.request(
          { kind: "side-chat", sessionId: sourceSession.id, tabId, chat },
          focus,
        );
      };
      if (target.kind === "runtime") {
        const open = sourceSession.tabs.find(
          (tab) => tab.kind === "side_chat" && tab.config.sessionId === target.sessionId,
        );
        let title = open?.title;
        if (!open) {
          // A deleted side chat has nothing to reopen; its source Session stays selected.
          const session = await readCurrentProjectSessionDetail(target.sessionId);
          if (!session?.executionRef) return false;
          title = session.displayTitle.trim() || getSideChatTabTitle(1);
        }
        const tabId = await openSideChatSurface({
          sourceSessionId: sourceSession.id,
          sideChatSessionId: target.sessionId,
          title: title ?? getSideChatTabTitle(1),
        });
        if (tabId) land(tabId, { kind: "session", sessionId: target.sessionId });
        return tabId !== null;
      }
      const tabId = nativeSideChatTabId(target.threadId);
      const chat = {
        kind: "remote-thread" as const,
        hostId: sourceSession.thread?.executionHostId ?? "local",
        threadId: target.threadId,
      };
      const findTab = () =>
        panelControllerRef.current.sideChatTabsBySession[sourceSession.id]?.find(
          (tab) => tab.id === tabId,
        );
      const revealPanel = () =>
        panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
          const slotKey = makeWorkbenchSessionPanelSlotKey(sourceSession.id);
          return { ...current, [slotKey]: false };
        });
      const existingTab = findTab();
      if (existingTab) {
        const leafId = existingTab.leafId ?? resolveSessionPanelActiveLeafId(sourceSession);
        const leaf = listWorkbenchPanelLeaves(sourceSession.panel.layout).find(
          (candidate) => candidate.id === leafId,
        );
        panelControllerRef.current.selectRenderableTab({
          sessionId: sourceSession.id,
          leafId,
          tabId,
          durableTabIds: new Set(leaf?.tabIds ?? []),
        });
        revealPanel();
        land(tabId, chat);
        return true;
      }

      const openSideChats =
        panelControllerRef.current.sideChatTabsBySession[sourceSession.id] ?? [];
      // Upserting selects the rebuilt tab in its slot.
      panelControllerRef.current.upsertEphemeralTab({
        sideChat: true,
        id: tabId,
        sessionId: sourceSession.id,
        leafId: resolveSessionPanelActiveLeafId(sourceSession),
        parentThreadId: target.parentThreadId,
        parentNavigationPath: target.parentNavigationPath,
        threadId: target.threadId,
        title: getSideChatTabTitle(openSideChats.length + 1),
        status: "ready",
        stateKey: Date.now(),
      });
      revealPanel();
      land(tabId, chat);
      return true;
    },
    [focusLanding, openSideChatSurface, workbenchOwner],
  );

  const openMcpAppSidePanel = useCallback(
    async (input: ThreadMcpAppSidePanelInput) => {
      if (!activeSession || activeSession.projectId === null) return;
      const projectId = activeSession.projectId;

      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const tabId = `mcp-app:${input.mcpAppId}`;
      const tab: McpAppPanelTab = {
        mcpApp: true,
        id: tabId,
        sessionId: activeSession.id,
        projectId,
        leafId,
        title: input.title.trim() || input.server,
        stateKey: Date.now(),
        app: input,
      };

      panelControllerRef.current.upsertEphemeralTab(tab);
      await ensureActivePanelOpenWithoutRefresh();
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh],
  );

  const openPlanSidePanel = useCallback(
    async (input: ThreadPlanSidePanelTarget) => {
      if (!activeSession || activeSession.projectId === null) return;
      const projectId = activeSession.projectId;
      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const tabId = "plan";
      const tab: PlanPanelTab = {
        planPanel: true,
        id: tabId,
        sessionId: activeSession.id,
        projectId,
        leafId,
        title: "Plan",
        stateKey: Date.now(),
        planKey: input.planKey,
        threadId: input.threadId,
        turnId: input.turnId,
        itemId: input.itemId,
        content: input.content,
        cwd: input.cwd,
        hideCodeBlocks: input.hideCodeBlocks,
      };

      panelControllerRef.current.upsertEphemeralTab(tab);
      panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id);
        return {
          ...current,
          [slotKey]: false,
        };
      });
      await ensureActivePanelOpenWithoutRefresh();
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh],
  );

  const openAutomationSidePanel = useCallback(
    async (input: ThreadSummaryPanelAutomationOpenInput) => {
      if (!activeSession) return;
      const projectId = activeSession.projectId;
      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const mode = input.mode ?? "open";
      const automationId = input.automationId ?? input.updateInput?.id ?? null;
      const suggestionKey =
        input.proposalId ??
        [
          mode,
          input.updateInput?.id ?? automationId ?? "",
          input.createInput?.name ?? input.updateInput?.name ?? input.title,
          JSON.stringify(input.createInput?.trigger ?? input.updateInput?.trigger ?? null),
        ].join(":");
      const tabId =
        mode === "suggested-create" || mode === "suggested-update"
          ? `automation-suggestion:${encodeURIComponent(suggestionKey)}`
          : `automation:${automationId ?? encodeURIComponent(input.title)}`;
      const tab: AutomationPanelTab = {
        automationPanel: true,
        id: tabId,
        sessionId: activeSession.id,
        projectId,
        leafId,
        title: input.title.trim() || "Automation",
        stateKey: Date.now(),
        automationId,
        createInput: input.createInput ?? null,
        mode,
        updateInput: input.updateInput ?? null,
      };

      panelControllerRef.current.upsertEphemeralTab(tab);
      await ensureActivePanelOpenWithoutRefresh();
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh],
  );

  const recreateSideChatPanelTab = useCallback(
    async (tabId: string) => {
      if (!activeSession) return;
      const existingTab = (sideChatTabsBySession[activeSession.id] ?? []).find(
        (tab) => tab.id === tabId,
      );
      if (!existingTab) return;

      const titleIndexMatch = existingTab.title.match(/(\d+)$/u);
      const titleIndex = titleIndexMatch ? Number.parseInt(titleIndexMatch[1] ?? "1", 10) : 1;
      const safeIndex = Number.isFinite(titleIndex) && titleIndex > 0 ? titleIndex : 1;
      const loadingTabId = `sidechat-loading:${existingTab.parentThreadId}:${safeIndex}`;
      panelControllerRef.current.settleSideChatTab({
        sessionId: activeSession.id,
        tabId,
        settle: (tab) => ({
          ...tab,
          id: loadingTabId,
          threadId: null,
          status: "loading",
          errorMessage: undefined,
          stateKey: tab.stateKey + 1,
        }),
      });

      await runWithCleanup(
        async () => {
          const result = await workbenchCodexControl.startSideChat({
            parentThreadId: existingTab.parentThreadId,
            parentNavigationPath: existingTab.parentNavigationPath,
          });
          const readyTabId = nativeSideChatTabId(result.threadId);
          panelControllerRef.current.settleSideChatTab({
            sessionId: activeSession.id,
            tabId: loadingTabId,
            settle: (tab) => ({
              ...tab,
              id: readyTabId,
              threadId: result.threadId,
              status: "ready",
              errorMessage: undefined,
              stateKey: tab.stateKey + 1,
            }),
          });
        },
        {
          onError: (error) => {
            const errorMessage = describeSideChatOpenFailure(error);
            panelControllerRef.current.settleSideChatTab({
              sessionId: activeSession.id,
              tabId: loadingTabId,
              settle: (tab) => ({
                ...existingTab,
                leafId: tab.leafId,
                threadId: null,
                status: "failed",
                errorMessage,
                stateKey: existingTab.stateKey + 1,
              }),
            });
            toast.danger(
              getIntl().formatMessage({
                id: "lib.useWorkbenchPanelOpeners.toast.startSideChatFailed",
                defaultMessage: "Failed to start a new side chat",
              }),
              { id: "side-chat-recreate-failed" },
            );
          },
        },
      );
    },
    [activeSession, sideChatTabsBySession, workbenchCodexControl],
  );

  const openWorkspaceFileTab = useCallback(
    async (input: {
      cwd?: string | null;
      hostId?: string;
      kind?: "file" | "directory";
      path: string;
      title: string;
      mode?: "preview" | "durable";
      workspaceRoot?: string | null;
      location?: WorkspaceFileRevealLocation;
      showChanges?: WorkspaceFileShowChanges;
      isCurrent?: () => boolean;
    }) => {
      if (input.isCurrent?.() === false) return false;
      if (!activeSession) return presentOwnedSceneFile(input);
      const hostId = input.hostId ?? "local";
      const sessionProjectId = activeSession.projectId;
      const previewsAtOpen = panelControllerRef.current.previewTabsByPanel;
      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const project =
        sessionProjectId === null
          ? null
          : (projects.find((candidate) => candidate.id === sessionProjectId) ?? null);
      const cwd =
        input.cwd !== undefined
          ? input.cwd
          : activeSession.thread?.executionHostId === hostId
            ? (normalizeOptionalPath(activeSession.thread.cwd) ?? null)
            : null;
      const explicitWorkspaceRoot = normalizeOptionalPath(input.workspaceRoot);
      const matchingThreadRoot =
        cwd && isWorkspacePathInsideRoot(cwd, input.path) ? cwd : undefined;
      const matchingProjectRoot = localProjectSourceRoots(
        hostId === "local" ? (project?.sources ?? []) : [],
      )
        .map(normalizeOptionalPath)
        .find((root): root is string =>
          Boolean(root && isWorkspacePathInsideRoot(root, input.path)),
        );
      const workspaceRoot =
        explicitWorkspaceRoot ??
        matchingThreadRoot ??
        matchingProjectRoot ??
        (project === null || hostId !== "local"
          ? normalizeOptionalPath(getWorkspaceFileParentPath(input.path))
          : undefined) ??
        null;
      const activeTabId = resolveSessionPanelActiveTabId(activeSession);
      const durableFilesTabs = activeSession.tabs.flatMap((tab) => {
        if (tab.kind !== "files") {
          return [];
        }
        return [
          {
            id: tab.id,
            hostId: tab.config.hostId,
            path:
              "path" in tab.config && typeof tab.config.path === "string" ? tab.config.path : null,
          },
        ];
      });
      const canonicalPath = canonicalWorkbenchFilePath(input.path, cwd ?? workspaceRoot);
      const openState = workspaceFileOpenState({
        path: canonicalPath,
        location: input.location,
        showChanges: input.showChanges,
      });
      const didOpen = () => {
        if (input.kind !== "directory") recordWorkspaceSearchFile(hostId, canonicalPath);
        return true;
      };
      const matchingPreview = listWorkbenchPanelLeaves(activeSession.panel.layout).flatMap(
        (leaf) => {
          const tab = getRenderablePanelPreviewTab(activeSession, leaf.id, previewsAtOpen);
          if (tab?.kind !== "files" || !tab.config.path) return [];
          if (
            workbenchFileResourceId(
              tab.config.hostId,
              tab.config.path,
              tab.config.cwd ?? tab.config.workspaceRoot,
            ) !== workbenchFileResourceId(hostId, canonicalPath)
          )
            return [];
          return [{ leafId: leaf.id, tab }];
        },
      )[0];
      const previewLeafId = matchingPreview?.leafId ?? leafId;
      const renderablePreviewTab =
        matchingPreview?.tab ?? getRenderablePanelPreviewTab(activeSession, leafId, previewsAtOpen);
      const filesPreviewTab =
        renderablePreviewTab?.kind === "files"
          ? {
              id: renderablePreviewTab.id,
              hostId: renderablePreviewTab.config.hostId,
              path:
                typeof renderablePreviewTab.config.path === "string"
                  ? renderablePreviewTab.config.path
                  : null,
            }
          : null;
      const decision = decideWorkspaceFileTabOpen({
        activeDurableTabId: activeTabId,
        durableTabs: durableFilesTabs,
        hostId,
        mode: input.mode ?? "preview",
        path: canonicalPath,
        previewTab: filesPreviewTab,
      });
      const fileConfig = {
        projectId: activeSession.projectId,
        hostId,
        cwd,
        workspaceRoot,
        path: canonicalPath,
      } as const;
      const applyRevealToDurableTab = (tabId: string) => {
        if (!openState) return;
        const currentTab = activeSession.tabs.find((tab) => tab.id === tabId);
        const currentState = currentTab?.state;
        const state =
          typeof currentState === "object" && currentState !== null && !Array.isArray(currentState)
            ? (currentState as Record<string, unknown>)
            : {};
        updateTab(tabId, {
          state: { ...state, ...openState },
          stateKey: (currentTab?.stateKey ?? 0) + 1,
        });
      };
      const applyRevealToPreviewTab = (slotKey: string) => {
        if (!openState) return;
        panelControllerRef.current.updatePreviewTabsByPanel((current) => {
          const previewTab = current[slotKey];
          if (!previewTab || previewTab.kind !== "files") return current;
          const currentState = previewTab.state;
          const state =
            typeof currentState === "object" &&
            currentState !== null &&
            !Array.isArray(currentState)
              ? (currentState as Record<string, unknown>)
              : {};
          return {
            ...current,
            [slotKey]: {
              ...previewTab,
              state: { ...state, ...openState },
              stateKey: previewTab.stateKey + 1,
            },
          };
        });
      };
      if (decision.kind === "focus-durable") {
        const existing = activeSession.tabs.find((tab) => tab.id === decision.tabId);
        if (!existing) return false;
        await selectPanelTab(decision.tabId);
        if (input.isCurrent?.() === false) return false;
        applyRevealToDurableTab(decision.tabId);
        return didOpen();
      }
      if (decision.kind === "focus-preview") {
        applyRevealToPreviewTab(makeWorkbenchSessionPanelSlotKey(activeSession.id, previewLeafId));
        await selectPanelTab(decision.tabId);
        return didOpen();
      }
      if (decision.kind === "create-from-empty") {
        const created = await createSessionViewTab({
          sessionId: activeSession.id,
          targetLeafId: leafId,
          kind: "files",
          title: input.title || getWorkspaceFileName(input.path),
          config: fileConfig,
        });
        if (!created) return false;
        if (input.isCurrent?.() === false) return false;
        applyRevealToDurableTab(created.id);
        await closeTab(decision.emptyTabId, {
          preferredActiveLeafId: leafId,
          preferredActiveTabId: created.id,
        });
        if (input.isCurrent?.() === false) return false;
        await ensureActivePanelOpenWithoutRefresh();
        return didOpen();
      }
      if (decision.kind === "pin-preview") {
        applyRevealToPreviewTab(makeWorkbenchSessionPanelSlotKey(activeSession.id, previewLeafId));
        await pinPreviewTab(decision.tabId, previewLeafId);
        return didOpen();
      }

      if (decision.kind === "create-preview" && decision.replacingPreviewTabId) {
        const saved = await workspaceTextDocumentRegistry.flush(decision.replacingPreviewTabId);
        if (input.isCurrent?.() === false) return false;
        if (!saved) {
          toast.danger(
            getIntl().formatMessage({
              id: "lib.useWorkbenchPanelOpeners.toast.resolveConflict",
              defaultMessage: "Resolve the file conflict before opening another file",
            }),
          );
          return false;
        }
      }

      if (decision.kind === "create-durable") {
        const created = await createSessionViewTab({
          sessionId: activeSession.id,
          targetLeafId: leafId,
          kind: "files",
          title: input.title || getWorkspaceFileName(input.path),
          config: fileConfig,
        });
        if (!created) return false;
        if (input.isCurrent?.() === false) return false;
        applyRevealToDurableTab(created.id);
        await ensureActivePanelOpenWithoutRefresh();
        return didOpen();
      }

      const currentPreview = getRenderablePanelPreviewTab(
        activeSession,
        leafId,
        panelControllerRef.current.previewTabsByPanel,
      );
      if (!sameWorkbenchPreviewInstance(currentPreview, renderablePreviewTab)) return false;
      panelControllerRef.current.updatePreviewTabsByPanel((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id, leafId);
        return {
          ...current,
          [slotKey]: makePreviewWorkspaceFileTab(activeSession, {
            leafId,
            hostId,
            path: input.path,
            title: input.title || getWorkspaceFileName(input.path),
            cwd,
            workspaceRoot,
            state: openState,
          }),
        };
      });
      await ensureActivePanelOpenWithoutRefresh();
      await refreshProjectSessions(sessionProjectId);
      return didOpen();
    },
    [
      activeSession,
      presentOwnedSceneFile,
      closeTab,
      createSessionViewTab,
      ensureActivePanelOpenWithoutRefresh,
      pinPreviewTab,
      projects,
      refreshProjectSessions,
      selectPanelTab,
      updateTab,
    ],
  );

  const openPageTab = useCallback<OpenPageTabHandler>(
    async (projectId, pageId, titleSnapshot, options) => {
      if (options?.reveal) {
        await presentPageSearchHit(projectId, pageId, titleSnapshot, options);
        return;
      }
      const placementRequest = options?.placement;
      if (
        activeSession &&
        options?.openMode === "durable" &&
        placementRequest?.kind === "adjacent-right"
      ) {
        const source = readWorkbenchAgentContext(workbenchOwner.read(), {
          kind: "session",
          sessionId: activeSession.id,
        })?.tabs.find((tab) => tab.tabId === placementRequest.sourceSurfaceId)?.surface;
        if (source?.kind === "page_stage" && source.config.pageId === pageId) {
          await presentSessionPageBeside(
            activeSession.id,
            { pageId, titleSnapshot },
            placementRequest,
          );
          return;
        }
      }
      if (!activeSession) {
        requestPageStageNavigation(projectId, pageId, titleSnapshot, options);
        return;
      }
      const sessionProjectId = activeSession.projectId;

      const existing = activeSession.tabs.find(
        (tab) =>
          tab.kind === "page_stage" && "pageId" in tab.config && tab.config.pageId === pageId,
      );
      if (existing) {
        const existingLeafId = resolveLeafIdForPanelTab(activeSession, existing.id);
        clearPanelPreviewTab(activeSession.id, existingLeafId);
        await updateActivePanel({ collapsed: false });
        await selectPanelTab(existing.id);
        return;
      }

      const sourcePreviewSlot = resolvePreviewSurfaceSlot(
        activeSession,
        options?.placement?.sourceSurfaceId,
        previewTabsByPanel,
      );
      const placement = resolveSessionPanelSurfaceTarget(activeSession, options?.placement, {
        panelFullWidth: rightPanelFullWidth,
        sourceSlot: sourcePreviewSlot,
      });
      let targetLeafId = placement.kind === "existing" ? placement.leafId : undefined;
      if (placement.kind === "ensure-right") {
        targetLeafId = panelControllerRef.current.durable.ensureLeafToRight(activeSession, {
          leafId: placement.sourceLeafId,
        });
      }
      const previewLeafId = targetLeafId ?? resolveSessionPanelActiveLeafId(activeSession);
      const matchingPreviewTab = getRenderablePanelPreviewTab(
        activeSession,
        previewLeafId,
        previewTabsByPanel,
      );
      if (
        options?.openMode !== "preview" &&
        matchingPreviewTab?.kind === "page_stage" &&
        "pageId" in matchingPreviewTab.config &&
        matchingPreviewTab.config.pageId === pageId
      ) {
        await pinPreviewTab(matchingPreviewTab.id, previewLeafId);
        return;
      }

      if (options?.openMode === "preview") {
        panelControllerRef.current.updatePreviewTabsByPanel((current) => {
          const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id, previewLeafId);
          return {
            ...current,
            [slotKey]: makePreviewPageStageTab(activeSession, {
              pageId,
              titleSnapshot,
            }),
          };
        });
        await ensureActivePanelOpenWithoutRefresh();
        await refreshProjectSessions(sessionProjectId);
        return;
      }

      if (sourcePreviewSlot) {
        clearPanelPreviewTab(activeSession.id, sourcePreviewSlot.leafId);
      }
      await createSessionViewTab({
        sessionId: activeSession.id,
        ...(targetLeafId ? { targetLeafId } : {}),
        kind: "page_stage",
        title: titleSnapshot || pageId,
        config: {
          pageId,
          titleSnapshot,
        },
      });
      await ensureActivePanelOpenWithoutRefresh();
    },
    [
      activeSession,
      clearPanelPreviewTab,
      ensureActivePanelOpenWithoutRefresh,
      createSessionViewTab,
      requestPageStageNavigation,
      presentSessionPageBeside,
      presentPageSearchHit,
      workbenchOwner,
      pinPreviewTab,
      previewTabsByPanel,
      refreshProjectSessions,
      rightPanelFullWidth,
      selectPanelTab,
      updateActivePanel,
    ],
  );

  const openPageFileTab = useCallback<OpenPageFileTabHandler>(
    async (input) => {
      if (!activeSession) return presentOwnedScenePageFile(input);
      return openSessionPageFileTab(input, {
        readSession: () => {
          const scene =
            workbenchOwner.read().windowState.scenesByOwnerKey[`session:${activeSession.id}`];
          return scene
            ? presentWorkbenchSessionDomainWithScene(activeSession, scene)
            : activeSession;
        },
        readPreviews: () => workbenchOwner.read().ephemeralPanels.previewTabsByPanel,
        controller: panelControllerRef.current,
        lifecycle: { selectPanelTab, pinPreviewTab },
        panelFullWidth: rightPanelFullWidth,
        createTab: createSessionViewTab,
        prepareClose: preparePageFilePreviewClose,
      });
    },
    [
      activeSession,
      presentOwnedScenePageFile,
      preparePageFilePreviewClose,
      workbenchOwner,
      selectPanelTab,
      pinPreviewTab,
      rightPanelFullWidth,
      createSessionViewTab,
    ],
  );

  const openCanvasStage = useCallback<OpenCanvasStageHandler>(
    async (projectId, canvasBlockId, titleSnapshot, options) => {
      if (!activeSession || activeSession.projectId === null) return false;

      const existing = findCanvasStageTab(activeSession, projectId, canvasBlockId);
      if (existing) {
        const existingLeafId = resolveLeafIdForPanelTab(activeSession, existing.id);
        clearPanelPreviewTab(activeSession.id, existingLeafId);
        await selectPanelTab(existing.id);
        return true;
      }

      const sourcePreviewSlot = resolvePreviewSurfaceSlot(
        activeSession,
        options?.placement?.sourceSurfaceId,
        previewTabsByPanel,
      );
      const placement = resolveSessionPanelSurfaceTarget(activeSession, options?.placement, {
        panelFullWidth: rightPanelFullWidth,
        sourceSlot: sourcePreviewSlot,
      });
      let leafId = placement.kind === "existing" ? placement.leafId : options?.targetLeafId;
      if (placement.kind === "ensure-right") {
        leafId = panelControllerRef.current.durable.ensureLeafToRight(activeSession, {
          leafId: placement.sourceLeafId,
        });
      }
      if (leafId === null || leafId === undefined)
        leafId = resolveSessionPanelActiveLeafId(activeSession);
      if (sourcePreviewSlot) {
        clearPanelPreviewTab(activeSession.id, sourcePreviewSlot.leafId);
      }
      clearPanelPreviewTab(activeSession.id, leafId);
      const created = await createSessionViewTab({
        sessionId: activeSession.id,
        targetLeafId: leafId,
        kind: "canvas_stage",
        title: titleSnapshot?.trim() || "Canvas",
        config: {
          routingContext: { kind: "project", projectId },
          canvasBlockId,
          ...(titleSnapshot?.trim() ? { titleSnapshot: titleSnapshot.trim() } : {}),
        },
      });
      if (!created) return false;

      await selectPanelTab(created.id);
      return true;
    },
    [
      activeSession,
      clearPanelPreviewTab,
      createSessionViewTab,
      previewTabsByPanel,
      rightPanelFullWidth,
      selectPanelTab,
    ],
  );

  useEffect(() => {
    if (!pendingPageDeepLinkOpen) return;
    if (pendingPageDeepLinkOpen.projectId !== activeProjectId) return;

    let cancelled = false;
    void (async () => {
      await presentProjectScenePage(
        pendingPageDeepLinkOpen.projectId,
        pendingPageDeepLinkOpen.pageId,
        undefined,
        {
          openMode: "durable",
        },
      );
      if (cancelled) return;
      onPageDeepLinkHandled?.(pendingPageDeepLinkOpen);
    })();

    return () => {
      cancelled = true;
    };
  }, [activeProjectId, onPageDeepLinkHandled, pendingPageDeepLinkOpen, presentProjectScenePage]);

  return {
    openUserAttachmentImageEditor,
    openImagePreview,
    openSideChat,
    openExistingSideChat,
    openMcpAppSidePanel,
    openPlanSidePanel,
    openAutomationSidePanel,
    recreateSideChatPanelTab,
    retrySideChatCreation: startSideChatCreation,
    openWorkspaceFileTab,
    openPageTab,
    openPageFileTab,
    openCanvasStage,
  };
}
