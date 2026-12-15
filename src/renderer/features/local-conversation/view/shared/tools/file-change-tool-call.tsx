import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { parsePatchFiles } from "@pierre/diffs";
import type { FileDiffMetadata } from "@pierre/diffs/react";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { reviewDiffPreferencesAtom } from "@/features/review/model/review-view-state";
import { useScopedAtomValue } from "@/lib/maitai";
import type { CodexVisualizationActivity, ReviewSkipReason } from "../../../../../../shared/types";
import {
  buildCodexFileChangePatchRows,
  canParseCodexFileChangeInline,
  resolveCodexFileChangeDisplayStatus,
  type CodexFileChangePatchAction,
  type CodexFileChangePatchRow,
  type CodexFileChangeDisplayStatus,
  type CodexUnifiedDiffSummary,
} from "../../../../../../shared/codex-file-change";
import { resolveCodexFileChangeActivity } from "../../../../../../shared/codex-file-change-activity";
import { buildTextPreview, INLINE_TEXT_PREVIEW_MAX_CHARS } from "../../../../../lib/text-preview";
import {
  NODEX_DIFF_HOST_CLASS,
  getNodexDiffHostStyle,
  getNodexDiffOptions,
} from "../../../../../lib/diff-presentation";
import { useFileReferenceRouter } from "../../../../../lib/file-reference-router";
import { useTheme } from "../../../../../lib/use-theme";
import type { CodexFileChange, CodexTranscriptEntry } from "../../../../../lib/types";
import type { ThreadStageActions } from "../../../thread-stage-types";
import { cn } from "../../../../../lib/utils";
import { NodexTooltip } from "../../../../../components/ui/tooltip";
import {
  AutomaticApprovalReviewRows,
  AutomaticApprovalReviewShield,
} from "../automatic-approval-review-surface";
import { CodexShimmerText } from "../codex-shimmer-text";
import { CopyMessageActionButton } from "../thread-message-actions";
import {
  ACTIVITY_INLINE_LINK_CLASS_NAME,
  ActivityLinkSentence,
  CodeBlock,
  ThreadActivityDisclosureRegion,
  ThreadRichActivityHeader,
} from "./tool-primitives";
import {
  basename,
  DiffStats,
  FilenameButton,
  resolveOpenPath,
  type FilenameOpenIntent,
} from "./diff-file-shared";
import { InlineFileDiff } from "./inline-file-diff";
import { semanticToolIcon, ToolActivityIcon } from "./tool-call-icons";
import { useToolCallOutputDetail } from "./use-tool-call-output-detail";
import { wasToolExecutionDeclinedByAutomaticReview } from "../../../projection/tool-metadata/automatic-approval-review";

interface FileChangeToolCallProps {
  item: CodexTranscriptEntry;
  projectWorkspacePath?: string;
  threadCwd?: string;
  isTurnCancelled?: boolean;
  automaticApprovalReviews?: readonly CodexTranscriptEntry[];
  showDiffDetails?: boolean;
  onOpenFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
}

const EMPTY_AUTOMATIC_APPROVAL_REVIEWS: readonly CodexTranscriptEntry[] = [];

type FileChangeRowAction = CodexFileChangePatchAction;
type FileChangeRowState = CodexFileChangeDisplayStatus | "auto-review-declined";
type FileChangeRowPreview =
  | {
      kind: "diff";
      unifiedDiff: string;
      fileDiff: FileDiffMetadata;
      copyText: string;
    }
  | {
      kind: "semantic";
      copyText: string | null;
    };

interface FileChangeRowModel {
  key: string;
  displayPath: string;
  openPath: string | null;
  workspaceRoot: string | null;
  action: FileChangeRowAction;
  state: FileChangeRowState;
  label: string;
  showActionLabel: boolean;
  expandedLabel: string | null;
  summary: CodexUnifiedDiffSummary | null;
  openLine?: number;
  canExpand: boolean;
  /** The execution owner withheld this diff until the item is read. */
  diffPending: boolean;
  preview: FileChangeRowPreview;
  change: CodexFileChange;
  automaticApprovalReviews: readonly CodexTranscriptEntry[];
}

function resolveFileChangeStatus(
  item: CodexTranscriptEntry,
  isTurnCancelled: boolean,
  automaticApprovalReviews: readonly CodexTranscriptEntry[],
): FileChangeRowState {
  if (
    wasToolExecutionDeclinedByAutomaticReview({
      type: "fileChange",
      entry: item,
      automaticApprovalReviews,
    })
  ) {
    return "auto-review-declined";
  }
  return resolveCodexFileChangeDisplayStatus({
    success: item.fileChange?.success,
    approvalRequestId: item.approvalRequestId,
    isTurnCancelled,
  });
}

function resolveVisualizationActivityKind(
  activities: readonly CodexVisualizationActivity[],
): "create" | "update" | null {
  if (activities.length === 0) return null;
  return activities.some((activity) => activity.kind === "create") ? "create" : "update";
}

function parseSingleFilePatch(patch: string | null): FileDiffMetadata | null {
  if (!patch) return null;
  if (!canParseCodexFileChangeInline(patch)) return null;

  try {
    const parsed = parsePatchFiles(patch);
    if (parsed.length !== 1) return null;
    if (parsed[0]?.files.length !== 1) return null;
    return parsed[0]?.files[0] ?? null;
  } catch {
    return null;
  }
}

function resolveRowLabels(
  intl: IntlShape,
  action: FileChangeRowAction,
  state: FileChangeRowState,
): { label: string; showActionLabel: boolean; expandedLabel: string | null } {
  if (state === "pending") {
    return {
      label:
        action === "create"
          ? intl.formatMessage({
              id: "conversation.fileChangeToolCall.creating",
              defaultMessage: "Creating",
            })
          : action === "delete"
            ? intl.formatMessage({
                id: "conversation.fileChangeToolCall.deleting",
                defaultMessage: "Deleting",
              })
            : intl.formatMessage({
                id: "conversation.fileChangeToolCall.editing",
                defaultMessage: "Editing",
              }),
      showActionLabel: false,
      expandedLabel: null,
    };
  }

  if (state === "rejected" || state === "auto-review-declined") {
    return {
      label: intl.formatMessage({
        id: "conversation.fileChangeToolCall.rejected",
        defaultMessage: "Rejected",
      }),
      showActionLabel: true,
      expandedLabel: null,
    };
  }

  if (state === "stopped") {
    return {
      label:
        action === "create"
          ? intl.formatMessage({
              id: "conversation.fileChangeToolCall.stoppedCreating",
              defaultMessage: "Stopped creating",
            })
          : action === "delete"
            ? intl.formatMessage({
                id: "conversation.fileChangeToolCall.stoppedDeleting",
                defaultMessage: "Stopped deleting",
              })
            : intl.formatMessage({
                id: "conversation.fileChangeToolCall.stoppedEditing",
                defaultMessage: "Stopped editing",
              }),
      showActionLabel: true,
      expandedLabel: null,
    };
  }

  if (state === "streaming") {
    return {
      label:
        action === "create"
          ? intl.formatMessage({
              id: "conversation.fileChangeToolCall.creating",
              defaultMessage: "Creating",
            })
          : action === "delete"
            ? intl.formatMessage({
                id: "conversation.fileChangeToolCall.deleting",
                defaultMessage: "Deleting",
              })
            : intl.formatMessage({
                id: "conversation.fileChangeToolCall.editing",
                defaultMessage: "Editing",
              }),
      showActionLabel: true,
      expandedLabel: null,
    };
  }

  return {
    label:
      action === "create"
        ? intl.formatMessage({
            id: "conversation.fileChangeToolCall.created",
            defaultMessage: "Created",
          })
        : action === "delete"
          ? intl.formatMessage({
              id: "conversation.fileChangeToolCall.deleted",
              defaultMessage: "Deleted",
            })
          : intl.formatMessage({
              id: "conversation.fileChangeToolCall.edited",
              defaultMessage: "Edited",
            }),
    showActionLabel: true,
    expandedLabel:
      action === "create"
        ? intl.formatMessage({
            id: "conversation.fileChangeToolCall.createdFile",
            defaultMessage: "Created file",
          })
        : action === "delete"
          ? intl.formatMessage({
              id: "conversation.fileChangeToolCall.deletedFile",
              defaultMessage: "Deleted file",
            })
          : intl.formatMessage({
              id: "conversation.fileChangeToolCall.editedFile",
              defaultMessage: "Edited file",
            }),
  };
}

function hasVisibleDiffSummary(summary: CodexUnifiedDiffSummary | null): boolean {
  return summary != null && (summary.additions > 0 || summary.deletions > 0);
}

function DiffSummaryIndicator({
  action,
  summary,
}: {
  action: FileChangeRowAction;
  summary: CodexUnifiedDiffSummary | null;
}) {
  if (action === "delete") {
    return summary ? <span className="block size-1.5 rounded-full bg-token-charts-red/70" /> : null;
  }
  if (action === "create") {
    if (!hasVisibleDiffSummary(summary)) return null;
    return <span className="block size-1.5 rounded-full bg-token-charts-blue/70" />;
  }
  return null;
}

function resolveChangeBasePath(
  grantRoot: string | null | undefined,
  threadCwd: string | undefined,
  projectWorkspacePath: string | undefined,
): string | null {
  if (typeof grantRoot === "string" && grantRoot.trim().length > 0) return grantRoot;
  if (typeof threadCwd === "string" && threadCwd.trim().length > 0) return threadCwd;
  if (typeof projectWorkspacePath === "string" && projectWorkspacePath.trim().length > 0)
    return projectWorkspacePath;
  return null;
}

function buildFileChangeRow(
  intl: IntlShape,
  patchRow: CodexFileChangePatchRow,
  item: CodexTranscriptEntry,
  basePath: string | null,
  isTurnCancelled: boolean,
  automaticApprovalReviews: readonly CodexTranscriptEntry[],
  showDiffDetails: boolean,
): FileChangeRowModel {
  const unifiedDiff = showDiffDetails ? patchRow.unifiedDiff : null;
  const fileDiff = parseSingleFilePatch(unifiedDiff);
  const state = resolveFileChangeStatus(item, isTurnCancelled, automaticApprovalReviews);
  const labels = resolveRowLabels(intl, patchRow.action, state);
  const preview: FileChangeRowPreview =
    fileDiff && unifiedDiff
      ? {
          kind: "diff",
          unifiedDiff,
          fileDiff,
          copyText: unifiedDiff,
        }
      : {
          kind: "semantic",
          copyText: unifiedDiff,
        };

  return {
    key: patchRow.key,
    displayPath: patchRow.path,
    openPath: resolveOpenPath(patchRow.path, basePath),
    workspaceRoot: basePath,
    action: patchRow.action,
    state,
    label: labels.label,
    showActionLabel: labels.showActionLabel,
    expandedLabel: labels.expandedLabel,
    summary: showDiffDetails ? patchRow.summary : null,
    openLine: showDiffDetails ? patchRow.openLine : undefined,
    canExpand: showDiffDetails,
    diffPending:
      item.fileChange?.outputOmitted === true && patchRow.change.type === "nonRenderable",
    preview,
    change: patchRow.change,
    automaticApprovalReviews,
  };
}

export function buildFileChangeRows(
  item: CodexTranscriptEntry,
  threadCwd: string | undefined,
  projectWorkspacePath: string | undefined,
  isTurnCancelled = false,
  automaticApprovalReviews: readonly CodexTranscriptEntry[] = [],
  showDiffDetails = true,
  intl = getIntl(),
): FileChangeRowModel[] {
  const basePath = resolveChangeBasePath(item.grantRoot, threadCwd, projectWorkspacePath);
  return buildCodexFileChangePatchRows(item.fileChange?.changes).map((row) =>
    buildFileChangeRow(
      intl,
      row,
      item,
      basePath,
      isTurnCancelled,
      automaticApprovalReviews,
      showDiffDetails,
    ),
  );
}

function FileChangeCodePreview({ content }: { content: string }) {
  const preview = buildTextPreview(content, INLINE_TEXT_PREVIEW_MAX_CHARS);
  return (
    <CodeBlock className="vertical-scroll-fade-mask max-h-40 rounded-none border-0 bg-transparent px-2 py-2 text-size-chat [--edge-fade-distance:1rem]">
      {preview.text}
    </CodeBlock>
  );
}

function nonRenderableChangeMessage(intl: IntlShape, skipReason: ReviewSkipReason | null): string {
  if (skipReason === "tooLarge")
    return intl.formatMessage({
      id: "conversation.fileChangeToolCall.tooLarge",
      defaultMessage: "Change is too large to preview",
    });
  if (skipReason === "binary")
    return intl.formatMessage({
      id: "conversation.fileChangeToolCall.binary",
      defaultMessage: "Binary file not shown",
    });
  return intl.formatMessage({
    id: "conversation.fileChangeToolCall.unavailable",
    defaultMessage: "Diff unavailable",
  });
}

function SemanticChangePreview({
  row,
  detailFailed,
}: {
  row: FileChangeRowModel;
  detailFailed: boolean;
}) {
  const intl = useIntl();
  if (row.change.type === "add") {
    return <FileChangeCodePreview content={row.change.content} />;
  }

  if (row.change.type === "update") {
    return <FileChangeCodePreview content={row.change.unifiedDiff} />;
  }

  return (
    <div className="text-token-description-foreground/80 bg-token-editor-background flex w-full items-center justify-center px-2 pt-7 pb-8 text-size-chat">
      {row.diffPending ? (
        detailFailed ? (
          intl.formatMessage({
            id: "conversation.fileChangeToolCall.loadError",
            defaultMessage: "Unable to load diff",
          })
        ) : (
          <CodexShimmerText>
            {intl.formatMessage({
              id: "conversation.fileChangeToolCall.loadingDiff",
              defaultMessage: "Loading diff…",
            })}
          </CodexShimmerText>
        )
      ) : row.change.type === "delete" ? (
        intl.formatMessage({
          id: "conversation.fileChangeToolCall.contentsDeleted",
          defaultMessage: "Contents deleted",
        })
      ) : (
        nonRenderableChangeMessage(intl, row.change.safety.skipReason)
      )}
    </div>
  );
}

function PatchFrame({
  row,
  diffHostClassName,
  diffHostStyle,
  diffOptions,
  onOpenFile,
  isShortView,
  detailFailed,
}: {
  row: FileChangeRowModel;
  diffHostClassName: string;
  diffHostStyle: CSSProperties;
  diffOptions: ReturnType<typeof getNodexDiffOptions>;
  onOpenFile: ((intent?: FilenameOpenIntent) => void) | null;
  isShortView: boolean;
  detailFailed: boolean;
}) {
  const intl = useIntl();
  const preview =
    row.preview.kind === "diff" ? (
      <InlineFileDiff
        fileDiff={row.preview.fileDiff}
        className={cn(diffHostClassName, isShortView ? "max-h-25" : "max-h-60")}
        style={diffHostStyle}
        options={diffOptions}
        displayPath={row.displayPath}
      />
    ) : (
      <SemanticChangePreview row={row} detailFailed={detailFailed} />
    );

  return (
    <div className="border-token-border flex flex-col overflow-hidden rounded-lg border mt-1.5">
      <div className="text-size-chat-sm flex items-center justify-between gap-2 border-b border-token-border bg-token-list-hover-background/60 px-2.5 py-0.5 text-token-description-foreground/80">
        <div className="flex min-w-0 items-center gap-2">
          <FilenameButton
            displayPath={row.displayPath}
            onOpen={onOpenFile}
            className={cn(
              "text-token-description-foreground/80 cursor-interaction max-w-full truncate text-start hover:underline",
              !onOpenFile && "cursor-default no-underline",
            )}
          />
          {row.summary ? (
            <DiffStats
              additions={row.summary.additions}
              deletions={row.summary.deletions}
              showZero
            />
          ) : null}
        </div>
        {row.preview.copyText ? (
          <CopyMessageActionButton
            text={row.preview.copyText}
            label={intl.formatMessage({
              id: "conversation.fileChangeToolCall.copyDiff",
              defaultMessage: "Copy diff",
            })}
            copiedLabel={intl.formatMessage({
              id: "conversation.fileChangeToolCall.copiedDiff",
              defaultMessage: "Copied diff",
            })}
            tooltipLabel={intl.formatMessage({
              id: "conversation.fileChangeToolCall.copy",
              defaultMessage: "Copy",
            })}
            copiedTooltipLabel={intl.formatMessage({
              id: "conversation.fileChangeToolCall.copied",
              defaultMessage: "Copied",
            })}
          />
        ) : null}
      </div>
      <div className="bg-token-editor-background">{preview}</div>
    </div>
  );
}

function VisualizationActivityStatus({
  kind,
  isInProgress,
}: {
  kind: "create" | "update";
  isInProgress: boolean;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(
    {
      id: "conversation.fileChangeToolCall.visualizationActivity",
      defaultMessage:
        "{action, select, creating {Creating visualization} created {Created visualization} updating {Updating visualization} other {Updated visualization}}",
    },
    {
      action:
        kind === "create"
          ? isInProgress
            ? "creating"
            : "created"
          : isInProgress
            ? "updating"
            : "updated",
    },
  );
  return (
    <div
      data-file-change-visualization-status=""
      className="text-size-chat text-token-description-foreground/80"
    >
      {isInProgress ? (
        <CodexShimmerText>{label}</CodexShimmerText>
      ) : (
        <span className="text-token-conversation-summary-leading">{label}</span>
      )}
    </div>
  );
}

function PatchPathLink({
  displayPath,
  onOpen,
}: {
  displayPath: string;
  onOpen: (intent?: FilenameOpenIntent) => void;
}) {
  return (
    <NodexTooltip
      tooltipContent={<span className="font-mono">{displayPath}</span>}
      side="top"
      delay={0}
      tooltipBodyClassName="font-mono text-xs leading-4"
    >
      <span
        data-agent-activity-file-link
        role="link"
        tabIndex={0}
        className={ACTIVITY_INLINE_LINK_CLASS_NAME}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
              ? "external"
              : "primary",
          );
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpen("durable");
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          event.stopPropagation();
          onOpen("external");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.stopPropagation();
          event.preventDefault();
          onOpen("primary");
        }}
      >
        {basename(displayPath)}
      </span>
    </NodexTooltip>
  );
}

function FileChangeRow({
  item,
  row,
  diffHostClassName,
  diffHostStyle,
  diffOptions,
  onOpenFileInSidePanel,
  summaryIcon,
}: {
  item: CodexTranscriptEntry;
  row: FileChangeRowModel;
  diffHostClassName: string;
  diffHostStyle: CSSProperties;
  diffOptions: ReturnType<typeof getNodexDiffOptions>;
  onOpenFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
  summaryIcon: ReactNode;
}) {
  const intl = useIntl();
  const [isExpanded, setIsExpanded] = useState(false);
  // Opening a change reads the diffs its timeline withheld, once per open.
  const detail = useToolCallOutputDetail(item, isExpanded, row.diffPending);
  const fileReferenceRouter = useFileReferenceRouter();

  function openExternalFile() {
    if (!row.openPath) return;
    void fileReferenceRouter.open(
      {
        path: row.openPath,
        ...(row.openLine ? { line: row.openLine } : {}),
      },
      {
        external: true,
        title: basename(row.displayPath),
        cwd: row.workspaceRoot,
        workspaceRoot: row.workspaceRoot,
      },
    );
  }

  function openCollapsedFile(intent: FilenameOpenIntent = "primary") {
    if (!row.openPath) return;
    if (intent === "primary" && onOpenFileInSidePanel) {
      void onOpenFileInSidePanel({
        path: row.openPath,
        title: basename(row.displayPath),
        workspaceRoot: row.workspaceRoot,
        ...(row.openLine ? { line: row.openLine } : {}),
      });
      return;
    }
    if (intent === "external") {
      openExternalFile();
      return;
    }
    if (intent === "primary") {
      void fileReferenceRouter.open(
        {
          path: row.openPath,
          ...(row.openLine ? { line: row.openLine } : {}),
        },
        {
          title: basename(row.displayPath),
          cwd: row.workspaceRoot,
          workspaceRoot: row.workspaceRoot,
        },
      );
      return;
    }
    void fileReferenceRouter.open(
      {
        path: row.openPath,
        ...(row.openLine ? { line: row.openLine } : {}),
      },
      {
        mode: "durable",
        title: basename(row.displayPath),
        cwd: row.workspaceRoot,
        workspaceRoot: row.workspaceRoot,
      },
    );
  }

  const useExpandedSettledHeader = isExpanded && row.expandedLabel !== null;
  const summaryLabel =
    useExpandedSettledHeader && row.expandedLabel ? row.expandedLabel : row.label;
  const showInlineStats =
    !useExpandedSettledHeader &&
    (row.action === "delete" ? row.summary != null : hasVisibleDiffSummary(row.summary));
  const actionLabel = row.showActionLabel ? (
    row.state === "streaming" ? (
      <CodexShimmerText className="text-token-description-foreground/80 select-text [@media(hover:hover)]:group-[:hover:not(:has([data-agent-activity-file-link]:hover))]/activity-header:text-token-foreground">
        {summaryLabel}
      </CodexShimmerText>
    ) : row.state === "stopped" ? (
      <span className="text-token-description-foreground/80 select-text [@media(hover:hover)]:group-[:hover:not(:has([data-agent-activity-file-link]:hover))]/activity-header:text-token-foreground">
        {summaryLabel}
      </span>
    ) : (
      <CodexShimmerText
        active={false}
        className="text-token-description-foreground/80 select-text [@media(hover:hover)]:group-[:hover:not(:has([data-agent-activity-file-link]:hover))]/activity-header:text-token-foreground"
      >
        {summaryLabel}
      </CodexShimmerText>
    )
  ) : null;
  const hasApprovalReviews = row.automaticApprovalReviews.length > 0;
  const wasDeclinedByAutoReview = row.state === "auto-review-declined";
  const bodyContent = (
    <div>
      {hasApprovalReviews ? (
        <AutomaticApprovalReviewRows
          items={row.automaticApprovalReviews}
          isDeclined={wasDeclinedByAutoReview}
        />
      ) : null}
      <PatchFrame
        row={row}
        diffHostClassName={diffHostClassName}
        diffHostStyle={diffHostStyle}
        diffOptions={diffOptions}
        onOpenFile={row.openPath ? (intent) => openCollapsedFile(intent) : null}
        isShortView={row.state === "pending"}
        detailFailed={detail.error !== null}
      />
    </div>
  );
  const summary = wasDeclinedByAutoReview ? (
    <ActivityLinkSentence className="select-none">
      {intl.formatMessage({
        id: "conversation.fileChangeToolCall.declined",
        defaultMessage: "File change declined by auto-review:",
      })}{" "}
      <span className="flex min-w-0 text-token-text-secondary">
        <PatchPathLink displayPath={row.displayPath} onOpen={openCollapsedFile} />
      </span>
    </ActivityLinkSentence>
  ) : (
    <ActivityLinkSentence>
      {actionLabel}
      {!useExpandedSettledHeader ? (
        <>
          {row.state === "pending" ? null : <span> </span>}
          <PatchPathLink displayPath={row.displayPath} onOpen={openCollapsedFile} />
        </>
      ) : null}
    </ActivityLinkSentence>
  );
  const statsAccessory =
    showInlineStats && row.summary ? (
      <div className="flex items-center gap-1.5">
        <DiffStats
          additions={row.summary.additions}
          deletions={row.summary.deletions}
          showZero={row.action === "delete"}
          className="text-size-chat-sm leading-none"
        />
        <DiffSummaryIndicator action={row.action} summary={row.summary} />
      </div>
    ) : null;
  const accessory = (
    <>
      {statsAccessory}
      {hasApprovalReviews && !wasDeclinedByAutoReview ? <AutomaticApprovalReviewShield /> : null}
    </>
  );
  const disclosure = row.canExpand
    ? {
        expanded: isExpanded,
        onToggle: () => {
          setIsExpanded((current) => !current);
        },
      }
    : undefined;
  const header = (
    <ThreadRichActivityHeader
      accessibleLabel={intl.formatMessage(
        {
          id: "conversation.fileChangeToolCall.toggleDiff",
          defaultMessage: "Toggle diff for {name}",
        },
        { name: basename(row.displayPath) },
      )}
      accessory={accessory}
      className="text-token-conversation-body"
      disclosure={disclosure}
      icon={
        wasDeclinedByAutoReview ? <AutomaticApprovalReviewShield tone="warning" /> : summaryIcon
      }
      summary={summary}
      testId="file-change-row-header"
    />
  );
  const body = !row.canExpand ? null : row.state === "streaming" ? (
    isExpanded ? (
      <div data-file-change-row-body="">{bodyContent}</div>
    ) : null
  ) : (
    <ThreadActivityDisclosureRegion expanded={isExpanded}>
      <div data-file-change-row-body="">{bodyContent}</div>
    </ThreadActivityDisclosureRegion>
  );
  const rowContent = (
    <div
      className={cn(
        "relative flex min-w-0 flex-col overflow-clip",
        row.state === "pending" ? "rounded-xl" : "rounded-lg",
      )}
    >
      {header}
      {body}
    </div>
  );

  return rowContent;
}

export function FileChangeToolCall({
  item,
  projectWorkspacePath,
  threadCwd,
  isTurnCancelled = false,
  automaticApprovalReviews = EMPTY_AUTOMATIC_APPROVAL_REVIEWS,
  showDiffDetails = true,
  onOpenFileInSidePanel,
}: FileChangeToolCallProps) {
  const intl = useIntl();
  const { resolved } = useTheme();
  const { wrap } = useScopedAtomValue(reviewDiffPreferencesAtom);
  const rows = useMemo(
    () =>
      buildFileChangeRows(
        item,
        threadCwd,
        projectWorkspacePath,
        isTurnCancelled,
        automaticApprovalReviews,
        showDiffDetails,
        intl,
      ),
    [
      automaticApprovalReviews,
      intl,
      isTurnCancelled,
      item,
      projectWorkspacePath,
      showDiffDetails,
      threadCwd,
    ],
  );
  const diffOptions = useMemo(
    () => getNodexDiffOptions(resolved, true, { wrap }),
    [resolved, wrap],
  );
  const diffHostStyle = useMemo(() => getNodexDiffHostStyle(resolved), [resolved]);
  const diffHostClassName = `${NODEX_DIFF_HOST_CLASS} overflow-y-auto`;
  const state = resolveFileChangeStatus(item, isTurnCancelled, automaticApprovalReviews);
  const activity = resolveCodexFileChangeActivity({
    status: item.status,
    fileChange: item.fileChange,
  });
  const visualizationKind = resolveVisualizationActivityKind(
    item.fileChange?.visualizationActivities ?? [],
  );
  const showVisualization =
    visualizationKind !== null &&
    state !== "stopped" &&
    state !== "rejected" &&
    state !== "auto-review-declined";
  const summaryIcon = <ToolActivityIcon descriptor={semanticToolIcon("edit-files")} />;

  if (rows.length === 0 && !showVisualization) {
    if (
      activity.visibility !== "active" ||
      state === "stopped" ||
      state === "rejected" ||
      state === "auto-review-declined"
    )
      return null;
    return (
      <div className="text-size-chat text-token-description-foreground/80">
        <CodexShimmerText>
          {intl.formatMessage({
            id: "conversation.fileChangeToolCall.editingFiles",
            defaultMessage: "Editing files",
          })}
        </CodexShimmerText>
      </div>
    );
  }

  const content = (
    <div className="flex flex-col gap-[var(--conversation-patch-file-gap,var(--conversation-item-gap,16px))]">
      {showVisualization && visualizationKind ? (
        <VisualizationActivityStatus
          kind={visualizationKind}
          isInProgress={state === "streaming" || state === "pending"}
        />
      ) : null}
      {rows.map((row) => (
        <FileChangeRow
          key={row.key}
          item={item}
          row={row}
          diffHostClassName={diffHostClassName}
          diffHostStyle={diffHostStyle}
          diffOptions={diffOptions}
          onOpenFileInSidePanel={onOpenFileInSidePanel}
          summaryIcon={summaryIcon}
        />
      ))}
    </div>
  );

  return content;
}

export const fileChangeToolCallTestHelpers = {
  buildFileChangeRows,
  resolveOpenPath,
};
