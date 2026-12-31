import { FormattedMessage } from "@/lib/i18n";
import {
  groupQuietHeartbeats,
  projectVisibleQuietHeartbeat,
  type QuietHeartbeat,
  type QuietHeartbeatGroup,
} from "../projection/quiet-heartbeat";
import {
  LocalConversationQuietHeartbeat,
  LocalConversationQuietHeartbeatGroup,
} from "./local-conversation-quiet-heartbeat";
import { runSyncWithCleanup } from "@/lib/run-with-cleanup";
import {
  memo,
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefCallback,
} from "react";
import { flushSync } from "react-dom";
import { scheduleAfterPaint } from "@/lib/schedule-after-paint";
import type { CodexConversationChildMembership } from "../../../lib/types";
import type { ReviewOpenIntent } from "@/features/review/model/review-view-state";
import { cn } from "../../../lib/utils";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import type {
  CodexHistoryBoundaryRef,
  CodexHistoryRow,
} from "../../../../shared/codex-conversation-state/codex-history-topology";
import {
  codexConversationHistoryTurnItemsRefKey,
  type CodexConversationHistoryTurnItemsRef,
} from "../../../../shared/codex-conversation-history-page";
import {
  isNormalizedConversationTurnEntry,
  readConversationTurnListEntryStatus,
} from "../selectors";
import {
  CODEX_HISTORY_VIEWPORT_FOLLOW_PX,
  projectCodexHistoryViewportBoundary,
  type CodexHistoryViewportBoundary,
  type CodexHistoryViewportRow,
} from "../../../../shared/codex-history-policy";
import type {
  ThreadComposerShellBackgroundAgentRowModel,
  ThreadPlanSidePanelState,
  ThreadStageActions,
  UserTurnEdit,
} from "../thread-stage-types";
import {
  buildVirtualizedTurnLayout,
  buildVirtualizedTurnListRestoreState,
  buildPendingLatestTurnSubmitPlacement,
  continueTurnRenderKeys,
  isRewindSurvivorLatestTurn,
  resolveAnchorPreservedDistanceFromBottom,
  resolveInitialVirtualizedTurnViewportState,
  resolveMeasuredVisibleAnchorKey,
  resolveRetainedContentRange,
  resolveRenderedRangeForPendingScrollTarget,
  resolveTargetCenterDistanceFromBottom,
  resolveThreadLatestTurnFollowState,
  resolveTurnCenterDistanceFromBottom,
  resolveVirtualizedTurnViewportState,
  resolveVisibleTurnRangeFromBottomDistance,
  shouldPreserveLatestTurnHeight,
  shouldFollowMeasuredTurnGrowth,
  THREAD_NEAR_BOTTOM_THRESHOLD_PX,
  type ThreadLatestTurnFollowState,
  type VirtualizedLatestTurnRestoreState,
  type VirtualizedTurnListRestoreState,
  type VirtualizedTurnViewportState,
  type VisibleTurnRange,
} from "./local-conversation-turn-virtualization";
import {
  useLocalConversationThreadScrollController,
  type LocalConversationThreadScrollControllerValue,
} from "./local-conversation-thread-scroll-controller";
import { useCodexTranscriptLatestTurnMetadata } from "../normalized-transcript-hooks";
import { LocalConversationTurnEntry } from "./local-conversation-turn-entry";
import { ThreadRenderBoundary } from "./shared/thread-render-boundary";
import { LocalConversationRealtimeTranscript } from "./local-conversation-realtime-transcript";
import {
  readRealtimeTranscriptViewportAnchor,
  resolveRealtimeTranscriptRestoreState,
} from "./local-conversation-realtime-transcript-restore";
import {
  readContentLayoutTopPx,
  readConversationContentAnchors,
  resolveConversationContentAnchor,
  type ConversationContentAnchor,
} from "./local-conversation-content-anchor";
import {
  isCodexNativeTimelineTurnEntry,
  isCodexRealtimeTimelineEntry,
  isCodexTimelineTurnEntry,
  readLatestCodexTimelineTurnEntry,
  type CodexTimelineViewEntry,
} from "../projection/normalized-timeline-entries";
import {
  useLocalConversationEditingTurnIds,
  useLocalConversationTurnCollapseOverride,
} from "./local-conversation-thread-view-state";
import {
  createLocalConversationHistoryGapRequestCoordinator,
  createLocalConversationHistoryRequestGate,
  historyLoadReachPx,
  isLocalConversationHistoryGapDemanded,
  LocalConversationHistoryGap,
  type LocalConversationHistoryGapLayout,
  type LocalConversationHistoryGapRow,
  type LocalConversationHistoryGapRequestState,
  type LocalConversationHistoryRequestGateState,
} from "./local-conversation-history-gap";

const TURN_GAP_PX = 12;
/** A scroll target mounts this many rows around it before the DOM reveals it. */
const SCROLL_TARGET_OVERSCAN_TURNS = 2;
const COLLAPSED_VISIBLE_TURNS = 3;
const DEFAULT_VIEWPORT_HEIGHT_PX = 800;
const NO_RETAINED_TURN_KEYS: readonly string[] = Object.freeze([]);
function readCodexWindowZoom(element: HTMLElement | null): number {
  if (element === null || typeof window === "undefined") return 1;
  const value = window.getComputedStyle(element).getPropertyValue("--codex-window-zoom");
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function readMeasuredBlockSizePx(entry: ResizeObserverEntry): number {
  const borderBoxSize = entry.borderBoxSize;
  const size = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
  const blockSize = size?.blockSize;
  if (typeof blockSize === "number" && Number.isFinite(blockSize) && blockSize >= 0) {
    return blockSize;
  }
  const rectHeight = entry.contentRect.height;
  if (Number.isFinite(rectHeight) && rectHeight >= 0) return rectHeight;
  return readElementBlockSizePx(entry.target as HTMLElement);
}

function readElementBlockSizePx(element: HTMLElement): number {
  const rectHeight = element.getBoundingClientRect().height;
  if (Number.isFinite(rectHeight) && rectHeight >= 0)
    return rectHeight / readCodexWindowZoom(element);
  return element.offsetHeight;
}

function normalizeMeasuredHeightPx(heightPx: number): number {
  return Math.max(1, heightPx);
}

function readPhysicalPixelScale(element: HTMLElement | null): number {
  const ratio = window.devicePixelRatio;
  return readCodexWindowZoom(element) * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
}

function readVisibleBottomOverflowPx(scrollElement: HTMLElement, targetBottomPx: number) {
  const bounds = scrollElement.getBoundingClientRect();
  const scale = bounds.height / (scrollElement.offsetHeight || 1) || 1;
  const padding =
    Number.parseFloat(scrollElement.style.getPropertyValue("--thread-scroll-padding-bottom")) || 0;
  return (targetBottomPx - bounds.bottom) / scale + Math.max(scrollElement.clientTop, padding);
}

/** Reveal only as far as the bottom needs, stopping before the Turn's top leaves the viewport. */
function revealSubmittedTurn(
  scrollElement: HTMLElement,
  target: HTMLElement,
  scrollController: Pick<
    LocalConversationThreadScrollControllerValue,
    "getScrollDistanceFromBottomPx" | "compensateScrollToDistanceFromBottomPx"
  >,
) {
  if (!scrollElement.contains(target)) return;
  const top = readContentLayoutTopPx(target);
  const delta = Math.min(
    readVisibleBottomOverflowPx(scrollElement, top + target.getBoundingClientRect().height),
    (top - scrollElement.getBoundingClientRect().top) / (scrollElement.currentCSSZoom || 1),
  );
  if (delta > 0)
    scrollController.compensateScrollToDistanceFromBottomPx(
      Math.max(0, scrollController.getScrollDistanceFromBottomPx() - delta),
    );
}

/**
 * Reads the reader's bottom distance from the committed content box. A measured row can overflow
 * its committed height before layout includes it; that overflow is not yet distance to compensate.
 */
function readCommittedScrollDistanceFromBottomPx(scrollElement: HTMLElement): number | null {
  const content = scrollElement.firstElementChild;
  if (content === null || scrollElement.clientHeight <= 0) return null;
  const contentRect = content.getBoundingClientRect();
  if (contentRect.height <= 0) return null;
  const scrollTop = scrollElement.scrollTop;
  const contentBottomPx =
    scrollTop +
    (contentRect.bottom - scrollElement.getBoundingClientRect().top) /
      readCodexWindowZoom(scrollElement);
  return Math.max(0, Math.round(contentBottomPx) - scrollElement.clientHeight) - scrollTop;
}

/** Converts a content distance into the list root's own bottom distance. */
function resolveListRootDistanceFromBottomPx(input: {
  readonly contentDistanceFromBottomPx: number;
  readonly listRoot: HTMLElement | null;
  readonly scrollElement: HTMLElement | null;
}): number {
  const { contentDistanceFromBottomPx, listRoot, scrollElement } = input;
  const scrollContent = scrollElement?.firstElementChild;
  if (!scrollElement || !scrollContent || !listRoot) return contentDistanceFromBottomPx;
  return (
    contentDistanceFromBottomPx -
    (scrollContent.getBoundingClientRect().bottom - listRoot.getBoundingClientRect().bottom) /
      readCodexWindowZoom(scrollElement)
  );
}

export type LocalConversationVirtualizedTurnTargetResolver = (
  turnElement: HTMLElement,
) => HTMLElement | null;

export type LocalConversationVirtualizedTurnListEntry = CodexTimelineViewEntry;

const NO_TURN_RENDER_KEYS: ReadonlyMap<string, string> = new Map();
const turnRenderIdentity = (turnKey: string) => `turn:${turnKey}`;

function readTurnRenderIdentities(
  entry: LocalConversationVirtualizedTurnListEntry,
): readonly [turn: string, ...rest: string[]] {
  const turn = turnRenderIdentity(entry.turnKey);
  if (isCodexRealtimeTimelineEntry(entry)) return [turn];
  const openingId = isNormalizedConversationTurnEntry(entry)
    ? !isCodexTimelineTurnEntry(entry) || entry.timelineSlice.includeInput
      ? entry.openingMessageId
      : null
    : entry.turn.clientUserMessageId;
  return openingId ? [turn, `opening:${openingId}`] : [turn];
}

function readTimelineEntryStatus(entry: LocalConversationVirtualizedTurnListEntry) {
  return isCodexRealtimeTimelineEntry(entry)
    ? "completed"
    : readConversationTurnListEntryStatus(entry);
}

type LocalConversationVirtualizedHistoryRow =
  | {
      readonly kind: "content";
      readonly layoutKey: string;
      readonly entry: LocalConversationVirtualizedTurnListEntry;
      readonly quietHeartbeat?: QuietHeartbeat;
      readonly quietGroup?: QuietHeartbeatGroup;
      /** A later beat listed beneath its group's row. */
      readonly quietNested?: boolean;
    }
  | {
      readonly kind: "gap";
      readonly layoutKey: string;
      readonly row: LocalConversationHistoryGapRow;
    };

function readHistoryRowItemIds(
  entry: LocalConversationVirtualizedTurnListEntry,
): readonly (string | undefined)[] {
  if (isCodexRealtimeTimelineEntry(entry)) return [];
  return isNormalizedConversationTurnEntry(entry) ? entry.turnItemIds : entry.turn.itemIds;
}

function projectHistoryViewportRow(
  row: LocalConversationVirtualizedHistoryRow,
  turnIndex: number,
): CodexHistoryViewportRow {
  if (row.kind === "gap")
    return { kind: "gap", turnIndex, insideTurn: row.row.insideTurn === true };
  return {
    kind: "content",
    turnId: row.entry.turnId,
    turnIndex,
    status: readTimelineEntryStatus(row.entry),
    turnItemIds: readHistoryRowItemIds(row.entry),
  };
}

function buildLocalConversationVirtualizedHistoryRows(input: {
  readonly entries: readonly LocalConversationVirtualizedTurnListEntry[];
  readonly historyRows: readonly CodexHistoryRow[] | undefined;
}): readonly LocalConversationVirtualizedHistoryRow[] {
  const entriesByTurnKey = new Map(input.entries.map((entry) => [entry.turnKey, entry]));
  if (!input.historyRows) {
    return input.entries.map((entry) => ({
      kind: "content",
      layoutKey: entry.turnKey,
      entry,
    }));
  }

  const representedTurnKeys = new Set<string>();
  const rows: LocalConversationVirtualizedHistoryRow[] = [];
  for (const row of input.historyRows) {
    if (row.kind === "gap") {
      rows.push({ kind: "gap", layoutKey: `\u0000${row.key}`, row });
      continue;
    }
    const entry = entriesByTurnKey.get(row.turnKey);
    if (!entry || representedTurnKeys.has(entry.turnKey)) continue;
    representedTurnKeys.add(entry.turnKey);
    rows.push({ kind: "content", layoutKey: entry.turnKey, entry });
  }
  for (const entry of input.entries) {
    if (representedTurnKeys.has(entry.turnKey)) continue;
    // A canonical occurrence belongs at its sparse position; only independent overlays append.
    if (
      !isCodexRealtimeTimelineEntry(entry) &&
      isNormalizedConversationTurnEntry(entry) &&
      entry.historyPositionKey !== undefined
    )
      continue;
    rows.push({ kind: "content", layoutKey: entry.turnKey, entry });
  }
  return rows;
}

function readQuietHeartbeat(
  row: LocalConversationVirtualizedHistoryRow,
  pendingQuestionTurnIds: ReadonlySet<string> | undefined,
): QuietHeartbeat | null {
  if (row.kind === "gap" || isCodexRealtimeTimelineEntry(row.entry)) return null;
  const { entry } = row;
  if (entry.turnId !== null && pendingQuestionTurnIds?.has(entry.turnId)) return null;
  return isNormalizedConversationTurnEntry(entry)
    ? (entry.quietHeartbeat ?? null)
    : projectVisibleQuietHeartbeat(entry);
}

function toggleKey(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export interface LocalConversationVirtualizedTurnListApi {
  scrollToKey: (
    turnKey: string,
    getTargetElement?: LocalConversationVirtualizedTurnTargetResolver,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<void>;
  setScrollMode: ReturnType<typeof useLocalConversationThreadScrollController>["setScrollMode"];
  getScrollMode: ReturnType<typeof useLocalConversationThreadScrollController>["getScrollMode"];
}

interface LocalConversationVirtualizedTurnListProps {
  /** Only the main viewport owns local submit placement. */
  submitPlacementEnabled?: boolean;
  entries: LocalConversationVirtualizedTurnListEntry[];
  pendingQuestionTurnIds?: ReadonlySet<string>;
  /** Keep interactive rows connected without mounting the interval between them and the viewport. */
  retainedTurnKeys?: readonly string[];
  conversationId: string;
  childMemberships?: readonly CodexConversationChildMembership[];
  parentModel?: string | null;
  backgroundAgentRows?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  threadCwd: string | null;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  /** Turns whose user message can be rewritten; every later Turn leaves with the edit. */
  editableTurnIds: ReadonlySet<string>;
  /** Why a person's own message cannot be edited, by its Turn. */
  userTurnEditRefusals?: Readonly<Record<string, string>>;
  canForkFromTurn: boolean;
  initialCollapsedAgentBodyByTurnSearchKey?: Readonly<Record<string, boolean>>;
  onEditUserTurn?: (input: UserTurnEdit) => void | Promise<void>;
  onForkTurnMessage?: (input: {
    threadId: string;
    turnId: string;
    message: string;
    isLatestTurn: boolean;
  }) => void | Promise<void>;
  onOpenTurnDiffReview?: (intent: ReviewOpenIntent) => void | Promise<void>;
  onOpenTurnDiffFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
  onOpenSideChat?: ThreadStageActions["onOpenSideChat"];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
  onOpenSummaryAutomation?: ThreadStageActions["onOpenSummaryAutomation"];
  onOpenMcpAppSidePanel?: ThreadStageActions["onOpenMcpAppSidePanel"];
  onOpenPlanInSidePanel?: ThreadStageActions["onOpenPlanInSidePanel"];
  onClosePlanSidePanel?: ThreadStageActions["onClosePlanSidePanel"];
  planSidePanelState?: ThreadPlanSidePanelState | null;
  turnDiffHoverPreviewDisabled?: boolean;
  onApiChange?: (api: LocalConversationVirtualizedTurnListApi | null) => void;
  initialScrollOffset?: number | null;
  initialRestoreState?: VirtualizedTurnListRestoreState | null;
  initialLatestTurnRestoreState?: VirtualizedLatestTurnRestoreState | null;
  onRestoreStateChange?: (state: VirtualizedTurnListRestoreState | null) => void;
  onLatestTurnRestoreStateChange?: (
    state: VirtualizedLatestTurnRestoreState | null,
    distanceFromBottomPx: number,
  ) => void;
  onVisibleContentReady?: () => void;
  historyRows?: readonly CodexHistoryRow[];
  historyRequestSource?: object;
  onLoadHistoryBoundary?: (boundary: CodexHistoryBoundaryRef) => Promise<unknown>;
  onHistoryRetentionBoundaryChange?: (
    boundary: CodexHistoryViewportBoundary | null | undefined,
  ) => void;
  historyTurnItemsRefs?: Readonly<
    Record<
      string,
      {
        readonly older: CodexConversationHistoryTurnItemsRef | null;
        readonly newer: CodexConversationHistoryTurnItemsRef | null;
      }
    >
  >;
  onLoadHistoryTurnItems?: (items: CodexConversationHistoryTurnItemsRef) => Promise<unknown>;
  latestTurnSynchronousMeasurementKey?: string | number;
  scrollElement: HTMLDivElement | null;
  className?: string;
}

interface LatestTurnHeightChange {
  followContentHeightPx: number | null;
  heightDeltaPx: number | null;
  heightPx: number | null;
  turnElement: HTMLElement | null;
}

/** True when latest-turn following owns this measurement's scroll write. */
type LatestTurnHeightChangeHandler = (change: LatestTurnHeightChange) => boolean;

interface VirtualizedTurnViewportChange {
  distanceFromBottomPx: number;
  gaps: readonly LocalConversationHistoryGapLayout[];
  turns: readonly {
    readonly turnId: string;
    readonly startPx: number;
    readonly endPx: number;
    readonly hasResidentItems: boolean;
  }[];
  target: { originPx: number; targetPx: number } | null;
  totalHeightPx: number;
  viewportEndPx: number;
  viewportHeightPx: number;
  viewportRevision: number;
  viewportStartPx: number;
}

interface PendingVirtualizedTurnScrollTarget {
  complete: () => void;
  getTargetElement?: LocalConversationVirtualizedTurnTargetResolver;
  requestId: number;
  turnKey: string;
}

interface TurnMeasurement {
  element: HTMLElement;
  heightPx: number;
}

interface PendingLayoutEffect {
  latestTurnHeightChange: LatestTurnHeightChange | null;
  restoreScrollDistanceFromBottom: boolean;
  nativeScrollDistanceFromBottomPx: number | null;
  turnHeightsByKey: Record<string, number>;
}

interface ObservedElementMetadata {
  kind: "turn" | "latest-turn-follow-content";
  turnKey?: string;
}

interface CoreProps extends Omit<
  LocalConversationVirtualizedTurnListProps,
  | "initialLatestTurnRestoreState"
  | "historyRows"
  | "onLatestTurnRestoreStateChange"
  | "onLoadHistoryBoundary"
  | "historyTurnItemsRefs"
  | "onLoadHistoryTurnItems"
  | "scrollElement"
> {
  historyGapState: LocalConversationHistoryGapRequestState;
  historyItemState: LocalConversationHistoryRequestGateState;
  historyItemRefs: LocalConversationVirtualizedTurnListProps["historyTurnItemsRefs"];
  retryHistoryItems: (ref: CodexConversationHistoryTurnItemsRef) => void;
  retryHistoryBoundary: (boundary: CodexHistoryBoundaryRef) => void;
  historyRows?: readonly CodexHistoryRow[];
  initialScrollOffset: number;
  onLatestTurnHeightChange: LatestTurnHeightChangeHandler;
  onViewportChange?: (change: VirtualizedTurnViewportChange) => void;
  preserveMeasuredTurnViewport?: boolean;
  scrollController: LocalConversationThreadScrollControllerValue;
  getPendingRestoreScrollDistanceFromBottomPx: () => number | null;
  hasPendingLatestTurnSubmitPlacement: () => boolean;
  onSubmitPlacementLayout: () => boolean;
  restoreScrollDistanceFromBottomPx: () => void;
}

interface MeasuredTurnProps {
  retainedTopPx?: number;
  measuredHeightPx?: number;
  constrainedHeightPx?: number;
  entry: LocalConversationVirtualizedTurnListEntry;
  quietHeartbeat?: QuietHeartbeat;
  quietGroup?: QuietHeartbeatGroup;
  quietNested?: boolean;
  heartbeatExpanded?: boolean;
  groupExpanded?: boolean;
  onToggleHeartbeat?: (key: string) => void;
  onToggleHeartbeatGroup?: (key: string) => void;
  conversationId: string;
  childMemberships?: readonly CodexConversationChildMembership[];
  parentModel?: string | null;
  backgroundAgentRows?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  threadCwd: string | null;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  initialCollapsedOverride?: boolean;
  canEditTurnUserPrefix: boolean;
  userTurnEditRefusal?: string;
  canForkTurn: boolean;
  onEditUserTurn?: (input: UserTurnEdit) => void | Promise<void>;
  onForkTurnMessage?: (input: {
    threadId: string;
    turnId: string;
    message: string;
    isLatestTurn: boolean;
  }) => void | Promise<void>;
  onOpenTurnDiffReview?: (intent: ReviewOpenIntent) => void | Promise<void>;
  onOpenTurnDiffFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
  onOpenSideChat?: ThreadStageActions["onOpenSideChat"];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
  onOpenSummaryAutomation?: ThreadStageActions["onOpenSummaryAutomation"];
  onOpenMcpAppSidePanel?: ThreadStageActions["onOpenMcpAppSidePanel"];
  onOpenPlanInSidePanel?: ThreadStageActions["onOpenPlanInSidePanel"];
  onClosePlanSidePanel?: ThreadStageActions["onClosePlanSidePanel"];
  planSidePanelState?: ThreadPlanSidePanelState | null;
  turnDiffHoverPreviewDisabled?: boolean;
  isLatestTurn: boolean;
  latestTurnFollowContentRef?: RefCallback<HTMLDivElement>;
  observeTurnElement: (turnKey: string, element: HTMLElement) => () => void;
  onContentCommitted: (turnKey: string) => void;
  historyItemRef?: CodexConversationHistoryTurnItemsRef;
  historyItemLoading?: boolean;
  retryHistoryItems?: (ref: CodexConversationHistoryTurnItemsRef) => void;
}

function MeasuredTurnComponent({
  retainedTopPx,
  measuredHeightPx,
  constrainedHeightPx,
  entry,
  quietHeartbeat,
  quietGroup,
  quietNested = false,
  heartbeatExpanded = false,
  groupExpanded = false,
  onToggleHeartbeat,
  onToggleHeartbeatGroup,
  conversationId,
  childMemberships,
  parentModel,
  backgroundAgentRows,
  threadCwd,
  projectWorkspacePath,
  projectlessOutputDirectory,
  initialCollapsedOverride,
  canEditTurnUserPrefix,
  userTurnEditRefusal,
  canForkTurn,
  onEditUserTurn,
  onForkTurnMessage,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenSideChat,
  onOpenThread,
  onOpenSubagentsPanel,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  onOpenPlanInSidePanel,
  onClosePlanSidePanel,
  planSidePanelState,
  turnDiffHoverPreviewDisabled = false,
  isLatestTurn,
  latestTurnFollowContentRef,
  observeTurnElement,
  onContentCommitted,
  historyItemRef,
  historyItemLoading,
  retryHistoryItems,
}: MeasuredTurnProps) {
  const [collapsedOverride, setCollapsedOverride] = useLocalConversationTurnCollapseOverride({
    conversationId,
    turnSearchKey: entry.turnSearchKey,
    initialOverride: initialCollapsedOverride,
  });
  const cleanupRef = useRef<(() => void) | null>(null);
  const handleElementRef = useCallback(
    (element: HTMLDivElement | null) => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      if (element === null) return;
      cleanupRef.current = observeTurnElement(entry.turnKey, element);
    },
    [entry.turnKey, observeTurnElement],
  );

  useLayoutEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );

  const turnContent = (
    <div
      ref={handleElementRef}
      className="[&_[data-virtualized-turn-content]]:[content-visibility:visible]"
      data-thread-turn-id={entry.turnKey}
      data-turn-key={entry.turnKey}
    >
      {quietGroup ? (
        <LocalConversationQuietHeartbeatGroup
          group={quietGroup}
          expanded={groupExpanded}
          onToggle={() => onToggleHeartbeatGroup?.(quietGroup.firstKey)}
        />
      ) : null}
      {quietHeartbeat && (!quietGroup || groupExpanded) ? (
        <LocalConversationQuietHeartbeat
          beat={quietHeartbeat}
          expanded={heartbeatExpanded}
          nested={quietNested || Boolean(quietGroup)}
          onToggle={() => {
            if (!heartbeatExpanded) setCollapsedOverride(false);
            onToggleHeartbeat?.(entry.turnKey);
          }}
        />
      ) : null}
      {quietHeartbeat && (!heartbeatExpanded || (quietGroup && !groupExpanded)) ? null : (
        <ThreadRenderBoundary
          partKey={entry.turnKey}
          streaming={readTimelineEntryStatus(entry) === "inProgress"}
        >
          {isCodexRealtimeTimelineEntry(entry) ? (
            <LocalConversationRealtimeTranscript
              entry={entry}
              conversationId={conversationId}
              cwd={threadCwd}
            />
          ) : (
            <LocalConversationTurnEntry
              onContentCommitted={onContentCommitted}
              conversationId={conversationId}
              childMemberships={childMemberships}
              parentModel={parentModel}
              backgroundAgentRows={backgroundAgentRows}
              entry={entry}
              cwd={threadCwd}
              persistedCollapsed={collapsedOverride ?? undefined}
              onSetCollapsed={setCollapsedOverride}
              canEditTurnUserPrefix={canEditTurnUserPrefix}
              userTurnEditRefusal={userTurnEditRefusal}
              canForkTurn={canForkTurn}
              projectWorkspacePath={projectWorkspacePath}
              projectlessOutputDirectory={projectlessOutputDirectory}
              threadCwd={threadCwd}
              onEditUserTurn={onEditUserTurn}
              onForkTurnMessage={onForkTurnMessage}
              onOpenTurnDiffReview={onOpenTurnDiffReview}
              onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
              onOpenSideChat={onOpenSideChat}
              onOpenThread={onOpenThread}
              onOpenSubagentsPanel={onOpenSubagentsPanel}
              onOpenSummaryAutomation={onOpenSummaryAutomation}
              onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
              onOpenPlanInSidePanel={onOpenPlanInSidePanel}
              onClosePlanSidePanel={onClosePlanSidePanel}
              planSidePanelState={planSidePanelState}
              turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
              latestTurnFollowContentRef={isLatestTurn ? latestTurnFollowContentRef : undefined}
            />
          )}
        </ThreadRenderBoundary>
      )}
      {historyItemRef ? (
        <div className="flex min-h-9 items-center justify-center">
          {historyItemLoading ? (
            <span role="status">
              <ActivitySpinnerIcon className="icon-xs" />
              <span className="sr-only">
                <FormattedMessage
                  id="conversation.virtualizedTurnList.loadingHistory"
                  defaultMessage="Loading history"
                />
              </span>
            </span>
          ) : (
            <button
              type="button"
              className="text-xs text-token-text-secondary hover:text-token-foreground"
              onClick={() => retryHistoryItems?.(historyItemRef)}
            >
              <FormattedMessage
                id="conversation.virtualizedTurnList.retry"
                defaultMessage="Try again"
              />
            </button>
          )}
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      className={cn(
        retainedTopPx !== undefined && "absolute inset-x-0",
        constrainedHeightPx !== undefined && "overflow-hidden",
      )}
      style={{ height: measuredHeightPx ?? constrainedHeightPx, top: retainedTopPx }}
    >
      {turnContent}
    </div>
  );
}

const MeasuredTurn = memo(
  MeasuredTurnComponent,
  (left, right) =>
    left.retainedTopPx === right.retainedTopPx &&
    left.measuredHeightPx === right.measuredHeightPx &&
    left.constrainedHeightPx === right.constrainedHeightPx &&
    left.entry === right.entry &&
    left.quietHeartbeat === right.quietHeartbeat &&
    left.quietGroup === right.quietGroup &&
    left.quietNested === right.quietNested &&
    left.heartbeatExpanded === right.heartbeatExpanded &&
    left.groupExpanded === right.groupExpanded &&
    left.onToggleHeartbeat === right.onToggleHeartbeat &&
    left.onToggleHeartbeatGroup === right.onToggleHeartbeatGroup &&
    left.conversationId === right.conversationId &&
    left.parentModel === right.parentModel &&
    left.backgroundAgentRows === right.backgroundAgentRows &&
    left.threadCwd === right.threadCwd &&
    left.projectWorkspacePath === right.projectWorkspacePath &&
    left.projectlessOutputDirectory === right.projectlessOutputDirectory &&
    left.initialCollapsedOverride === right.initialCollapsedOverride &&
    left.canEditTurnUserPrefix === right.canEditTurnUserPrefix &&
    left.userTurnEditRefusal === right.userTurnEditRefusal &&
    left.canForkTurn === right.canForkTurn &&
    left.onEditUserTurn === right.onEditUserTurn &&
    left.onForkTurnMessage === right.onForkTurnMessage &&
    left.onOpenTurnDiffReview === right.onOpenTurnDiffReview &&
    left.onOpenTurnDiffFileInSidePanel === right.onOpenTurnDiffFileInSidePanel &&
    left.onOpenSideChat === right.onOpenSideChat &&
    left.onOpenThread === right.onOpenThread &&
    left.onOpenSubagentsPanel === right.onOpenSubagentsPanel &&
    left.onOpenSummaryAutomation === right.onOpenSummaryAutomation &&
    left.onOpenMcpAppSidePanel === right.onOpenMcpAppSidePanel &&
    left.onOpenPlanInSidePanel === right.onOpenPlanInSidePanel &&
    left.onClosePlanSidePanel === right.onClosePlanSidePanel &&
    left.planSidePanelState === right.planSidePanelState &&
    left.turnDiffHoverPreviewDisabled === right.turnDiffHoverPreviewDisabled &&
    left.isLatestTurn === right.isLatestTurn &&
    left.latestTurnFollowContentRef === right.latestTurnFollowContentRef &&
    left.historyItemRef === right.historyItemRef &&
    left.historyItemLoading === right.historyItemLoading &&
    left.retryHistoryItems === right.retryHistoryItems &&
    left.observeTurnElement === right.observeTurnElement &&
    left.onContentCommitted === right.onContentCommitted,
);

function LocalConversationVirtualizedTurnListCore({
  entries,
  pendingQuestionTurnIds,
  retainedTurnKeys = NO_RETAINED_TURN_KEYS,
  historyRows,
  conversationId,
  childMemberships,
  parentModel,
  backgroundAgentRows,
  threadCwd,
  projectWorkspacePath,
  projectlessOutputDirectory,
  editableTurnIds,
  userTurnEditRefusals,
  canForkFromTurn,
  initialCollapsedAgentBodyByTurnSearchKey,
  onEditUserTurn,
  onForkTurnMessage,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenSideChat,
  onOpenThread,
  onOpenSubagentsPanel,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  onOpenPlanInSidePanel,
  onClosePlanSidePanel,
  planSidePanelState,
  turnDiffHoverPreviewDisabled = false,
  onApiChange,
  initialScrollOffset,
  initialRestoreState = null,
  onRestoreStateChange,
  onVisibleContentReady,
  latestTurnSynchronousMeasurementKey,
  className,
  onLatestTurnHeightChange,
  onViewportChange,
  onHistoryRetentionBoundaryChange,
  historyGapState,
  historyItemState,
  historyItemRefs,
  retryHistoryItems,
  retryHistoryBoundary,
  preserveMeasuredTurnViewport = false,
  scrollController,
  getPendingRestoreScrollDistanceFromBottomPx,
  hasPendingLatestTurnSubmitPlacement,
  onSubmitPlacementLayout,
  restoreScrollDistanceFromBottomPx,
}: CoreProps) {
  const {
    addScrollListener,
    addUserScrollListener,
    compensateScrollToDistanceFromBottomPx,
    getLastScrollDistanceFromBottomPx,
    getRetainedScrollDistanceFromBottomPx,
    reconcilePendingUserScroll,
    getScrollDistanceFromBottomPx,
    getScrollMode,
    getUnroundedScrollDistanceFromBottomPx,
    scrollToDistanceFromBottomPx,
    setScrollMode,
    shouldFollowContentGrowth,
  } = scrollController;
  const resolvedInitialRestoreState = resolveRealtimeTranscriptRestoreState(
    initialRestoreState,
    entries,
  );
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>(
    () => resolvedInitialRestoreState?.turnHeightsByKey ?? {},
  );
  const [listRoot, setListRoot] = useState<HTMLDivElement | null>(null);
  const [pixelScale, setPixelScale] = useState(() =>
    readPhysicalPixelScale(scrollController.getScrollElement()),
  );
  const pixelScaleRef = useRef(pixelScale);
  const latestNativeTurnKey = useMemo(
    () => readLatestCodexTimelineTurnEntry(entries)?.turnKey ?? null,
    [entries],
  );
  const [expandedBeats, setExpandedBeats] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const toggleBeat = useCallback((key: string) => {
    setExpandedBeats((keys) => toggleKey(keys, key));
  }, []);
  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups((keys) => toggleKey(keys, key));
  }, []);
  const historyLayoutRows = useMemo(
    () =>
      buildLocalConversationVirtualizedHistoryRows({ entries, historyRows }).map((row) => {
        if (row.kind === "gap") return row;
        const quietHeartbeat = readQuietHeartbeat(row, pendingQuestionTurnIds);
        return quietHeartbeat ? { ...row, quietHeartbeat } : row;
      }),
    [entries, historyRows, pendingQuestionTurnIds],
  );
  const quietGroups = useMemo(
    () =>
      groupQuietHeartbeats(historyLayoutRows, (row) =>
        row.kind === "content" ? (row.quietHeartbeat ?? null) : null,
      ),
    [historyLayoutRows],
  );
  const rows = useMemo(
    () =>
      historyLayoutRows.flatMap<LocalConversationVirtualizedHistoryRow>((row) => {
        if (row.kind === "gap") return [row];
        const group = quietGroups.get(row.layoutKey);
        if (!group) return [row];
        if (group.firstKey === row.layoutKey) return [{ ...row, quietGroup: group }];
        return expandedGroups.has(group.firstKey) ? [{ ...row, quietNested: true }] : [];
      }),
    [historyLayoutRows, quietGroups, expandedGroups],
  );
  const turnRenderIdentities = useMemo(
    () => rows.flatMap((row) => (row.kind === "gap" ? [] : [readTurnRenderIdentities(row.entry)])),
    [rows],
  );
  // A handoff between Turn keys or a newly revealed opening message keeps the mounted Turn.
  const [previousTurnRenderKeys, setTurnRenderKeys] = useState(() =>
    continueTurnRenderKeys(NO_TURN_RENDER_KEYS, turnRenderIdentities),
  );
  const turnRenderKeys = continueTurnRenderKeys(previousTurnRenderKeys, turnRenderIdentities);
  if (turnRenderKeys !== previousTurnRenderKeys) setTurnRenderKeys(turnRenderKeys);
  const layoutEntries = useMemo(
    () =>
      rows.map((row) => ({
        turnKey: row.layoutKey,
        estimatedHeightPx:
          row.kind === "gap"
            ? row.row.estimatedHeightPx
            : row.quietHeartbeat && !expandedBeats.has(row.layoutKey)
              ? 28
              : isCodexRealtimeTimelineEntry(row.entry) &&
                  row.entry.itemType === "transcriptSegment"
                ? row.entry.estimatedHeightPx
                : null,
        type: row.kind,
      })),
    [rows, expandedBeats],
  );
  const layout = useMemo(
    () =>
      buildVirtualizedTurnLayout({
        entries: layoutEntries,
        gapPx: TURN_GAP_PX,
        measuredHeightsByKey: measuredHeights,
        pixelScale,
      }),
    [layoutEntries, measuredHeights, pixelScale],
  );
  const retainedTurnIndices = useMemo(
    () =>
      [...new Set([...retainedTurnKeys, scrollController.nativeFindTurnKey])]
        .flatMap((key) => {
          const index = key === null ? undefined : layout.turnIndexByKey.get(key);
          return index !== undefined && rows[index]?.kind === "content" ? [index] : [];
        })
        .sort((left, right) => left - right),
    [layout.turnIndexByKey, retainedTurnKeys, rows, scrollController.nativeFindTurnKey],
  );
  const retainedTurnIndicesRef = useRef(retainedTurnIndices);
  useInsertionEffect(() => {
    retainedTurnIndicesRef.current = retainedTurnIndices;
  }, [retainedTurnIndices]);
  const [virtualViewportState, setVirtualViewportState] = useState<VirtualizedTurnViewportState>(
    () =>
      resolveInitialVirtualizedTurnViewportState({
        distanceFromBottomPx: initialScrollOffset,
        initialRestoreState: resolvedInitialRestoreState,
        layout,
        viewportHeightPx: DEFAULT_VIEWPORT_HEIGHT_PX,
      }),
  );
  const [pendingScrollTarget, setPendingScrollTarget] =
    useState<PendingVirtualizedTurnScrollTarget | null>(null);
  const requestIdRef = useRef(0);
  const activePendingTargetRef = useRef<PendingVirtualizedTurnScrollTarget | null>(null);
  const layoutRef = useRef(layout);
  const previousLayoutRef = useRef(layout);
  const preMeasurementLayoutRef = useRef<typeof layout | null>(null);
  const measuredHeightsRef = useRef(measuredHeights);
  const virtualViewportStateRef = useRef(virtualViewportState);
  const latestNativeTurnKeyRef = useRef(latestNativeTurnKey);
  const rowsRef = useRef(rows);
  const layoutEntriesRef = useRef(layoutEntries);
  const listRootRef = useRef<HTMLDivElement | null>(null);
  const visibleContentReadyRef = useRef(false);
  const turnElementsByKeyRef = useRef(new Map<string, HTMLElement>());
  const observedElementMetadataRef = useRef(new Map<Element, ObservedElementMetadata>());
  const pendingTurnMeasurementsRef = useRef(new Map<string, TurnMeasurement>());
  const followContentHeightsRef = useRef(new Map<HTMLElement, number>());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const measurementFrameRef = useRef<number | null>(null);
  const measurementPassCountRef = useRef(0);
  const [, setMeasurementFrame] = useState<number | null>(null);
  const pendingLayoutEffectRef = useRef<PendingLayoutEffect | null>(null);
  const [, setContentCommitRevision] = useState(0);
  const contentAnchorsRef = useRef<readonly ConversationContentAnchor[]>(
    resolvedInitialRestoreState?.realtimeAnchor
      ? [
          {
            element: null,
            attribute: "data-native-realtime-item-id",
            key: resolvedInitialRestoreState.realtimeAnchor.itemId,
            topWithinViewportPx: resolvedInitialRestoreState.realtimeAnchor.topWithinViewportPx,
          },
        ]
      : [],
  );
  const restoringInitialContentAnchorRef = useRef(
    Boolean(resolvedInitialRestoreState?.realtimeAnchor),
  );
  const applyingContentAnchorRef = useRef(false);
  const viewportRevisionRef = useRef(0);
  const lastScrollElementRef = useRef<HTMLDivElement | null>(null);
  const onRestoreStateChangeRef = useRef(onRestoreStateChange);
  useInsertionEffect(() => {
    onRestoreStateChangeRef.current = onRestoreStateChange;
  }, [onRestoreStateChange]);

  useInsertionEffect(() => {
    pixelScaleRef.current = pixelScale;
    layoutRef.current =
      measuredHeights === measuredHeightsRef.current
        ? layout
        : buildVirtualizedTurnLayout({
            entries: layoutEntries,
            gapPx: TURN_GAP_PX,
            measuredHeightsByKey: measuredHeightsRef.current,
            pixelScale,
          });
    latestNativeTurnKeyRef.current = latestNativeTurnKey;
    rowsRef.current = rows;
    layoutEntriesRef.current = layoutEntries;
    listRootRef.current = listRoot;
    if (listRootRef.current)
      listRootRef.current.style.height = `${layoutRef.current.totalHeightPx}px`;
    if (scrollController.scrollElement)
      lastScrollElementRef.current = scrollController.scrollElement;
  }, [
    latestNativeTurnKey,
    layout,
    layoutEntries,
    listRoot,
    measuredHeights,
    pixelScale,
    rows,
    scrollController.scrollElement,
  ]);

  // The raw cache can advance without React when rounded geometry stays unchanged.
  /* eslint-disable react/exhaustive-effect-dependencies */
  useLayoutEffect(() => {
    if (measuredHeights !== measuredHeightsRef.current)
      setMeasuredHeights(measuredHeightsRef.current);
  }, [layoutEntries, measuredHeights, pixelScale]);
  /* eslint-enable react/exhaustive-effect-dependencies */

  const publishViewportState = useCallback((next: VirtualizedTurnViewportState) => {
    const previous = virtualViewportStateRef.current;
    virtualViewportStateRef.current = next;
    if (
      previous.renderedRange.startIndex === next.renderedRange.startIndex &&
      previous.renderedRange.endIndex === next.renderedRange.endIndex &&
      previous.turnKeys.length === next.turnKeys.length &&
      previous.turnKeys.every((key, index) => key === next.turnKeys[index])
    )
      return;
    setVirtualViewportState(next);
  }, []);

  const readScrollElement = scrollController.getScrollElement;
  const getScrollElement = useCallback(() => {
    const element = readScrollElement();
    if (element) lastScrollElementRef.current = element;
    return element;
  }, [readScrollElement]);

  /** Content distance before uncommitted row growth, including a pending native gesture. */
  const readMeasuredScrollDistanceFromBottomPx = useCallback(() => {
    const element = getScrollElement();
    const committedDistancePx =
      element === null ? null : readCommittedScrollDistanceFromBottomPx(element);
    return committedDistancePx === null ? getLastScrollDistanceFromBottomPx() : committedDistancePx;
  }, [getLastScrollDistanceFromBottomPx, getScrollElement]);

  const emitViewportChange = useCallback(
    (
      distanceFromBottomPx: number,
      viewportHeightPx: number,
      previousDistanceFromBottomPx?: number,
    ) => {
      if (!onViewportChange && !onHistoryRetentionBoundaryChange) return;
      const currentLayout = layoutRef.current;
      const viewportEndPx = Math.max(
        0,
        Math.min(currentLayout.totalHeightPx, currentLayout.totalHeightPx - distanceFromBottomPx),
      );
      const viewportStartPx = Math.max(0, viewportEndPx - viewportHeightPx);
      const followedRange = resolveVisibleTurnRangeFromBottomDistance({
        distanceFromBottomPx: 0,
        layout: currentLayout,
        overscanCount: 0,
        viewportHeightPx: viewportHeightPx + CODEX_HISTORY_VIEWPORT_FOLLOW_PX,
      });
      onHistoryRetentionBoundaryChange?.(
        projectCodexHistoryViewportBoundary({
          distanceFromBottom: distanceFromBottomPx,
          hasPendingScrollTarget:
            activePendingTargetRef.current !== null ||
            getPendingRestoreScrollDistanceFromBottomPx() !== null,
          viewportRows: rowsRef.current
            .slice(followedRange.startIndex, followedRange.endIndex)
            .map((row, index) => projectHistoryViewportRow(row, followedRange.startIndex + index)),
          retainedRows: retainedTurnIndicesRef.current.flatMap((index) => {
            const row = rowsRef.current[index];
            return row ? [projectHistoryViewportRow(row, index)] : [];
          }),
        }),
      );
      const previousViewportEndPx =
        previousDistanceFromBottomPx == null
          ? viewportEndPx
          : Math.max(
              0,
              Math.min(
                currentLayout.totalHeightPx,
                currentLayout.totalHeightPx - previousDistanceFromBottomPx,
              ),
            );
      const previousViewportStartPx = Math.max(0, previousViewportEndPx - viewportHeightPx);
      const gaps: LocalConversationHistoryGapLayout[] = [];
      const turns: VirtualizedTurnViewportChange["turns"][number][] = [];
      for (const [index, row] of rowsRef.current.entries()) {
        const startPx = currentLayout.topOffsetsPx[index];
        const heightPx = currentLayout.heightsPx[index];
        if (startPx == null || heightPx == null) continue;
        if (row.kind === "gap") {
          gaps.push({ row: row.row, startPx, endPx: startPx + heightPx });
          continue;
        }
        if (row.entry.turnId) {
          turns.push({
            turnId: row.entry.turnId,
            startPx,
            endPx: startPx + heightPx,
            hasResidentItems: readHistoryRowItemIds(row.entry).length > 0,
          });
        }
      }
      const target =
        previousDistanceFromBottomPx == null
          ? null
          : viewportStartPx < previousViewportStartPx
            ? { originPx: previousViewportStartPx, targetPx: viewportStartPx }
            : viewportEndPx > previousViewportEndPx
              ? { originPx: previousViewportEndPx, targetPx: viewportEndPx }
              : null;
      onViewportChange?.({
        distanceFromBottomPx,
        gaps,
        turns,
        target,
        totalHeightPx: currentLayout.totalHeightPx,
        viewportEndPx,
        viewportHeightPx,
        viewportRevision: viewportRevisionRef.current,
        viewportStartPx,
      });
    },
    [
      getPendingRestoreScrollDistanceFromBottomPx,
      onHistoryRetentionBoundaryChange,
      onViewportChange,
    ],
  );

  const updateViewportState = useCallback(
    (
      distanceFromBottomPx: number,
      viewportHeightPx: number,
      previousDistanceFromBottomPx?: number,
      advanceViewportRevision = false,
    ) => {
      if (advanceViewportRevision) viewportRevisionRef.current += 1;
      const next = resolveVirtualizedTurnViewportState({
        current: virtualViewportStateRef.current,
        distanceFromBottomPx,
        layout: layoutRef.current,
        viewportHeightPx,
      });
      publishViewportState(next);
      emitViewportChange(distanceFromBottomPx, viewportHeightPx, previousDistanceFromBottomPx);
    },
    [emitViewportChange, publishViewportState],
  );

  const canPreserveContentAnchor = useCallback(
    () =>
      preserveMeasuredTurnViewport &&
      (restoringInitialContentAnchorRef.current || getScrollMode() === "user") &&
      !hasPendingLatestTurnSubmitPlacement() &&
      activePendingTargetRef.current === null &&
      getPendingRestoreScrollDistanceFromBottomPx() === null,
    [
      getPendingRestoreScrollDistanceFromBottomPx,
      getScrollMode,
      hasPendingLatestTurnSubmitPlacement,
      preserveMeasuredTurnViewport,
    ],
  );
  const readContentAnchor = useCallback(() => {
    const root = listRootRef.current;
    if (!root) return null;
    return resolveConversationContentAnchor(contentAnchorsRef.current, root);
  }, []);
  const getIntendedContentAnchorTopPx = useCallback(
    (anchor: ConversationContentAnchor) =>
      anchor.topWithinViewportPx +
      getRetainedScrollDistanceFromBottomPx() -
      getLastScrollDistanceFromBottomPx(),
    [getLastScrollDistanceFromBottomPx, getRetainedScrollDistanceFromBottomPx],
  );
  const handleTurnContentCommitted = useCallback(
    (turnKey: string) => {
      if (!canPreserveContentAnchor()) return;
      const row = turnElementsByKeyRef.current.get(turnKey);
      const resolved = readContentAnchor();
      const scroll = getScrollElement();
      if (!row || !resolved || !scroll || !row.contains(resolved.element)) return;
      const viewport = scroll.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      if (rowRect.bottom <= viewport.top || rowRect.top >= viewport.bottom) return;
      const currentTop =
        (readContentLayoutTopPx(resolved.element) - viewport.top) / readCodexWindowZoom(scroll);
      if (Math.abs(currentTop - getIntendedContentAnchorTopPx(resolved.anchor)) < 0.01) return;
      // A Turn subscription can move content without changing its row height or list props.
      // Join the existing measured transaction before publishing a new virtual range.
      pendingTurnMeasurementsRef.current.set(turnKey, { element: row, heightPx: 0 });
      setContentCommitRevision((revision) => revision + 1);
    },
    [
      canPreserveContentAnchor,
      getIntendedContentAnchorTopPx,
      getScrollElement,
      readContentAnchor,
      setContentCommitRevision,
    ],
  );
  const captureContentAnchors = useCallback(
    (intendedPrimaryTopPx?: number) => {
      if (hasPendingLatestTurnSubmitPlacement()) {
        contentAnchorsRef.current = [];
        restoringInitialContentAnchorRef.current = false;
        return;
      }
      if (applyingContentAnchorRef.current || restoringInitialContentAnchorRef.current) return;
      const scrollElement = getScrollElement();
      if (
        !scrollElement ||
        !preserveMeasuredTurnViewport ||
        getScrollMode() === "stickToBottom" ||
        activePendingTargetRef.current !== null
      ) {
        contentAnchorsRef.current = [];
        return;
      }
      // Store sampled anchors in the committed frame before a pending native scroll event.
      const pendingMovementPx =
        getRetainedScrollDistanceFromBottomPx() - getLastScrollDistanceFromBottomPx();
      const primary = intendedPrimaryTopPx === undefined ? null : readContentAnchor();
      const anchors = readConversationContentAnchors({
        scrollElement,
        rows: turnElementsByKeyRef.current,
        windowZoom: readCodexWindowZoom(scrollElement),
      }).map((anchor) => ({
        ...anchor,
        topWithinViewportPx: anchor.topWithinViewportPx - pendingMovementPx,
      }));
      // Keep the primary identity while refreshing the measured fallback coordinates.
      // Rebase the command's target only by movement still awaiting acknowledgement.
      contentAnchorsRef.current = primary
        ? [
            {
              ...primary.anchor,
              element: primary.element,
              topWithinViewportPx: intendedPrimaryTopPx! - pendingMovementPx,
            },
            ...anchors.filter(
              (anchor) =>
                anchor.attribute !== primary.anchor.attribute || anchor.key !== primary.anchor.key,
            ),
          ]
        : anchors;
    },
    [
      getLastScrollDistanceFromBottomPx,
      getRetainedScrollDistanceFromBottomPx,
      getScrollElement,
      getScrollMode,
      hasPendingLatestTurnSubmitPlacement,
      preserveMeasuredTurnViewport,
      readContentAnchor,
    ],
  );
  const restoreContentAnchor = useCallback(() => {
    if (!canPreserveContentAnchor()) return false;
    const resolved = readContentAnchor();
    const scrollElement = getScrollElement();
    if (!resolved || !scrollElement) return false;
    const currentTopWithinViewportPx =
      (readContentLayoutTopPx(resolved.element) - scrollElement.getBoundingClientRect().top) /
      readCodexWindowZoom(scrollElement);
    const intendedPrimaryTopPx = getIntendedContentAnchorTopPx(resolved.anchor);
    const distance =
      getUnroundedScrollDistanceFromBottomPx(getScrollDistanceFromBottomPx()) +
      intendedPrimaryTopPx -
      currentTopWithinViewportPx;
    applyingContentAnchorRef.current = true;
    runSyncWithCleanup(
      () => compensateScrollToDistanceFromBottomPx(distance),
      () => {
        applyingContentAnchorRef.current = false;
      },
    );
    restoringInitialContentAnchorRef.current = false;
    // A native boundary establishes the reachable coordinate for later layout changes.
    captureContentAnchors(
      distance >= 0 &&
        distance <= Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight)
        ? intendedPrimaryTopPx
        : undefined,
    );
    return true;
  }, [
    canPreserveContentAnchor,
    captureContentAnchors,
    compensateScrollToDistanceFromBottomPx,
    getScrollDistanceFromBottomPx,
    getScrollElement,
    getUnroundedScrollDistanceFromBottomPx,
    getIntendedContentAnchorTopPx,
    readContentAnchor,
  ]);

  const restoreInitialViewport = useCallback(() => {
    restoreScrollDistanceFromBottomPx();
    // The saved distance can leave the same rows mounted. Restore the saved leaf here
    // so it can correct that distance even when no new list commit is needed.
    if (restoringInitialContentAnchorRef.current) restoreContentAnchor();
  }, [restoreContentAnchor, restoreScrollDistanceFromBottomPx]);

  const reportLatestTurnFollowContentHeight = useCallback(() => {
    let heightPx = 0;
    let lastElement: HTMLElement | null = null;
    for (const [element, elementHeightPx] of followContentHeightsRef.current) {
      heightPx += elementHeightPx;
      if (
        lastElement === null ||
        lastElement.compareDocumentPosition(element) === Node.DOCUMENT_POSITION_FOLLOWING
      ) {
        lastElement = element;
      }
    }
    if (lastElement === null) return;
    onLatestTurnHeightChange({
      followContentHeightPx: heightPx,
      heightDeltaPx: null,
      heightPx: null,
      turnElement: lastElement,
    });
  }, [onLatestTurnHeightChange]);

  const applyMeasurementEffects = useCallback(
    (effect: PendingLayoutEffect) => {
      if (effect.latestTurnHeightChange && onLatestTurnHeightChange(effect.latestTurnHeightChange))
        return;
      if (hasPendingLatestTurnSubmitPlacement()) return;
      if (effect.restoreScrollDistanceFromBottom) restoreScrollDistanceFromBottomPx();
      else if (
        effect.nativeScrollDistanceFromBottomPx !== null &&
        !(canPreserveContentAnchor() && readContentAnchor())
      ) {
        compensateScrollToDistanceFromBottomPx(effect.nativeScrollDistanceFromBottomPx);
      }
      restoreContentAnchor();
    },
    [
      canPreserveContentAnchor,
      readContentAnchor,
      restoreContentAnchor,
      compensateScrollToDistanceFromBottomPx,
      hasPendingLatestTurnSubmitPlacement,
      onLatestTurnHeightChange,
      restoreScrollDistanceFromBottomPx,
    ],
  );

  // Keep native observer callbacks current across both geometry and owner changes.
  const applyTurnMeasurements = useCallback(
    (
      measurements: Map<string, TurnMeasurement>,
      sync: boolean,
      source: "measured" | "controller" = "measured",
    ): boolean => {
      if (measurements.size === 0) return false;
      const scrollElement = getScrollElement();
      if (scrollElement?.getClientRects().length === 0) return false;
      reconcilePendingUserScroll();
      const currentHeights = measuredHeightsRef.current;
      const currentLayout = layoutRef.current;
      const currentViewport = virtualViewportStateRef.current;
      const previousEffect = pendingLayoutEffectRef.current;
      const measuredScrollDistanceFromBottomPx =
        source === "controller"
          ? getRetainedScrollDistanceFromBottomPx()
          : readMeasuredScrollDistanceFromBottomPx();
      let nextHeights = currentHeights;
      let layoutChanged = false;
      let measuredDistanceDeltaPx = 0;
      let latestTurnHeightDeltaPx = 0;
      let latestTurnElement: HTMLElement | null = null;
      const latestTurnKey = latestNativeTurnKeyRef.current;
      const pendingRestoreDistanceFromBottomPx = preserveMeasuredTurnViewport
        ? null
        : getPendingRestoreScrollDistanceFromBottomPx();
      // Growth from the reader's first visible row downward extends away from the viewport top;
      // only growth before that row moves what the reader sees.
      let referenceBottomOffsetPx = previousEffect
        ? currentViewport.distanceFromBottomPx
        : measuredScrollDistanceFromBottomPx;
      if (
        preserveMeasuredTurnViewport &&
        activePendingTargetRef.current === null &&
        getPendingRestoreScrollDistanceFromBottomPx() === null
      ) {
        const previousLayout = previousLayoutRef.current;
        const anchorLayout =
          previousLayout.turnKeys.length === currentLayout.turnKeys.length &&
          previousLayout.turnKeys.every((key, index) => key === currentLayout.turnKeys[index])
            ? currentLayout
            : previousLayout;
        const anchorDistancePx =
          anchorLayout === currentLayout
            ? (previousEffect?.nativeScrollDistanceFromBottomPx ??
              measuredScrollDistanceFromBottomPx)
            : measuredScrollDistanceFromBottomPx;
        let anchorKey = resolveMeasuredVisibleAnchorKey({
          distanceFromBottomPx: resolveListRootDistanceFromBottomPx({
            contentDistanceFromBottomPx: anchorDistancePx,
            listRoot: listRootRef.current,
            scrollElement,
          }),
          layout: anchorLayout,
          measuredHeightsByKey: currentHeights,
          nextLayout: currentLayout,
          viewportHeightPx: currentViewport.viewportHeightPx,
        });
        const focused = scrollElement?.ownerDocument.activeElement;
        const focusedRow = focused?.closest<HTMLElement>("[data-turn-key]");
        const focusedTurnKey = focusedRow?.dataset.turnKey;
        if (
          scrollElement &&
          focused &&
          focusedTurnKey &&
          turnElementsByKeyRef.current.get(focusedTurnKey) === focusedRow
        ) {
          const focusedRect = focused.getBoundingClientRect();
          const viewport = scrollElement.getBoundingClientRect();
          if (focusedRect.bottom > viewport.top && focusedRect.top < viewport.bottom)
            anchorKey = focusedTurnKey;
        }
        const anchorIndex =
          anchorKey === null ? undefined : currentLayout.turnIndexByKey.get(anchorKey);
        if (anchorIndex !== undefined)
          referenceBottomOffsetPx =
            currentLayout.bottomOffsetsPx[anchorIndex] ?? referenceBottomOffsetPx;
      }

      for (const [turnKey, measurement] of measurements) {
        if (turnElementsByKeyRef.current.get(turnKey) !== measurement.element) continue;
        if (!Number.isFinite(measurement.heightPx) || measurement.heightPx < 0) continue;
        const nextHeightPx = normalizeMeasuredHeightPx(measurement.heightPx);
        if (currentHeights[turnKey] === nextHeightPx) continue;
        if (nextHeights === currentHeights) {
          nextHeights = { ...currentHeights };
        }
        nextHeights[turnKey] = nextHeightPx;

        const turnIndex = currentLayout.turnIndexByKey.get(turnKey);
        if (turnIndex == null) continue;
        const roundedHeightPx =
          Math.round(nextHeightPx * pixelScaleRef.current) / pixelScaleRef.current;
        const layoutHeightPx = currentLayout.heightsPx[turnIndex] ?? roundedHeightPx;
        const layoutDeltaPx = roundedHeightPx - layoutHeightPx;
        layoutChanged =
          layoutChanged || currentHeights[turnKey] === undefined || layoutDeltaPx !== 0;
        if (turnKey === latestTurnKey) {
          latestTurnHeightDeltaPx += currentHeights[turnKey] === undefined ? 0 : layoutDeltaPx;
          latestTurnElement = measurement.element;
        }
        const bottomOffsetPx = currentLayout.bottomOffsetsPx[turnIndex] ?? 0;
        const isLatestTurn = turnKey === latestTurnKey;
        if (
          layoutDeltaPx !== 0 &&
          bottomOffsetPx <= referenceBottomOffsetPx &&
          (preserveMeasuredTurnViewport ||
            (pendingRestoreDistanceFromBottomPx !== null && !isLatestTurn))
        ) {
          measuredDistanceDeltaPx += layoutDeltaPx;
        }
      }

      if (nextHeights === currentHeights) return false;
      if (!layoutChanged) {
        measuredHeightsRef.current = nextHeights;
        return false;
      }

      const nextLayout = buildVirtualizedTurnLayout({
        entries: layoutEntriesRef.current,
        gapPx: TURN_GAP_PX,
        measuredHeightsByKey: nextHeights,
        pixelScale: pixelScaleRef.current,
      });
      const followMeasuredGrowth =
        preserveMeasuredTurnViewport &&
        shouldFollowMeasuredTurnGrowth({
          shouldFollowContentGrowth: shouldFollowContentGrowth(),
          physicalDistanceFromBottomPx: measuredScrollDistanceFromBottomPx,
        }) &&
        latestTurnElement?.querySelector("[data-preserve-turn-viewport]") == null;
      const restoreScrollDistanceFromBottom =
        previousEffect?.restoreScrollDistanceFromBottom === true ||
        pendingRestoreDistanceFromBottomPx !== null;
      const retainedNativeDistancePx =
        previousEffect?.nativeScrollDistanceFromBottomPx ?? measuredScrollDistanceFromBottomPx;
      let scrollDistanceFromBottomPx: number | null = null;
      if (!restoreScrollDistanceFromBottom) {
        scrollDistanceFromBottomPx = followMeasuredGrowth
          ? 0
          : measuredDistanceDeltaPx !== 0
            ? getUnroundedScrollDistanceFromBottomPx(retainedNativeDistancePx) +
              measuredDistanceDeltaPx
            : preserveMeasuredTurnViewport || latestTurnElement === null
              ? retainedNativeDistancePx
              : null;
      }
      const nextDistanceFromBottomPx = restoreScrollDistanceFromBottom
        ? (pendingRestoreDistanceFromBottomPx ?? currentViewport.distanceFromBottomPx)
        : scrollDistanceFromBottomPx === null
          ? currentViewport.distanceFromBottomPx
          : Math.max(0, scrollDistanceFromBottomPx);

      // Keep the reader's mounted content until its measured layout can restore the anchor.
      // Publishing a range from the old bottom distance can otherwise unmount it first.
      const retainedRange =
        activePendingTargetRef.current === null &&
        getScrollMode() !== "stickToBottom" &&
        readContentAnchor()
          ? (resolveRetainedContentRange({
              previousTurnKeys: currentViewport.turnKeys,
              previousRange: currentViewport.renderedRange,
              layout: nextLayout,
            }) ?? currentViewport.renderedRange)
          : null;
      const nextViewport = retainedRange
        ? { ...currentViewport, turnKeys: nextLayout.turnKeys, renderedRange: retainedRange }
        : resolveVirtualizedTurnViewportState({
            current: currentViewport,
            distanceFromBottomPx: nextDistanceFromBottomPx,
            layout: nextLayout,
            viewportHeightPx: currentViewport.viewportHeightPx,
          });
      const latestTurnIndex = latestTurnKey
        ? nextLayout.turnIndexByKey.get(latestTurnKey)
        : undefined;
      const measurementEffect: PendingLayoutEffect = {
        latestTurnHeightChange:
          latestTurnElement !== null || previousEffect?.latestTurnHeightChange
            ? {
                followContentHeightPx: null,
                heightDeltaPx:
                  latestTurnHeightDeltaPx +
                  (previousEffect?.latestTurnHeightChange?.heightDeltaPx ?? 0),
                heightPx:
                  latestTurnIndex === undefined
                    ? null
                    : (nextLayout.heightsPx[latestTurnIndex] ?? null),
                turnElement:
                  latestTurnElement ?? previousEffect?.latestTurnHeightChange?.turnElement ?? null,
              }
            : null,
        restoreScrollDistanceFromBottom,
        nativeScrollDistanceFromBottomPx: scrollDistanceFromBottomPx,
        turnHeightsByKey: nextHeights,
      };
      // A same-row submit reveals after child layout. Publish its measured content first.
      const publishLatestMeasurementImmediately =
        activePendingTargetRef.current === null &&
        measurements.size === 1 &&
        latestTurnElement !== null &&
        latestTurnKey === currentLayout.turnKeys.at(-1) &&
        pendingLayoutEffectRef.current === null &&
        nextViewport === currentViewport &&
        nextLayout.gapsBeforePx.at(-1) === currentLayout.gapsBeforePx.at(-1);
      for (const [turnKey, measurement] of measurements) {
        const index = nextLayout.turnIndexByKey.get(turnKey);
        const wrapper = measurement.element.parentElement;
        if (
          turnElementsByKeyRef.current.get(turnKey) !== measurement.element ||
          index === undefined ||
          !wrapper
        )
          continue;
        wrapper.style.height = `${nextLayout.heightsPx[index]}px`;
        wrapper.style.minHeight = "";
      }
      if (publishLatestMeasurementImmediately && listRootRef.current) {
        measuredHeightsRef.current = nextHeights;
        layoutRef.current = nextLayout;
        previousLayoutRef.current = nextLayout;
        listRootRef.current.style.height = `${nextLayout.totalHeightPx}px`;
        applyMeasurementEffects(measurementEffect);
        return true;
      }
      pendingLayoutEffectRef.current = measurementEffect;

      const commit = () => {
        if (preMeasurementLayoutRef.current === null)
          preMeasurementLayoutRef.current = currentLayout;
        measuredHeightsRef.current = nextHeights;
        layoutRef.current = nextLayout;
        setMeasuredHeights(nextHeights);
        publishViewportState(nextViewport);
      };
      if (sync) {
        flushSync(commit);
      } else {
        commit();
      }
      return true;
    },
    [
      applyMeasurementEffects,
      getScrollMode,
      readContentAnchor,
      getRetainedScrollDistanceFromBottomPx,
      reconcilePendingUserScroll,
      getPendingRestoreScrollDistanceFromBottomPx,
      getScrollElement,
      getUnroundedScrollDistanceFromBottomPx,
      preserveMeasuredTurnViewport,
      publishViewportState,
      readMeasuredScrollDistanceFromBottomPx,
      shouldFollowContentGrowth,
    ],
  );

  const measurementCallbacksRef = useRef({
    applyTurnMeasurements,
    reportLatestTurnFollowContentHeight,
  });
  useInsertionEffect(() => {
    measurementCallbacksRef.current = {
      applyTurnMeasurements,
      reportLatestTurnFollowContentHeight,
    };
  }, [applyTurnMeasurements, reportLatestTurnFollowContentHeight]);

  const getResizeObserver = useCallback(() => {
    if (typeof ResizeObserver === "undefined") return null;
    if (resizeObserverRef.current) return resizeObserverRef.current;
    resizeObserverRef.current = new ResizeObserver((entries) => {
      const measurements = new Map<string, TurnMeasurement>();
      let followContentChanged = false;
      for (const entry of entries) {
        const metadata = observedElementMetadataRef.current.get(entry.target);
        if (!metadata) continue;
        const heightPx = readMeasuredBlockSizePx(entry);
        if (!Number.isFinite(heightPx) || heightPx < 0) continue;
        const element = entry.target as HTMLElement;
        if (metadata.kind === "turn") {
          if (metadata.turnKey) measurements.set(metadata.turnKey, { element, heightPx });
          continue;
        }
        followContentHeightsRef.current.set(element, heightPx);
        followContentChanged = true;
      }
      measurementCallbacksRef.current.applyTurnMeasurements(measurements, true);
      if (followContentChanged)
        measurementCallbacksRef.current.reportLatestTurnFollowContentHeight();
    });
    return resizeObserverRef.current;
  }, []);

  const observeTurnElement = useCallback(
    (turnKey: string, element: HTMLElement) => {
      turnElementsByKeyRef.current.set(turnKey, element);
      observedElementMetadataRef.current.set(element, { kind: "turn", turnKey });
      pendingTurnMeasurementsRef.current.set(turnKey, { element, heightPx: 0 });
      const observer = getResizeObserver();
      observer?.observe(element);
      return () => {
        observer?.unobserve(element);
        observedElementMetadataRef.current.delete(element);
        if (pendingTurnMeasurementsRef.current.get(turnKey)?.element === element)
          pendingTurnMeasurementsRef.current.delete(turnKey);
        if (turnElementsByKeyRef.current.get(turnKey) === element)
          turnElementsByKeyRef.current.delete(turnKey);
      };
    },
    [getResizeObserver],
  );

  const observeLatestTurnFollowContent = useCallback<RefCallback<HTMLDivElement>>(
    (element: HTMLDivElement | null) => {
      if (element === null) return;
      observedElementMetadataRef.current.set(element, { kind: "latest-turn-follow-content" });
      followContentHeightsRef.current.set(element, 0);
      const observer = getResizeObserver();
      observer?.observe(element);
      return () => {
        observer?.unobserve(element);
        observedElementMetadataRef.current.delete(element);
        followContentHeightsRef.current.delete(element);
      };
    },
    [getResizeObserver],
  );

  const finishPendingScroll = useCallback((target: PendingVirtualizedTurnScrollTarget) => {
    queueMicrotask(() => {
      if (activePendingTargetRef.current === target) {
        target.complete();
        activePendingTargetRef.current = null;
      }
      setPendingScrollTarget((current) => (current === target ? null : current));
    });
  }, []);

  const scrollToKey = useCallback(
    (
      turnKey: string,
      getTargetElement?: LocalConversationVirtualizedTurnTargetResolver,
      options?: { readonly signal?: AbortSignal },
    ) => {
      if (options?.signal?.aborted) return Promise.resolve();
      const beat = historyLayoutRows.find((row) => row.layoutKey === turnKey);
      if (beat?.kind === "content" && beat.quietHeartbeat) {
        const group = quietGroups.get(turnKey);
        if (group)
          setExpandedGroups((keys) =>
            keys.has(group.firstKey) ? keys : new Set([...keys, group.firstKey]),
          );
        setExpandedBeats((keys) => (keys.has(turnKey) ? keys : new Set([...keys, turnKey])));
      }
      onHistoryRetentionBoundaryChange?.(null);
      contentAnchorsRef.current = [];
      restoringInitialContentAnchorRef.current = false;
      activePendingTargetRef.current?.complete();
      requestIdRef.current += 1;
      const requestId = requestIdRef.current;
      return new Promise<void>((resolve) => {
        const target: PendingVirtualizedTurnScrollTarget = {
          complete: () => {
            options?.signal?.removeEventListener("abort", abort);
            resolve();
          },
          getTargetElement,
          requestId,
          turnKey,
        };
        const abort = () => {
          if (activePendingTargetRef.current === target) activePendingTargetRef.current = null;
          setPendingScrollTarget((current) => (current === target ? null : current));
          target.complete();
        };
        options?.signal?.addEventListener("abort", abort, { once: true });
        activePendingTargetRef.current = target;
        setScrollMode("programmaticFind");
        setVirtualViewportState(virtualViewportStateRef.current);
        setPendingScrollTarget(target);
      });
    },
    [historyLayoutRows, onHistoryRetentionBoundaryChange, quietGroups, setScrollMode],
  );

  useLayoutEffect(() => {
    const current = virtualViewportStateRef.current;
    emitViewportChange(current.distanceFromBottomPx, current.viewportHeightPx);
  });

  useEffect(
    () => () => onHistoryRetentionBoundaryChange?.(undefined),
    [onHistoryRetentionBoundaryChange],
  );

  useEffect(() => {
    if (!onApiChange) return;
    onApiChange({
      scrollToKey,
      setScrollMode,
      getScrollMode,
    });
    return () => {
      onApiChange(null);
    };
  }, [getScrollMode, onApiChange, scrollToKey, setScrollMode]);

  useLayoutEffect(() => {
    const scrollElement = scrollController.scrollElement;
    if (scrollElement === null) return;
    const getViewportHeightPx = () =>
      scrollElement.clientHeight ||
      virtualViewportStateRef.current.viewportHeightPx ||
      DEFAULT_VIEWPORT_HEIGHT_PX;
    const syncViewportState = (
      distanceFromBottomPx?: number,
      previousDistanceFromBottomPx?: number,
      advanceViewportRevision = false,
    ) => {
      setPixelScale(readPhysicalPixelScale(scrollElement));
      updateViewportState(
        distanceFromBottomPx ?? getLastScrollDistanceFromBottomPx(),
        getViewportHeightPx(),
        previousDistanceFromBottomPx,
        advanceViewportRevision,
      );
    };
    syncViewportState();
    const handleWindowResize = () => syncViewportState();
    window.addEventListener("resize", handleWindowResize);
    const removeScrollListener = addScrollListener((distanceFromBottomPx, nativeMovementPx) => {
      syncViewportState(distanceFromBottomPx);
      if (
        pendingLayoutEffectRef.current !== null ||
        previousLayoutRef.current !== layoutRef.current
      )
        return;
      // Overflow can publish distance before its measured row commits. Only native movement
      // chooses a new reading position; refresh fallback geometry after restoration instead.
      if (nativeMovementPx === 0 && canPreserveContentAnchor() && readContentAnchor()) return;
      captureContentAnchors();
    });
    const removeUserScrollListener = addUserScrollListener(
      (distanceFromBottomPx, previousDistanceFromBottomPx) => {
        restoringInitialContentAnchorRef.current = false;
        captureContentAnchors();
        syncViewportState(distanceFromBottomPx, previousDistanceFromBottomPx, true);
      },
    );
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            syncViewportState(getLastScrollDistanceFromBottomPx(), undefined, true);
            restoreInitialViewport();
          });
    observer?.observe(scrollElement);
    return () => {
      window.removeEventListener("resize", handleWindowResize);
      removeScrollListener();
      removeUserScrollListener();
      observer?.disconnect();
    };
  }, [
    addScrollListener,
    addUserScrollListener,
    captureContentAnchors,
    canPreserveContentAnchor,
    getLastScrollDistanceFromBottomPx,
    scrollController.scrollElement,
    readContentAnchor,
    restoreInitialViewport,
    updateViewportState,
  ]);

  const visibleRange = useMemo((): VisibleTurnRange => {
    if (scrollController.scrollElement === null) {
      return {
        startIndex: Math.max(0, rows.length - COLLAPSED_VISIBLE_TURNS),
        endIndex: rows.length,
      };
    }
    if (!pendingScrollTarget)
      return (
        resolveRetainedContentRange({
          previousTurnKeys: virtualViewportState.turnKeys,
          previousRange: virtualViewportState.renderedRange,
          layout,
        }) ?? virtualViewportState.renderedRange
      );
    return resolveRenderedRangeForPendingScrollTarget({
      currentRange: virtualViewportState.renderedRange,
      layout,
      overscanCount: SCROLL_TARGET_OVERSCAN_TURNS,
      pendingTurnKey: pendingScrollTarget.turnKey,
      viewportHeightPx: virtualViewportState.viewportHeightPx,
    });
  }, [
    layout,
    pendingScrollTarget,
    rows.length,
    scrollController.scrollElement,
    virtualViewportState.renderedRange,
    virtualViewportState.turnKeys,
    virtualViewportState.viewportHeightPx,
  ]);

  // Mounted rows stabilize in layout, before native scroll can observe intermediate geometry.
  // Yield only after a bounded number of passes, rather than deferring every resize a frame.
  // Measure rows first, apply their pending compensation, then reconcile the resulting layout.
  useLayoutEffect(() => {
    const pending = pendingTurnMeasurementsRef.current;
    if (pending.size === 0) {
      measurementPassCountRef.current = 0;
      return;
    }
    if (measurementFrameRef.current !== null) return;
    if (measurementPassCountRef.current >= 8) {
      measurementFrameRef.current = window.requestAnimationFrame((timestamp) => {
        measurementFrameRef.current = null;
        measurementPassCountRef.current = 0;
        setMeasurementFrame(timestamp);
      });
      return;
    }
    measurementPassCountRef.current += 1;
    pendingTurnMeasurementsRef.current = new Map();
    const measurements = new Map<string, TurnMeasurement>();
    for (const [turnKey, measurement] of pending) {
      const { element } = measurement;
      if (turnElementsByKeyRef.current.get(turnKey) !== element) continue;
      const heightPx = readElementBlockSizePx(element);
      if (heightPx > 0) measurements.set(turnKey, { element, heightPx });
    }
    if (measurements.size === 0) return;
    if (!applyTurnMeasurements(measurements, false, "controller")) {
      measurementPassCountRef.current = 0;
      return;
    }
    for (const [turnKey, measurement] of pending)
      if (turnElementsByKeyRef.current.get(turnKey) === measurement.element)
        pendingTurnMeasurementsRef.current.set(turnKey, measurement);
  });

  // Navigation observes the committed measurement and its compensation together.
  useLayoutEffect(() => {
    const pendingEffect = pendingLayoutEffectRef.current;
    if (pendingEffect === null || pendingEffect.turnHeightsByKey !== measuredHeights) return;
    pendingLayoutEffectRef.current = null;
    applyMeasurementEffects(pendingEffect);
  }, [applyMeasurementEffects, measuredHeights]);

  useLayoutEffect(() => {
    if (pendingScrollTarget === null) return;
    const scrollElement = getScrollElement();
    if (scrollElement === null) return;

    const mountedMeasurements = new Map<string, TurnMeasurement>();
    for (const [turnKey, element] of turnElementsByKeyRef.current) {
      const measuredHeightPx = readElementBlockSizePx(element);
      if (measuredHeightPx <= 0) continue;
      const heightPx = normalizeMeasuredHeightPx(measuredHeightPx);
      mountedMeasurements.set(turnKey, {
        element,
        heightPx,
      });
    }
    if (
      applyTurnMeasurements(mountedMeasurements, false) ||
      pendingLayoutEffectRef.current !== null
    ) {
      return;
    }

    const index = layout.turnIndexByKey.get(pendingScrollTarget.turnKey);
    if (index == null) {
      finishPendingScroll(pendingScrollTarget);
      return;
    }

    const turnElement = turnElementsByKeyRef.current.get(pendingScrollTarget.turnKey) ?? null;
    if (
      turnElement === null &&
      (index < visibleRange.startIndex || index >= visibleRange.endIndex)
    ) {
      const current = virtualViewportStateRef.current;
      publishViewportState({
        ...current,
        renderedRange: resolveRenderedRangeForPendingScrollTarget({
          currentRange: current.renderedRange,
          layout,
          overscanCount: SCROLL_TARGET_OVERSCAN_TURNS,
          pendingTurnKey: pendingScrollTarget.turnKey,
          viewportHeightPx: current.viewportHeightPx,
        }),
      });
      return;
    }

    const targetElement = turnElement
      ? (pendingScrollTarget.getTargetElement?.(turnElement) ?? turnElement)
      : null;
    const targetDistanceFromBottomPx =
      turnElement && targetElement
        ? pendingScrollTarget.getTargetElement
          ? (() => {
              const turnRect = turnElement.getBoundingClientRect();
              const targetRect = targetElement.getBoundingClientRect();
              return resolveTargetCenterDistanceFromBottom({
                layout,
                targetHeightPx: targetRect.height,
                targetTopWithinTurnPx: targetRect.top - turnRect.top,
                turnIndex: index,
                viewportHeightPx: scrollElement.clientHeight,
                windowZoom: readCodexWindowZoom(scrollElement),
              });
            })()
          : resolveTurnCenterDistanceFromBottom({
              layout,
              turnIndex: index,
              viewportHeightPx: scrollElement.clientHeight,
            })
        : resolveTurnCenterDistanceFromBottom({
            layout,
            turnIndex: index,
            viewportHeightPx: scrollElement.clientHeight,
          });
    if (targetDistanceFromBottomPx === null) {
      finishPendingScroll(pendingScrollTarget);
      return;
    }

    scrollToDistanceFromBottomPx(targetDistanceFromBottomPx, "instant", "user");
    updateViewportState(targetDistanceFromBottomPx, scrollElement.clientHeight);
    finishPendingScroll(pendingScrollTarget);
  }, [
    applyTurnMeasurements,
    finishPendingScroll,
    getScrollElement,
    layout,
    pendingScrollTarget,
    publishViewportState,
    scrollToDistanceFromBottomPx,
    updateViewportState,
    visibleRange.endIndex,
    visibleRange.startIndex,
  ]);

  // Measure the new Turn before placement. Its ResizeObserver owns subsequent growth,
  // including appends that change the entry list but leave this element mounted.
  useLayoutEffect(() => {
    if (latestTurnSynchronousMeasurementKey == null) return;
    const latestTurnKey = latestNativeTurnKey;
    if (!latestTurnKey) return;
    const latestTurnElement = turnElementsByKeyRef.current.get(latestTurnKey);
    if (!latestTurnElement) return;
    const measuredHeightPx = readElementBlockSizePx(latestTurnElement);
    if (measuredHeightPx <= 0) return;
    const heightPx = normalizeMeasuredHeightPx(measuredHeightPx);
    measurementCallbacksRef.current.applyTurnMeasurements(
      new Map([
        [
          latestTurnKey,
          {
            element: latestTurnElement,
            heightPx,
          },
        ],
      ]),
      false,
    );
  }, [latestNativeTurnKey, latestTurnSynchronousMeasurementKey]);

  // A render-layout change must reconcile the live cache, including imperative row commits.
  /* eslint-disable react/exhaustive-effect-dependencies */
  useLayoutEffect(() => {
    if (pendingLayoutEffectRef.current !== null) return;
    reconcilePendingUserScroll();
    const liveLayout = layoutRef.current;
    const previousLayout = previousLayoutRef.current;
    const unmeasuredLayout = preMeasurementLayoutRef.current ?? liveLayout;
    preMeasurementLayoutRef.current = null;
    previousLayoutRef.current = liveLayout;
    if (previousLayout === unmeasuredLayout) return;

    const current = virtualViewportStateRef.current;
    const anchorRange = resolveRetainedContentRange({
      previousTurnKeys: current.turnKeys,
      previousRange: current.renderedRange,
      layout: liveLayout,
    });
    const publishCurrentLayout = () =>
      publishViewportState(
        resolveVirtualizedTurnViewportState({
          current: anchorRange ? { ...current, renderedRange: anchorRange } : current,
          distanceFromBottomPx: current.distanceFromBottomPx,
          layout: liveLayout,
          viewportHeightPx: current.viewportHeightPx,
        }),
      );

    if (!preserveMeasuredTurnViewport || pendingScrollTarget !== null) {
      publishCurrentLayout();
      return;
    }
    if (
      hasPendingLatestTurnSubmitPlacement() ||
      getPendingRestoreScrollDistanceFromBottomPx() !== null
    ) {
      publishCurrentLayout();
      return;
    }
    if (restoreContentAnchor()) {
      updateViewportState(getScrollDistanceFromBottomPx(), current.viewportHeightPx);
      return;
    }
    // The committed layout already moved the live position; the recorded one predates it.
    const previousDistanceFromBottomPx = getRetainedScrollDistanceFromBottomPx();
    if (
      shouldFollowMeasuredTurnGrowth({
        shouldFollowContentGrowth: shouldFollowContentGrowth(),
        physicalDistanceFromBottomPx: previousDistanceFromBottomPx,
      })
    ) {
      publishCurrentLayout();
      compensateScrollToDistanceFromBottomPx(0);
      return;
    }
    const anchorKey = resolveMeasuredVisibleAnchorKey({
      distanceFromBottomPx: resolveListRootDistanceFromBottomPx({
        contentDistanceFromBottomPx: previousDistanceFromBottomPx,
        listRoot: listRootRef.current,
        scrollElement: getScrollElement(),
      }),
      layout: previousLayout,
      measuredHeightsByKey: measuredHeightsRef.current,
      nextLayout: unmeasuredLayout,
      viewportHeightPx: current.viewportHeightPx,
    });
    if (anchorKey === null) {
      publishCurrentLayout();
      return;
    }
    const preservedDistanceFromBottomPx = resolveAnchorPreservedDistanceFromBottom({
      anchorKey,
      distanceFromBottomPx: previousDistanceFromBottomPx,
      previousLayout,
      nextLayout: unmeasuredLayout,
    });
    // Rows added before the anchor keep its bottom distance but still move it down.
    if (
      preservedDistanceFromBottomPx === null ||
      (preservedDistanceFromBottomPx === previousDistanceFromBottomPx &&
        previousLayout.totalHeightPx === unmeasuredLayout.totalHeightPx)
    ) {
      publishCurrentLayout();
      return;
    }
    updateViewportState(preservedDistanceFromBottomPx, current.viewportHeightPx);
    compensateScrollToDistanceFromBottomPx(
      getUnroundedScrollDistanceFromBottomPx(previousDistanceFromBottomPx) +
        preservedDistanceFromBottomPx -
        previousDistanceFromBottomPx,
    );
  }, [
    compensateScrollToDistanceFromBottomPx,
    getRetainedScrollDistanceFromBottomPx,
    getScrollElement,
    getPendingRestoreScrollDistanceFromBottomPx,
    getUnroundedScrollDistanceFromBottomPx,
    hasPendingLatestTurnSubmitPlacement,
    layout,
    pendingScrollTarget,
    preserveMeasuredTurnViewport,
    publishViewportState,
    reconcilePendingUserScroll,
    restoreContentAnchor,
    getScrollDistanceFromBottomPx,
    shouldFollowContentGrowth,
    updateViewportState,
  ]);

  /* eslint-enable react/exhaustive-effect-dependencies */

  useLayoutEffect(() => {
    if (pendingLayoutEffectRef.current !== null) return;
    if (onSubmitPlacementLayout()) {
      contentAnchorsRef.current = [];
      restoringInitialContentAnchorRef.current = false;
      captureContentAnchors();
      return;
    }
    if (pendingTurnMeasurementsRef.current.size > 0) return;
    if (!restoreContentAnchor()) captureContentAnchors();
  });

  useLayoutEffect(() => {
    if (!onVisibleContentReady || visibleContentReadyRef.current || listRoot === null) return;
    if (entries.length > 0 && turnElementsByKeyRef.current.size === 0) return;
    return scheduleAfterPaint(
      () => {
        visibleContentReadyRef.current = true;
        restoreInitialViewport();
        onVisibleContentReady();
      },
      { requireVisibleAtPaint: true },
    );
  });

  useLayoutEffect(
    () => () => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      if (measurementFrameRef.current !== null) {
        window.cancelAnimationFrame(measurementFrameRef.current);
      }
      activePendingTargetRef.current?.complete();
      activePendingTargetRef.current = null;
      const scrollElement = getScrollElement() ?? lastScrollElementRef.current;
      lastScrollElementRef.current = null;
      const state = buildVirtualizedTurnListRestoreState({
        measuredHeightsByKey: measuredHeightsRef.current,
        renderedRange: virtualViewportStateRef.current.renderedRange,
        turnKeys: layoutRef.current.turnKeys,
      });
      if (!state) {
        onRestoreStateChangeRef.current?.(null);
        return;
      }
      const anchorRow = rowsRef.current.find(
        (row) => row.layoutKey === state.renderedWindow.anchorKey,
      );
      const realtimeSegmentIds =
        anchorRow?.kind === "content" &&
        isCodexRealtimeTimelineEntry(anchorRow.entry) &&
        anchorRow.entry.itemType === "transcriptSegment"
          ? anchorRow.entry.segmentIds
          : undefined;
      const residentItemIds = new Set(
        rowsRef.current.flatMap((row) =>
          row.kind === "content" &&
          isCodexRealtimeTimelineEntry(row.entry) &&
          row.entry.itemType === "transcriptSegment"
            ? row.entry.segmentIds
            : [],
        ),
      );
      const realtimeAnchor =
        scrollElement &&
        readRealtimeTranscriptViewportAnchor({
          rows: turnElementsByKeyRef.current.values(),
          scrollElement,
          residentItemIds,
          windowZoom: readCodexWindowZoom(scrollElement),
        });
      onRestoreStateChangeRef.current?.({
        ...state,
        renderedWindow: {
          ...state.renderedWindow,
          ...(realtimeSegmentIds ? { realtimeSegmentIds } : {}),
        },
        ...(realtimeAnchor ? { realtimeAnchor } : {}),
      });
    },
    [getScrollElement],
  );

  const renderedIndices = new Set(retainedTurnIndices);
  for (
    let index = Math.max(0, visibleRange.startIndex);
    index < Math.min(rows.length, visibleRange.endIndex);
    index++
  )
    renderedIndices.add(index);
  const visibleRows = [...renderedIndices]
    .sort((left, right) => left - right)
    .map((index) => rows[index]!);
  const topSpacerHeightPx = layout.topOffsetsPx[visibleRange.startIndex] ?? 0;
  const shownHistoryItemKeys = new Set<string>();

  return (
    <div
      ref={setListRoot}
      className={cn("relative shrink-0", className)}
      style={{ height: `${layout.totalHeightPx}px` }}
    >
      <div
        className="flex flex-col"
        style={{
          gap: `${Math.round(TURN_GAP_PX * pixelScale) / pixelScale}px`,
          marginTop: `${topSpacerHeightPx}px`,
        }}
      >
        {visibleRows.map((row) => {
          if (row.kind === "gap") {
            return (
              <LocalConversationHistoryGap
                key={row.layoutKey}
                row={row.row}
                state={historyGapState}
                onRetry={retryHistoryBoundary}
              />
            );
          }
          const entry = row.entry;
          const rowIndex = layout.turnIndexByKey.get(row.layoutKey)!;
          const isLatestTurn = entry.turnKey === latestNativeTurnKey;
          const itemRefs = entry.turnId === null ? undefined : historyItemRefs?.[entry.turnId];
          const historyItemRef = [itemRefs?.older, itemRefs?.newer].find(
            (ref) =>
              ref &&
              !shownHistoryItemKeys.has(codexConversationHistoryTurnItemsRefKey(ref)) &&
              (historyItemState.failed.has(codexConversationHistoryTurnItemsRefKey(ref)) ||
                historyItemState.loading.has(codexConversationHistoryTurnItemsRefKey(ref))),
          );
          if (historyItemRef)
            shownHistoryItemKeys.add(codexConversationHistoryTurnItemsRefKey(historyItemRef));
          return (
            <MeasuredTurn
              key={turnRenderKeys.get(turnRenderIdentity(entry.turnKey))}
              measuredHeightPx={
                measuredHeights[row.layoutKey] === undefined
                  ? undefined
                  : layout.heightsPx[layout.turnIndexByKey.get(row.layoutKey)!]
              }
              constrainedHeightPx={
                row.layoutKey !== rows.at(-1)?.layoutKey &&
                pendingScrollTarget?.turnKey !== row.layoutKey &&
                measuredHeights[row.layoutKey] === undefined
                  ? layout.heightsPx[layout.turnIndexByKey.get(row.layoutKey)!]
                  : undefined
              }
              retainedTopPx={
                rowIndex < visibleRange.startIndex || rowIndex >= visibleRange.endIndex
                  ? layout.topOffsetsPx[rowIndex]
                  : undefined
              }
              entry={entry}
              quietHeartbeat={row.quietHeartbeat}
              quietGroup={row.quietGroup}
              quietNested={row.quietNested}
              heartbeatExpanded={expandedBeats.has(row.layoutKey)}
              groupExpanded={expandedGroups.has(row.layoutKey)}
              onToggleHeartbeat={toggleBeat}
              onToggleHeartbeatGroup={toggleGroup}
              conversationId={conversationId}
              childMemberships={childMemberships}
              parentModel={parentModel}
              backgroundAgentRows={backgroundAgentRows}
              threadCwd={threadCwd}
              projectWorkspacePath={projectWorkspacePath}
              projectlessOutputDirectory={projectlessOutputDirectory}
              initialCollapsedOverride={
                initialCollapsedAgentBodyByTurnSearchKey?.[entry.turnSearchKey]
              }
              canEditTurnUserPrefix={entry.turnId !== null && editableTurnIds.has(entry.turnId)}
              {...(entry.turnId !== null && userTurnEditRefusals?.[entry.turnId]
                ? { userTurnEditRefusal: userTurnEditRefusals[entry.turnId] }
                : {})}
              canForkTurn={
                canForkFromTurn &&
                !isCodexRealtimeTimelineEntry(entry) &&
                readTimelineEntryStatus(entry) !== "inProgress"
              }
              onEditUserTurn={onEditUserTurn}
              onForkTurnMessage={onForkTurnMessage}
              onOpenTurnDiffReview={onOpenTurnDiffReview}
              onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
              onOpenSideChat={onOpenSideChat}
              onOpenThread={onOpenThread}
              onOpenSubagentsPanel={onOpenSubagentsPanel}
              onOpenSummaryAutomation={onOpenSummaryAutomation}
              onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
              onOpenPlanInSidePanel={onOpenPlanInSidePanel}
              onClosePlanSidePanel={onClosePlanSidePanel}
              planSidePanelState={planSidePanelState}
              turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
              isLatestTurn={isLatestTurn}
              latestTurnFollowContentRef={observeLatestTurnFollowContent}
              observeTurnElement={observeTurnElement}
              onContentCommitted={handleTurnContentCommitted}
              historyItemRef={historyItemRef ?? undefined}
              historyItemLoading={
                historyItemRef
                  ? historyItemState.loading.has(
                      codexConversationHistoryTurnItemsRefKey(historyItemRef),
                    )
                  : false
              }
              retryHistoryItems={retryHistoryItems}
            />
          );
        })}
      </div>
    </div>
  );
}

function createHistoryRequestScope(conversationId: string, source: object | undefined) {
  return {
    conversationId,
    source,
    items: createLocalConversationHistoryRequestGate(),
    gaps: createLocalConversationHistoryGapRequestCoordinator(),
  };
}

export function LocalConversationVirtualizedTurnList({
  submitPlacementEnabled = true,
  entries,
  retainedTurnKeys = NO_RETAINED_TURN_KEYS,
  historyRows,
  historyRequestSource,
  initialScrollOffset = null,
  initialLatestTurnRestoreState = null,
  onLatestTurnRestoreStateChange,
  onLoadHistoryBoundary,
  historyTurnItemsRefs,
  onLoadHistoryTurnItems,
  scrollElement: _scrollElement,
  ...coreProps
}: LocalConversationVirtualizedTurnListProps) {
  const [submitRevealTurnKey, setSubmitRevealTurnKey] = useState<string | null>(null);
  const editingTurnIds = useLocalConversationEditingTurnIds(coreProps.conversationId);
  const latestTurnEntry = useMemo(() => readLatestCodexTimelineTurnEntry(entries), [entries]);
  const latest = useCodexTranscriptLatestTurnMetadata(latestTurnEntry);
  const latestTurnKey = latestTurnEntry?.turnKey ?? null;
  // Work that goes on says above the composer where it stands, however far away it scrolled.
  const workingTurnKey = latest?.mayGoOn ? latestTurnKey : null;
  const interactiveTurnKeys = useMemo(() => {
    const outsideTurnKeys = [submitRevealTurnKey, workingTurnKey].filter((key) => key !== null);
    if (editingTurnIds.length === 0 && outsideTurnKeys.length === 0) return retainedTurnKeys;
    const editingIds = new Set(editingTurnIds);
    return [
      ...retainedTurnKeys,
      ...outsideTurnKeys,
      ...entries.flatMap((entry) => {
        if (entry.turnId === null || !editingIds.has(entry.turnId)) return [];
        if (isCodexTimelineTurnEntry(entry))
          return entry.hasUserMessage && entry.timelineUserActions ? [entry.turnKey] : [];
        return isCodexRealtimeTimelineEntry(entry) ? [] : [entry.turnKey];
      }),
    ];
  }, [editingTurnIds, entries, retainedTurnKeys, submitRevealTurnKey, workingTurnKey]);
  const baseScrollController = useLocalConversationThreadScrollController();
  const {
    setFooterResizeViewportPreserveDisabled,
    scrollToDistanceFromBottomPx,
    scrollToBottom,
    registerLatestTurnScrollActions,
    addUserScrollListener,
    holdViewport,
    shouldFollowContentGrowth,
    getScrollMode,
    getScrollElement,
    getScrollDistanceFromBottomPx,
    compensateScrollToDistanceFromBottomPx,
    getUnroundedScrollDistanceFromBottomPx,
    getLastScrollDistanceFromBottomPx,
    getPendingLatestTurnSubmitPlacement,
    consumePendingLatestTurnSubmitPlacement,
  } = baseScrollController;
  const [historyRequests, setHistoryRequests] = useState(() =>
    createHistoryRequestScope(coreProps.conversationId, historyRequestSource),
  );
  if (
    historyRequests.conversationId !== coreProps.conversationId ||
    historyRequests.source !== historyRequestSource
  )
    setHistoryRequests(createHistoryRequestScope(coreProps.conversationId, historyRequestSource));
  const { items: turnItemRequestGate, gaps: historyGapRequestCoordinator } = historyRequests;
  const historyItemState = useSyncExternalStore(
    turnItemRequestGate.subscribe,
    turnItemRequestGate.readState,
  );
  const retryHistoryItems = useCallback(
    (ref: CodexConversationHistoryTurnItemsRef) => {
      if (!onLoadHistoryTurnItems) return;
      const current = historyTurnItemsRefs?.[ref.turnId]?.[ref.edge];
      if (
        !current ||
        codexConversationHistoryTurnItemsRefKey(current) !==
          codexConversationHistoryTurnItemsRefKey(ref)
      )
        return;
      turnItemRequestGate.retry(codexConversationHistoryTurnItemsRefKey(current), () =>
        onLoadHistoryTurnItems(current),
      );
    },
    [historyTurnItemsRefs, onLoadHistoryTurnItems, turnItemRequestGate],
  );
  useLayoutEffect(() => {
    turnItemRequestGate.retain(
      new Set(
        Object.values(historyTurnItemsRefs ?? {}).flatMap((refs) =>
          [refs.older, refs.newer].flatMap((ref) =>
            ref ? [codexConversationHistoryTurnItemsRefKey(ref)] : [],
          ),
        ),
      ),
    );
  }, [historyTurnItemsRefs, turnItemRequestGate]);
  useLayoutEffect(() => {
    return () => turnItemRequestGate.retain(new Set());
  }, [turnItemRequestGate]);
  const nativeTurnKeys = useMemo(
    () =>
      new Set(
        entries.flatMap((entry) => (isCodexNativeTimelineTurnEntry(entry) ? [entry.turnKey] : [])),
      ),
    [entries],
  );
  // Read by the placement effect before this commit's values replace them.
  const committedTurnKeysRef = useRef<ReadonlySet<string>>(nativeTurnKeys);
  const committedLatestTurnKeyRef = useRef(latestTurnKey);
  const steeringItemId = latest?.latestSteeringItemId ?? null;
  const steeringKey = latest?.latestSteeringUserMessageKey ?? null;
  const steeringRow = useMemo(
    () =>
      steeringItemId === null
        ? undefined
        : entries.findLast(
            (entry) =>
              entry.turnId === latestTurnEntry?.turnId &&
              isCodexTimelineTurnEntry(entry) &&
              entry.timelineSlice.itemIds.includes(steeringItemId),
          ),
    [entries, latestTurnEntry?.turnId, steeringItemId],
  );
  const placementTurnKey = steeringRow?.turnKey ?? latestTurnKey;
  const placementKey =
    steeringKey === null ? latestTurnKey : (placementTurnKey ?? "") + ":" + steeringKey;
  const turnClientId = latest?.clientUserMessageId ?? null;
  const pendingClientId = latestTurnEntry?.turnId === null ? turnClientId : null;
  // A launch can mount a fresh viewport after leaving the home composer.
  const isOpeningSubmission =
    pendingClientId !== null && entries.length === 1 && (initialScrollOffset ?? 0) === 0;
  const steeringMessageAnchorKey =
    !steeringRow && steeringItemId !== null
      ? JSON.stringify([
          coreProps.conversationId,
          latestTurnEntry?.turnId,
          "native",
          steeringItemId,
        ])
      : null;
  const latestTurnPhase = latest?.phase ?? "idle";
  const isLatestTurnInProgress = latest?.isInProgress ?? false;
  const initialRestore =
    initialLatestTurnRestoreState?.turnKey === latestTurnKey ? initialLatestTurnRestoreState : null;
  const initialFollowMode =
    !submitPlacementEnabled || isOpeningSubmission
      ? "static"
      : isLatestTurnInProgress && (initialScrollOffset ?? 0) <= THREAD_NEAR_BOTTOM_THRESHOLD_PX
        ? latestTurnPhase === "prework"
          ? "prework_follow"
          : "user_follow"
        : (initialRestore?.followMode ?? "static");
  const latestTurnFollowStateRef = useRef<ThreadLatestTurnFollowState>({
    followMode: initialFollowMode,
  });
  const latestTurnFollowContentHeightPxRef = useRef(
    initialRestore?.latestTurnFollowContentHeightPx ?? null,
  );
  const latestTurnHeightPxRef = useRef(initialRestore?.latestTurnHeightPx ?? null);
  const pendingExpectedLatestTurnHeightPxRef = useRef(
    initialRestore && shouldPreserveLatestTurnHeight(initialRestore.followMode)
      ? initialRestore.latestTurnHeightPx
      : null,
  );
  const initialScrollOffsetRef = useRef(initialScrollOffset);
  const hasRestoredInitialScrollRef = useRef(false);
  const initialActiveTurn =
    submitPlacementEnabled && isLatestTurnInProgress && initialRestore === null;
  const openingPlacementRef = useRef(
    initialActiveTurn && isOpeningSubmission
      ? buildPendingLatestTurnSubmitPlacement({
          distanceFromBottomPx: 0,
          shouldFollowContentGrowth: false,
          scrollHeightPx: null,
        })
      : null,
  );
  const hasPendingLatestTurnSubmitPlacement = useCallback(
    () => openingPlacementRef.current !== null || getPendingLatestTurnSubmitPlacement() !== null,
    [getPendingLatestTurnSubmitPlacement],
  );
  const needsInitialActivePlacementRef = useRef(initialActiveTurn);
  const placementKeyRef = useRef(initialActiveTurn ? null : placementKey);
  const pendingClientIdRef = useRef<string | null>(null);
  const latestTurnKeyRef = useRef(latestTurnKey);
  const latestTurnPhaseRef = useRef(initialRestore?.latestTurnPhase ?? latestTurnPhase);
  const isLatestTurnInProgressRef = useRef(isLatestTurnInProgress);
  useInsertionEffect(() => {
    latestTurnKeyRef.current = latestTurnKey;
    isLatestTurnInProgressRef.current = isLatestTurnInProgress;
  }, [isLatestTurnInProgress, latestTurnKey]);
  const historyGapState = useSyncExternalStore(
    historyGapRequestCoordinator.subscribe,
    historyGapRequestCoordinator.readState,
  );
  const retryHistoryBoundary = useCallback(
    (boundary: CodexHistoryBoundaryRef) => {
      void historyGapRequestCoordinator.retryBoundary(boundary);
    },
    [historyGapRequestCoordinator],
  );
  useEffect(() => {
    return () => {
      void historyGapRequestCoordinator.observeViewport(null);
    };
  }, [historyGapRequestCoordinator]);

  const updateFollowState = useCallback(
    (event: Parameters<typeof resolveThreadLatestTurnFollowState>[1], force = false) => {
      const previous = latestTurnFollowStateRef.current;
      const next = resolveThreadLatestTurnFollowState(previous, event);
      latestTurnFollowStateRef.current = next;
      if (force || next.followMode !== previous.followMode) {
        setFooterResizeViewportPreserveDisabled(
          submitPlacementEnabled &&
            isLatestTurnInProgressRef.current &&
            shouldPreserveLatestTurnHeight(next.followMode),
        );
      }
      return next;
    },
    [submitPlacementEnabled, setFooterResizeViewportPreserveDisabled],
  );
  const resumeLatestTurnFollowing = useCallback(() => {
    hasRestoredInitialScrollRef.current = true;
    updateFollowState({ type: "scroll_to_bottom" }, true);
  }, [updateFollowState]);
  const catchUp = useCallback(() => {
    resumeLatestTurnFollowing();
    if (isLatestTurnInProgressRef.current) scrollToDistanceFromBottomPx(0, "instant");
    else scrollToBottom();
  }, [resumeLatestTurnFollowing, scrollToBottom, scrollToDistanceFromBottomPx]);
  useLayoutEffect(() => {
    if (!submitPlacementEnabled) return;
    return registerLatestTurnScrollActions({
      holdViewport: () => {
        hasRestoredInitialScrollRef.current = true;
        updateFollowState({ type: "hold_viewport" }, true);
      },
      resumeFollowing: resumeLatestTurnFollowing,
      catchUp,
    });
  }, [
    catchUp,
    registerLatestTurnScrollActions,
    resumeLatestTurnFollowing,
    submitPlacementEnabled,
    updateFollowState,
  ]);
  useLayoutEffect(() => {
    if (!submitPlacementEnabled) return;
    return addUserScrollListener((distance) => {
      hasRestoredInitialScrollRef.current = true;
      if (shouldFollowContentGrowth()) {
        resumeLatestTurnFollowing();
        return;
      }
      updateFollowState({
        type: "scroll_distance_changed",
        distanceFromBottomPx: distance,
        latestTurnPhase: latestTurnPhaseRef.current,
      });
    });
  }, [
    addUserScrollListener,
    resumeLatestTurnFollowing,
    shouldFollowContentGrowth,
    submitPlacementEnabled,
    updateFollowState,
  ]);

  const getPendingRestoreScrollDistanceFromBottomPx = useCallback(() => {
    const distance = initialScrollOffsetRef.current;
    if (
      hasRestoredInitialScrollRef.current ||
      distance === null ||
      latestTurnFollowStateRef.current.followMode === "prework_follow"
    )
      return null;
    return distance;
  }, []);
  const restoreScrollDistanceFromBottomPx = useCallback(() => {
    if (hasRestoredInitialScrollRef.current) return;
    const distance = initialScrollOffsetRef.current;
    if (distance === null || latestTurnFollowStateRef.current.followMode === "prework_follow") {
      hasRestoredInitialScrollRef.current = true;
      return;
    }
    if (!getScrollElement()) return;
    const tolerancePx = THREAD_NEAR_BOTTOM_THRESHOLD_PX;
    if (Math.abs(getScrollDistanceFromBottomPx() - distance) <= tolerancePx) {
      hasRestoredInitialScrollRef.current = true;
      return;
    }
    scrollToDistanceFromBottomPx(distance, "instant");
    if (Math.abs(getScrollDistanceFromBottomPx() - distance) <= tolerancePx)
      hasRestoredInitialScrollRef.current = true;
  }, [getScrollElement, getScrollDistanceFromBottomPx, scrollToDistanceFromBottomPx]);
  const applyLatestTurnPhaseChange = useCallback(
    (previousPhase: typeof latestTurnPhase) => {
      if (previousPhase === latestTurnPhase) return;
      const previous = latestTurnFollowStateRef.current;
      updateFollowState({
        type: "latest_turn_phase_changed",
        latestTurnPhase,
        previousLatestTurnPhase: previousPhase,
      });
      if (
        previousPhase === "prework" &&
        latestTurnPhase === "final_answer" &&
        previous.followMode === "prework_follow" &&
        shouldFollowContentGrowth()
      )
        scrollToDistanceFromBottomPx(0, "instant");
    },
    [latestTurnPhase, scrollToDistanceFromBottomPx, shouldFollowContentGrowth, updateFollowState],
  );

  const handleLatestTurnHeightChange = useCallback(
    ({
      heightDeltaPx,
      heightPx,
      turnElement,
      followContentHeightPx,
    }: LatestTurnHeightChange): ReturnType<LatestTurnHeightChangeHandler> => {
      if (!submitPlacementEnabled) return false;
      const expected = pendingExpectedLatestTurnHeightPxRef.current;
      if (heightPx !== null) {
        latestTurnHeightPxRef.current = heightPx;
        pendingExpectedLatestTurnHeightPxRef.current = null;
      }
      if (followContentHeightPx !== null)
        latestTurnFollowContentHeightPxRef.current = followContentHeightPx;
      if (hasPendingLatestTurnSubmitPlacement()) return false;
      // A same-row phase change and its first growth can arrive in the same layout pass.
      if (placementKeyRef.current === placementKey) {
        const previousPhase = latestTurnPhaseRef.current;
        latestTurnPhaseRef.current = latestTurnPhase;
        applyLatestTurnPhaseChange(previousPhase);
      }
      if (
        expected !== null &&
        heightPx !== null &&
        Math.abs(heightPx - expected) > THREAD_NEAR_BOTTOM_THRESHOLD_PX &&
        getScrollElement()
      ) {
        const delta = heightPx - expected;
        if (initialScrollOffsetRef.current !== null) {
          hasRestoredInitialScrollRef.current = false;
          initialScrollOffsetRef.current = Math.max(0, initialScrollOffsetRef.current + delta);
        }
        compensateScrollToDistanceFromBottomPx(
          Math.max(
            0,
            getUnroundedScrollDistanceFromBottomPx(getLastScrollDistanceFromBottomPx()) + delta,
          ),
        );
      }
      const followMode = latestTurnFollowStateRef.current.followMode;
      if (
        shouldFollowContentGrowth() &&
        (followMode === "user_follow" ||
          (followMode === "prework_follow" && latestTurnPhaseRef.current === "prework"))
      ) {
        scrollToDistanceFromBottomPx(0, "instant");
        return true;
      }
      const element = getScrollElement();
      if (followMode !== "prework_watch" || !element || !turnElement || !heightDeltaPx)
        return false;
      const state = updateFollowState({
        type: "latest_turn_follow_content_changed",
        followContentOverflowPx: readVisibleBottomOverflowPx(
          element,
          turnElement.getBoundingClientRect().bottom,
        ),
        heightDeltaPx,
        latestTurnPhase: latestTurnPhaseRef.current,
      });
      if (state.followMode !== "prework_follow") return false;
      scrollToDistanceFromBottomPx(0, "instant");
      return true;
    },
    [
      applyLatestTurnPhaseChange,
      getScrollElement,
      compensateScrollToDistanceFromBottomPx,
      getUnroundedScrollDistanceFromBottomPx,
      getLastScrollDistanceFromBottomPx,
      hasPendingLatestTurnSubmitPlacement,
      latestTurnPhase,
      placementKey,
      scrollToDistanceFromBottomPx,
      shouldFollowContentGrowth,
      submitPlacementEnabled,
      updateFollowState,
    ],
  );
  const handleSubmitPlacementLayout = useCallback(() => {
    if (!submitPlacementEnabled) return false;
    const element = getScrollElement();
    if (!element) return false;
    const previousKey = placementKeyRef.current;
    const previousPhase = latestTurnPhaseRef.current;
    const previousPendingClientId = pendingClientIdRef.current;
    const acknowledgedOpening =
      pendingClientId === null && turnClientId !== null && previousPendingClientId === turnClientId;
    const changed = previousKey !== placementKey && !acknowledgedOpening;
    const survivedRewind = isRewindSurvivorLatestTurn({
      latestTurnKey,
      previousLatestTurnKey: committedLatestTurnKeyRef.current,
      previousTurnKeys: committedTurnKeysRef.current,
    });
    const placement =
      changed && !survivedRewind
        ? (getPendingLatestTurnSubmitPlacement() ?? openingPlacementRef.current)
        : null;
    let target: HTMLElement | null = null;
    if (
      placement &&
      placement.shouldPlaceLatestTurn &&
      !placement.followFromBottom &&
      placementTurnKey
    ) {
      const row = element.querySelector<HTMLElement>(
        `[data-turn-key="${CSS.escape(placementTurnKey)}"]`,
      );
      if (!row && submitRevealTurnKey !== placementTurnKey) {
        setSubmitRevealTurnKey(placementTurnKey);
        return false;
      }
      target =
        steeringMessageAnchorKey === null
          ? row
          : (row?.querySelector<HTMLElement>(
              `[data-conversation-item-key="${CSS.escape(steeringMessageAnchorKey)}"]`,
            ) ?? null);
    }
    if (submitRevealTurnKey !== null) setSubmitRevealTurnKey(null);

    placementKeyRef.current = placementKey;
    latestTurnPhaseRef.current = latestTurnPhase;
    pendingClientIdRef.current = pendingClientId;
    committedTurnKeysRef.current = nativeTurnKeys;
    committedLatestTurnKeyRef.current = latestTurnKey;
    if (placementKey === null) {
      if (previousKey !== null) updateFollowState({ type: "latest_turn_removed" }, true);
      return false;
    }
    if (changed) {
      const initialPlacement = needsInitialActivePlacementRef.current;
      needsInitialActivePlacementRef.current = false;
      if (survivedRewind) return false;
      if (placement === null) {
        if (
          initialPlacement &&
          shouldFollowContentGrowth() &&
          (initialScrollOffsetRef.current ?? getLastScrollDistanceFromBottomPx()) <=
            THREAD_NEAR_BOTTOM_THRESHOLD_PX
        ) {
          catchUp();
          return true;
        }
        return false;
      }
      consumePendingLatestTurnSubmitPlacement();
      openingPlacementRef.current = null;
      if (placement.followFromBottom) {
        if (getScrollMode() === "programmaticFind") return false;
        resumeLatestTurnFollowing();
        scrollToDistanceFromBottomPx(0, "instant");
        return true;
      }
      holdViewport();
      updateFollowState({ type: "latest_turn_placed" }, true);
      if (!placement.shouldPlaceLatestTurn) {
        const delta =
          placement.scrollHeightPx === null ? 0 : element.scrollHeight - placement.scrollHeightPx;
        compensateScrollToDistanceFromBottomPx(placement.distanceFromBottomPx + delta);
        return true;
      }
      if (target)
        revealSubmittedTurn(element, target, {
          getScrollDistanceFromBottomPx,
          compensateScrollToDistanceFromBottomPx,
        });
    }
    applyLatestTurnPhaseChange(previousPhase);
    return placement !== null;
  }, [
    applyLatestTurnPhaseChange,
    catchUp,
    compensateScrollToDistanceFromBottomPx,
    consumePendingLatestTurnSubmitPlacement,
    getLastScrollDistanceFromBottomPx,
    getPendingLatestTurnSubmitPlacement,
    getScrollDistanceFromBottomPx,
    getScrollElement,
    getScrollMode,
    holdViewport,
    latestTurnKey,
    latestTurnPhase,
    nativeTurnKeys,
    pendingClientId,
    placementKey,
    placementTurnKey,
    resumeLatestTurnFollowing,
    scrollToDistanceFromBottomPx,
    shouldFollowContentGrowth,
    steeringMessageAnchorKey,
    submitPlacementEnabled,
    submitRevealTurnKey,
    turnClientId,
    updateFollowState,
  ]);
  const handleViewportChange = useCallback(
    (change: VirtualizedTurnViewportChange) => {
      const readsAhead = change.distanceFromBottomPx > CODEX_HISTORY_VIEWPORT_FOLLOW_PX;
      if (onLoadHistoryBoundary) {
        const viewport = {
          viewportStartPx: change.viewportStartPx,
          viewportEndPx: change.viewportEndPx,
          gaps: change.gaps,
          readsAhead,
        };
        void historyGapRequestCoordinator.observeViewport(viewport, onLoadHistoryBoundary);
        if (change.gaps.some((gap) => isLocalConversationHistoryGapDemanded(gap, viewport))) return;
      }
      turnItemRequestGate.retain(
        new Set(
          Object.values(historyTurnItemsRefs ?? {}).flatMap((refs) =>
            [refs.older, refs.newer].flatMap((ref) =>
              ref ? [codexConversationHistoryTurnItemsRefKey(ref)] : [],
            ),
          ),
        ),
      );
      const isMovingTowardNewer =
        change.target !== null && change.target.targetPx > change.target.originPx;
      const unavailableItemKeys = turnItemRequestGate.unavailableKeys();
      const partial = change.turns
        .flatMap((turn) => {
          const refs = historyTurnItemsRefs?.[turn.turnId];
          const ref = isMovingTowardNewer
            ? (refs?.newer ?? refs?.older)
            : (refs?.older ?? refs?.newer);
          if (!ref) return [];
          // At the live tail a partial Turn waits for its reader; only an empty one has to load.
          if (!readsAhead && turn.hasResidentItems) return [];
          if (unavailableItemKeys.has(codexConversationHistoryTurnItemsRefKey(ref))) return [];
          const edgePx = ref.edge === "older" ? turn.startPx : turn.endPx;
          const reachPx = historyLoadReachPx(readsAhead);
          if (edgePx < change.viewportStartPx - reachPx || edgePx > change.viewportEndPx + reachPx)
            return [];
          const viewportEdgePx =
            ref.edge === "older" ? change.viewportStartPx : change.viewportEndPx;
          return [{ ref, distance: Math.abs(edgePx - viewportEdgePx) }];
        })
        .toSorted((left, right) => left.distance - right.distance)[0];
      if (partial) {
        const progressKey = codexConversationHistoryTurnItemsRefKey(partial.ref);
        if (!onLoadHistoryTurnItems) return;
        turnItemRequestGate.request(
          progressKey,
          () => onLoadHistoryTurnItems(partial.ref),
          change.viewportRevision,
        );
        return;
      }
    },
    [
      historyGapRequestCoordinator,
      historyTurnItemsRefs,
      onLoadHistoryBoundary,
      onLoadHistoryTurnItems,
      turnItemRequestGate,
    ],
  );

  const restoreOwnerRef = useRef({ baseScrollController, onLatestTurnRestoreStateChange });
  useInsertionEffect(() => {
    restoreOwnerRef.current = { baseScrollController, onLatestTurnRestoreStateChange };
  }, [baseScrollController, onLatestTurnRestoreStateChange]);
  useLayoutEffect(() => {
    setFooterResizeViewportPreserveDisabled(
      submitPlacementEnabled &&
        isLatestTurnInProgress &&
        shouldPreserveLatestTurnHeight(latestTurnFollowStateRef.current.followMode),
    );
  }, [submitPlacementEnabled, isLatestTurnInProgress, setFooterResizeViewportPreserveDisabled]);

  // Save only when this mounted list retires, not when its viewport presentation changes.
  useLayoutEffect(() => {
    return () => {
      const { baseScrollController, onLatestTurnRestoreStateChange } = restoreOwnerRef.current;
      const element = baseScrollController.getScrollElement();
      const distance =
        element === null
          ? baseScrollController.getLastScrollDistanceFromBottomPx()
          : baseScrollController.getScrollDistanceFromBottomPx();
      onLatestTurnRestoreStateChange?.(
        latestTurnKeyRef.current === null
          ? null
          : {
              followMode: latestTurnFollowStateRef.current.followMode,
              isLatestTurnInProgress: isLatestTurnInProgressRef.current,
              latestTurnFollowContentHeightPx: latestTurnFollowContentHeightPxRef.current,
              latestTurnHeightPx: shouldPreserveLatestTurnHeight(
                latestTurnFollowStateRef.current.followMode,
              )
                ? latestTurnHeightPxRef.current
                : null,
              latestTurnPhase: latestTurnPhaseRef.current,
              turnKey: latestTurnKeyRef.current,
            },
        distance,
      );
      baseScrollController.setFooterResizeViewportPreserveDisabled(false);
    };
  }, []);
  return (
    <LocalConversationVirtualizedTurnListCore
      {...coreProps}
      entries={entries}
      retainedTurnKeys={interactiveTurnKeys}
      historyRows={historyRows}
      initialScrollOffset={Math.max(0, initialScrollOffset ?? 0)}
      onLatestTurnHeightChange={handleLatestTurnHeightChange}
      onViewportChange={handleViewportChange}
      historyGapState={historyGapState}
      historyItemState={historyItemState}
      historyItemRefs={historyTurnItemsRefs}
      retryHistoryItems={retryHistoryItems}
      retryHistoryBoundary={retryHistoryBoundary}
      preserveMeasuredTurnViewport
      scrollController={baseScrollController}
      getPendingRestoreScrollDistanceFromBottomPx={getPendingRestoreScrollDistanceFromBottomPx}
      hasPendingLatestTurnSubmitPlacement={hasPendingLatestTurnSubmitPlacement}
      onSubmitPlacementLayout={handleSubmitPlacementLayout}
      restoreScrollDistanceFromBottomPx={restoreScrollDistanceFromBottomPx}
    />
  );
}
