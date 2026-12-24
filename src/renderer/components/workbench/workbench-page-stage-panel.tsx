import { deletePage } from "@/lib/page-delete-command";
import { completePageOccurrence, skipPageOccurrence } from "@/lib/page-occurrence-runtime";
import { workbenchPageEditorKey } from "@/lib/workbench-page-editor-key";
import { usePageExecutionContext } from "@/lib/use-page-execution-context";
import type { OpenPageInNewChatInput } from "@/lib/page-chat-actions";
import type { Project } from "@/lib/types";
import type { MutableRefObject, RefObject } from "react";
import type { PageStageProps, PageStageSessionSnapshot } from "../board/page-stage/types";
import type { WorkbenchPageStageSurfaceConfig } from "../../../shared/workbench-scene";
import type { PageStageHistoryModalContext } from "@/lib/workbench-page-history";
import { useIntl } from "@/lib/i18n";
import { toast } from "@/components/ui/toast";
import type { WorkbenchSceneOwner } from "../../../shared/workbench-scene";
import { useWorkbenchPageSearchReveal } from "@/lib/workbench-surface-reveal";
import type { OpenPageInNewWindowHandler } from "@/lib/workbench-shell-operations";
import type { WorkbenchSurfaceRelativePlacement } from "@/lib/workbench-panel-placement";
import { useConsumePageTitleFocus } from "@/lib/page-title-focus-intent";

import { PageStage } from "./workbench-page-stage";
import { PageStageLoadingFrame } from "../board/page-stage/frame";
import { usePageStageResource } from "@/lib/use-page-stage-resource";
import type { DatabaseId } from "../../../shared/database-identities";
import { libraryContentRoute } from "../../../shared/content-routing-context";
import { LibraryPageDetailReadError } from "../../lib/library-page-detail-query";
import { useApplicationPending } from "@/bootstrap/application-surface";
import { useApplyLibraryOperation } from "@/lib/use-library-navigation";
import { usePageLinkedChats, type PageChatCommands } from "@/lib/use-page-linked-chats";
import type { CodexThreadSummary } from "@/lib/types";
import { usePageChatSendPort, type PageChatSendPortInput } from "./use-page-chat-send-port";

/** A chat and its composer as presented beside the Page. */
export interface WorkbenchBesideChat {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly sessionThread: CodexThreadSummary | null;
  readonly canStartThreadInSession: boolean;
  readonly sessionTitle: string | null;
  readonly onAddToChatComposer: NonNullable<PageChatSendPortInput["onAddToChatComposer"]>;
}

export interface OpenPageTabOptions {
  placement?: WorkbenchSurfaceRelativePlacement;
  openMode?: "preview" | "durable";
  reveal?: import("@/lib/page-search-reveal").PageSearchReveal;
}

export type OpenPageTabHandler = (
  projectId: string,
  pageId: string,
  titleSnapshot?: string,
  options?: OpenPageTabOptions,
) => Promise<void>;

export function WorkbenchPageSurface({
  config,
  surfaceId,
  sceneOwner,
  sceneProjectId,
  projects,
  preview,
  isActivePanelTab,
  closeRef,
  persistRef,
  sessionSnapshotRef,
  onClose,
  onLeavePage,
  onOpenDatabase,
  onOpenPage,
  onOpenPageFile,
  onOpenPageInNewWindow,
  onOpenCanvas,
  onOpenTerminalPanel,
  onOpenCodexThread,
  onOpenPageInNewChat,
  pageChats,
  besideChat,
  chatCommands,
  onOpenHistory,
}: {
  readonly config: WorkbenchPageStageSurfaceConfig;
  readonly surfaceId: string;
  readonly sceneOwner: WorkbenchSceneOwner;
  readonly sceneProjectId: string | null;
  readonly projects: readonly Project[];
  readonly preview?: boolean;
  readonly isActivePanelTab: boolean;
  readonly closeRef: RefObject<(() => Promise<void>) | null>;
  readonly persistRef?: MutableRefObject<(() => Promise<void>) | null>;
  readonly sessionSnapshotRef?: MutableRefObject<PageStageSessionSnapshot | null>;
  readonly onLeavePage: PageStageProps["onLeavePage"];
  readonly onClose: () => void;
  readonly onOpenDatabase: (databaseId: DatabaseId) => void;
  readonly onOpenPageInNewWindow?: OpenPageInNewWindowHandler;
  readonly onOpenPageFile?: import("@/lib/workbench-page-file-opener").OpenPageFileTabHandler;
  readonly onOpenPage: (
    pageId: string,
    titleSnapshot: string | undefined,
    placement: WorkbenchSurfaceRelativePlacement,
    blockId?: string,
  ) => void;
  readonly onOpenCanvas: (canvasBlockId: string, titleSnapshot?: string) => void;
  readonly pageChats?: PageChatCommands;
  readonly besideChat?: WorkbenchBesideChat | null;
  readonly chatCommands: Omit<
    PageChatSendPortInput,
    "routingContext" | "pageId" | "onAddToChatComposer"
  >;
  readonly onOpenTerminalPanel?: () => void;
  readonly onOpenCodexThread: (threadId: string) => Promise<void>;
  readonly onOpenPageInNewChat?: (input: OpenPageInNewChatInput) => Promise<void> | void;
  readonly onOpenHistory: (context: PageStageHistoryModalContext) => void;
}) {
  const { pageId, titleSnapshot } = config;
  const intl = useIntl();
  const searchReveal = useWorkbenchPageSearchReveal(sceneOwner, surfaceId);
  const editorSessionKey = workbenchPageEditorKey(sceneOwner, surfaceId);
  const execution = usePageExecutionContext(pageId, sceneProjectId, projects, besideChat);
  const chatSendPort = usePageChatSendPort({
    routingContext: libraryContentRoute,
    pageId,
    ...chatCommands,
    onAddToChatComposer: besideChat?.onAddToChatComposer,
  });
  const { mutation: libraryOperation } = useApplyLibraryOperation();
  const linkedChats = usePageLinkedChats(pageId, { enabled: pageChats !== undefined });
  const resource = usePageStageResource(pageId, {
    clientSessionId: surfaceId,
    executionProjectId: execution.executionProjectId,
  });
  const { detail, document, descriptor, page: stagePage } = resource;
  // A Page created a moment ago opens ready to be named; reopening one never moves focus.
  const focusTitle = useConsumePageTitleFocus(pageId, Boolean(stagePage && document.data));

  useApplicationPending(isActivePanelTab && detail.isPending);
  if (detail.isPending)
    return <PageStageLoadingFrame pageId={pageId} titleSnapshot={titleSnapshot} />;

  const pageMissing =
    detail.error instanceof LibraryPageDetailReadError &&
    detail.error.failure.code === "page_not_found";
  const documentFailure = document.error ?? document.failureReason;
  const documentRetrying = !detail.isError && !document.isError && documentFailure !== null;
  if (detail.isError || documentFailure || !stagePage) {
    const error = detail.error ?? documentFailure;
    const coreBusy = error instanceof Error && "retryable" in error && error.retryable;

    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-token-main-surface-primary px-6 text-center">
        <p className="text-sm text-token-text-primary">
          {coreBusy
            ? intl.formatMessage({
                id: "workbench.workbenchPageStagePanel.coreBusy",
                defaultMessage: "Core is busy",
              })
            : intl.formatMessage({
                id: "workbench.workbenchLibraryPageSurface.openFailed",
                defaultMessage: "Could not open Page",
              })}
        </p>
        <p className="max-w-lg text-sm text-token-description-foreground">
          {error instanceof Error && !coreBusy && !pageMissing
            ? error.message
            : intl.formatMessage({
                id: "workbench.workbenchLibraryPageSurface.unavailable",
                defaultMessage: "The Page is unavailable.",
              })}
        </p>
        {!documentRetrying && (
          <button
            type="button"
            className="mt-1 rounded-md bg-token-foreground/5 px-2.5 py-1.5 text-sm text-token-text-secondary hover:bg-token-foreground/10 hover:text-token-text-primary"
            onClick={() => {
              if (pageMissing) onClose();
              else void Promise.all([detail.refetch(), document.refetch()]);
            }}
          >
            {pageMissing
              ? intl.formatMessage({
                  id: "workbench.workbenchPageStagePanel.closeTab",
                  defaultMessage: "Close tab",
                })
              : intl.formatMessage({
                  id: "workbench.workbenchLibraryPageSurface.retry",
                  defaultMessage: "Retry",
                })}
          </button>
        )}
      </div>
    );
  }

  const openBeside = { kind: "same-group", sourceSurfaceId: surfaceId } as const;
  return (
    <PageStage
      contentRoutingContext={descriptor?.routingContext ?? libraryContentRoute}
      editorSessionKey={editorSessionKey}
      pageTitleIdentity={{ libraryId: detail.data.libraryId, pageId }}
      retainEditorSession={!preview}
      page={stagePage}
      autoFocusTitle={focusTitle}
      searchReveal={searchReveal}
      closeRef={closeRef}
      persistRef={persistRef}
      sessionSnapshotRef={sessionSnapshotRef}
      onLeavePage={onLeavePage}
      executionProjectId={execution.executionProjectId}
      launchProjectId={execution.launchProjectId}
      projectName={execution.projectName}
      projectWorkspacePath={execution.workspaceRoot}
      documentAuthority={
        descriptor
          ? {
              kind: "yjs",
              descriptor,
              reload: resource.reloadDocument,
            }
          : null
      }
      onOpenDatabase={onOpenDatabase}
      onOpenPageFile={
        onOpenPageFile
          ? async (input) => {
              await onOpenPageFile({ ...input, placement: openBeside });
            }
          : undefined
      }
      onOpenPage={({ pageId: nextPageId, titleSnapshot, sourceBlockId }) =>
        onOpenPage(nextPageId, titleSnapshot, openBeside, sourceBlockId)
      }
      onOpenCanvas={({ canvasBlockId, titleSnapshot }) =>
        onOpenCanvas(canvasBlockId, titleSnapshot)
      }
      onClose={onClose}
      onOpenOnRight={() =>
        onOpenPage(pageId, stagePage.page.title.slice(0, 2_000), {
          kind: "adjacent-right",
          sourceSurfaceId: surfaceId,
        })
      }
      onOpenInNewWindow={
        onOpenPageInNewWindow
          ? () =>
              onOpenPageInNewWindow(
                { pageId, titleSnapshot: stagePage.page.title.slice(0, 2_000) },
                sceneOwner.kind === "project" ? sceneOwner : undefined,
              )
          : undefined
      }
      onDuplicate={async () => {
        const { createdTarget } = await libraryOperation.mutateAsync({
          kind: "duplicate_page",
          sourcePageId: pageId,
        });
        if (createdTarget?.kind !== "page") return;
        const copyId = createdTarget.pageId;
        toast.success(
          intl.formatMessage({
            id: "workbench.workbenchPageStagePanel.duplicated",
            defaultMessage: "Page duplicated",
          }),
          {
            action: {
              label: intl.formatMessage({
                id: "workbench.workbenchPageStagePanel.openCopy",
                defaultMessage: "Open",
              }),
              onClick: () =>
                void onOpenPage(copyId, stagePage.page.title.slice(0, 2_000), openBeside),
            },
          },
        );
      }}
      onOpenTerminalPanel={execution.executionProjectId ? onOpenTerminalPanel : undefined}
      onOpenCodexThread={onOpenCodexThread}
      onOpenHistory={
        descriptor
          ? (snapshot) =>
              onOpenHistory({
                sceneOwner,
                surfaceId,
                pageId,
                descriptor,
                pageTitle: snapshot.title || titleSnapshot,
                pageMarkdown: snapshot.markdown,
                workspaceRoot: execution.workspaceRoot,
              })
          : undefined
      }
      isActivePanelTab={isActivePanelTab}
      sessionId={
        besideChat?.sessionId ?? (sceneOwner.kind === "session" ? sceneOwner.sessionId : null)
      }
      sessionThread={besideChat?.sessionThread}
      canStartThreadInSession={besideChat?.canStartThreadInSession}
      sessionTitle={besideChat?.sessionTitle}
      chatProjectId={besideChat ? execution.targetProjectId : undefined}
      {...chatSendPort}
      {...linkedChats}
      relatedChatCandidates={pageChats?.candidates}
      onOpenRelatedChat={pageChats?.openChat}
      onCreateRelatedChat={
        onOpenPageInNewChat
          ? async () => {
              await onOpenPageInNewChat({
                projectId: execution.launchProjectId,
                pageId,
                titleSnapshot: stagePage.page.title,
              });
            }
          : undefined
      }
      onLinkRelatedChat={
        pageChats
          ? async (sessionId) => {
              await pageChats.linkPage({ pageId, sessionId });
            }
          : undefined
      }
      onUpdate={resource.updateMetadata}
      onUpdateProperty={resource.updateProperty}
      onRefreshProperties={resource.refreshProperties}
      onDelete={async (targetPageId) => {
        try {
          await deletePage({
            projectId: null,
            pageId: targetPageId,
            storeEpoch: detail.data.storeEpoch,
            clientSessionId: surfaceId,
          });
        } catch (error) {
          console.error("[page:delete]", error);
          toast.danger(
            intl.formatMessage({
              id: "lib.pageDeleteCommand.deleteFailed",
              defaultMessage: "Failed to delete Page",
            }),
            {
              action: {
                label: intl.formatMessage({
                  id: "workbench.workbenchPageStagePanel.reopen",
                  defaultMessage: "Open Page",
                }),
                onClick: () =>
                  void onOpenPage(targetPageId, stagePage.page.title.slice(0, 2_000), openBeside),
              },
            },
          );
        }
      }}
      onCompleteOccurrence={async (targetPageId, occurrenceStart) => {
        const result = await completePageOccurrence(
          null,
          {
            operationId: createUuidV7(),
            createdPageId: createUuidV7(),
            pageId: targetPageId,
            occurrenceStart,
          },
          surfaceId,
        );
        if (!result.success)
          throw new Error(
            result.error ??
              intl.formatMessage({
                id: "lib.useBoard.completeFailed",
                defaultMessage: "Failed to complete occurrence",
              }),
          );
        await refreshProperties();
      }}
      onSkipOccurrence={async (targetPageId, occurrenceStart) => {
        const result = await skipPageOccurrence(
          null,
          {
            operationId: createUuidV7(),
            pageId: targetPageId,
            occurrenceStart,
          },
          surfaceId,
        );
        if (!result.success)
          throw new Error(
            result.error ??
              intl.formatMessage({
                id: "lib.useBoard.skipFailed",
                defaultMessage: "Failed to skip occurrence",
              }),
          );
        await refreshProperties();
      }}
    />
  );
}
