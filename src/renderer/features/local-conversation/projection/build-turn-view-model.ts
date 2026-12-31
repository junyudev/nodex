import { readItemClientId } from "../../conversation-launch/outgoing-message-owner";
import { normalizeMessageCopyText } from "../message-copy-text";
import { projectCodexMarkdownToPlainText } from "../../../../shared/codex-markdown-text";
import { buildTurnFooterMetadata, type TurnFooterMetadata } from "./turn-footer-metadata";
import { buildHookStats, type HookStats } from "./hook-stats";
import type {
  CodexConversationTurn,
  ProtocolAppInfo,
  ProtocolListMcpServerStatusResponse,
} from "../../../lib/types";
import { materializeAgentRenderUnits } from "./agent-activity-group";
import { resolveGeneratedImageOutputState } from "./generated-image-output";
import { collectHookFeedbackSources } from "./hook-feedback-settings";
import type {
  ThreadAssistantActionsBlockModel,
  ThreadAssistantMessageActionsModel,
  ThreadAgentItemModel,
  ThreadAgentRenderUnit,
  ThreadBlockModel,
  ThreadGeneratedImageGalleryBlockModel,
  ThreadLiveActivityPresentation,
  ThreadSearchUnitModel,
  ThreadTranscriptBlockModel,
  ThreadTurnModel,
  ThreadTurnRenderBuckets,
  ThreadTurnFollowUpsBlockModel,
  ThreadTurnOutputsBlockModel,
  ThreadTurnSubagentActivityState,
  ThreadWorkedForBlockModel,
} from "../thread-stage-types";
import type { ThreadSummaryPanelOutputRow } from "./thread-summary-panel-output-model";
import { sentInboxPageId } from "../../../../shared/tool-activity/nodex-tool-activity";
import { projectThreadActivityPresentation } from "./thread-activity-presentation";
import {
  countAgentBodyUnits,
  countDeniedThreadActions,
  projectAgentBodyCollapsePresentation,
} from "./agent-body-collapse-presentation";
import type { ThreadWorkedForTiming } from "../thread-worked-for-time";

interface BuildTurnViewModelInput {
  voiceWorkActivity?: "active" | "terminal";
  includeGeneratedImages?: boolean;
  turnId: string | null;
  turnKey?: string;
  turnSearchKey?: string;
  turn: CodexConversationTurn | null;
  buckets: ThreadTurnRenderBuckets;
  workedForItem?: ThreadWorkedForBlockModel | null;
  workedForTiming?: ThreadWorkedForTiming | null;
  workedDurationMs?: number | null;
  isLatestTurn: boolean;
  isStreamingTurn: boolean;
  isBlocked: boolean;
  canEditTurnUserPrefix?: boolean;
  /** Why the person's own message here cannot be edited, when Core refuses it. */
  userTurnEditRefusal?: string;
  canForkTurn?: boolean;
  allowCopyWhileStreaming?: boolean;
  showTimestampWithoutActions?: boolean;
  timestampHoverOnly?: boolean;
  /** Keep the settled latest turn's closing actions visible; hosts like previews keep them on hover. */
  pinLatestTurnActions?: boolean;
  cwd?: string | null;
  hostId?: string;
  goalTimeUsedSeconds?: number;
  mcpApps?: readonly ProtocolAppInfo[];
  mcpServerStatuses?: ProtocolListMcpServerStatusResponse | null;
  endResourcePaths?: readonly string[];
  /** Confirmed deliverables shown with the reply; timeline turns place them on their own row. */
  endResources?: readonly ThreadSummaryPanelOutputRow[];
  subagentActivityState?: ThreadTurnSubagentActivityState;
}

type TurnActionInput = Pick<
  BuildTurnViewModelInput,
  | "canForkTurn"
  | "allowCopyWhileStreaming"
  | "showTimestampWithoutActions"
  | "timestampHoverOnly"
  | "isStreamingTurn"
  | "turn"
> & {
  hookStats: HookStats | null;
  metadata?: TurnFooterMetadata;
  pinned: boolean;
};

/** Whether the turn's closing message actions stay visible without hover. */
function resolvePinnedTurnActions(
  input: Pick<BuildTurnViewModelInput, "pinLatestTurnActions" | "isLatestTurn" | "isStreamingTurn">,
): boolean {
  return input.pinLatestTurnActions === true && input.isLatestTurn && !input.isStreamingTurn;
}

const EMPTY_SUBAGENT_ACTIVITY_STATE: ThreadTurnSubagentActivityState = {
  hasActivity: false,
  hasActiveActivity: false,
};

function flattenBlocks(
  leadingBlocks: ThreadBlockModel[],
  agentBodyUnits: ThreadAgentRenderUnit[],
  trailingBlocks: ThreadBlockModel[],
): ThreadBlockModel[] {
  return [...leadingBlocks, ...materializeAgentRenderUnits(agentBodyUnits), ...trailingBlocks];
}

function resolveAboveComposerBlocks(
  buckets: ThreadTurnRenderBuckets,
  input: Pick<BuildTurnViewModelInput, "isLatestTurn" | "isStreamingTurn" | "isBlocked">,
): ThreadBlockModel[] {
  if (!input.isLatestTurn || !input.isStreamingTurn || input.isBlocked) return [];

  return buckets.unifiedDiffItem ? [buckets.unifiedDiffItem] : [];
}

function resolveTurnOwnerHiddenBlockIds(
  buckets: ThreadTurnRenderBuckets,
  isStreamingTurn: boolean,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (isStreamingTurn && buckets.unifiedDiffItem) ids.add(buckets.unifiedDiffItem.id);
  return ids;
}

function hasBlockingTurnRequest(buckets: ThreadTurnRenderBuckets): boolean {
  if (buckets.approvalItem || buckets.userInputItem || buckets.interactiveRequestItem) return true;
  if (buckets.permissionRequestItems.length > 0) return true;
  return buckets.mcpServerElicitationItems.some((item) => item.status !== "completed");
}

function collectSearchableText(blocks: ThreadBlockModel[]): string {
  return blocks
    .flatMap((block) => {
      const nestedAssistantAfter =
        block.type === "assistantMessage" && block.assistantAfterBlocks
          ? collectSearchableText(block.assistantAfterBlocks)
          : "";
      if (block.type === "agentActivityGroup") {
        return [block.searchableText, nestedAssistantAfter];
      }
      if ("entry" in block) {
        return [block.searchableText, nestedAssistantAfter];
      }
      return [block.searchableText, nestedAssistantAfter];
    })
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join("\n");
}

const searchBlocks = new WeakMap<ThreadTranscriptBlockModel, ThreadTranscriptBlockModel>();

function withSearchUnitKey<TBlock extends ThreadBlockModel | null>(
  block: TBlock,
  searchUnitKey: string,
): TBlock {
  if (!block) return block;
  if (block.type === "agentActivityGroup" || block.type === "assistantActions") return block;
  if (block.type !== "userMessage" && block.type !== "assistantMessage") return block;

  const cached = searchBlocks.get(block);
  if (cached?.searchUnitKey === searchUnitKey) return cached as TBlock;
  const nextBlock = {
    ...block,
    searchUnitKey,
  } satisfies ThreadTranscriptBlockModel;

  searchBlocks.set(block, nextBlock);
  return nextBlock as TBlock;
}

function isUserMessageBlock(
  block: ThreadAgentItemModel | ThreadTranscriptBlockModel,
): block is ThreadTranscriptBlockModel {
  return block.type === "userMessage";
}

function collectUserMessageSearchBlocks(
  buckets: ThreadTurnRenderBuckets,
): ThreadTranscriptBlockModel[] {
  const seenBlockIds = new Set<string>();
  const blocks: ThreadTranscriptBlockModel[] = [];
  const candidates = [...buckets.userItems, ...buckets.agentItems.filter(isUserMessageBlock)];

  for (const block of candidates) {
    if (seenBlockIds.has(block.id)) continue;
    seenBlockIds.add(block.id);
    blocks.push(block);
  }

  return blocks;
}

function resolveTimestampMs(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveUserMessageSentAt(
  turn: CodexConversationTurn | null,
  index: number,
): number | null {
  if (index !== 0) return null;
  return resolveTimestampMs(turn?.turnStartedAtMs);
}

function resolveAssistantMessageSentAt(turn: CodexConversationTurn | null): number | null {
  return resolveTimestampMs(turn?.finalAssistantStartedAtMs);
}

function applyUserMessageActions(
  userItems: ThreadTranscriptBlockModel[],
  input: Pick<BuildTurnViewModelInput, "canEditTurnUserPrefix" | "userTurnEditRefusal" | "turn"> & {
    hookStats: HookStats | null;
    fallbackHookStats: HookStats | null;
    isTurnPrefix?: boolean;
    /** Pins the prompt's actions when it closes the turn without a reply action row. */
    pinLastMessage?: boolean;
  },
): ThreadTranscriptBlockModel[] {
  if (userItems.length === 0) return userItems;

  return userItems.map((block, index) => ({
    ...block,
    ...(block.entry.hookFeedback === true
      ? {
          hookFeedbackSources: collectHookFeedbackSources(
            input.turn?.hookRuns,
            block.entry.markdownText ?? "",
          ),
        }
      : {}),
    userMessageActions: {
      hookStats: block.entry.deliveryStatus === "not-sent" ? input.fallbackHookStats : null,
      canEdit:
        Boolean(input.canEditTurnUserPrefix) &&
        block.entry.hookFeedback !== true &&
        index === userItems.length - 1,
      ...(input.userTurnEditRefusal &&
      !input.canEditTurnUserPrefix &&
      block.entry.hookFeedback !== true &&
      index === userItems.length - 1
        ? { editUnavailableReason: input.userTurnEditRefusal }
        : {}),
      sentAtMs:
        block.entry.deliveryStatus === "not-sent" || input.isTurnPrefix === false
          ? null
          : (block.entry.startedAtMs ?? resolveUserMessageSentAt(input.turn, index)),
      ...(index === 0 &&
      input.isTurnPrefix !== false &&
      block.entry.deliveryStatus !== "not-sent" &&
      input.turn?.runtimeModelSelection
        ? { runtimeModelSelection: input.turn.runtimeModelSelection }
        : {}),
      ...(input.pinLastMessage === true && index === userItems.length - 1
        ? { alwaysVisible: true }
        : {}),
    },
  }));
}

function buildGeneratedImageGalleryBlock(
  turnId: string | null,
  turnKey: string,
  buckets: ThreadTurnRenderBuckets,
  input: Pick<BuildTurnViewModelInput, "endResourcePaths" | "isStreamingTurn">,
): ThreadGeneratedImageGalleryBlockModel | null {
  const output = resolveGeneratedImageOutputState({
    items: buckets.toolOutputItems.map((block) => block.entry),
    endResourcePaths: input.endResourcePaths ?? [],
    isTurnInProgress: input.isStreamingTurn,
  });
  if (!output.shouldRender) return null;

  const images = output.visibleCompletedItems.flatMap((item) => {
    const src = item.generatedImage?.src;
    return src == null ? [] : [{ id: item.itemId, src }];
  });
  const timestamps = buckets.toolOutputItems.flatMap((item) => [item.createdAt, item.updatedAt]);
  const createdAt = timestamps.length === 0 ? Date.now() : Math.min(...timestamps);
  const updatedAt = timestamps.length === 0 ? createdAt : Math.max(...timestamps);

  return {
    id: `${turnKey}:generated-image-gallery`,
    turnId,
    createdAt,
    updatedAt,
    // Generated image sources can be data URIs or signed asset URLs. They are
    // transport details, not user-authored searchable transcript content.
    searchableText: "",
    type: "generatedImageGallery",
    images,
    pendingImageCount: output.pendingImageCount,
  };
}

function buildTurnOutputsBlock(
  turnId: string | null,
  turnKey: string,
  turn: CodexConversationTurn | null,
  resources: readonly ThreadSummaryPanelOutputRow[] | undefined,
): ThreadTurnOutputsBlockModel | null {
  if (!resources || resources.length === 0) return null;
  const timestamps = (turn?.items ?? []).flatMap((item) => [item.createdAt, item.updatedAt]);
  const updatedAt = timestamps.length === 0 ? 0 : Math.max(...timestamps);
  return {
    id: `${turnKey}:outputs`,
    turnId,
    createdAt: updatedAt,
    updatedAt,
    searchableText: "",
    type: "turnOutputs",
    resources,
  };
}

/** The Inbox messages a settled turn sent, in the order it sent them. */
export function collectTurnFollowUpPageIds(turn: CodexConversationTurn): string[] {
  const pageIds = new Set<string>();
  for (const item of turn.items) {
    const pageId = item.dynamicToolCall ? sentInboxPageId(item.dynamicToolCall) : null;
    if (pageId) pageIds.add(pageId);
  }
  return [...pageIds];
}

function buildTurnFollowUpsBlock(
  turnId: string | null,
  turnKey: string,
  turn: CodexConversationTurn | null,
  isStreamingTurn: boolean,
): ThreadTurnFollowUpsBlockModel | null {
  if (!turn || isStreamingTurn) return null;
  const pageIds = collectTurnFollowUpPageIds(turn);
  if (pageIds.length === 0) return null;
  const timestamps = turn.items.flatMap((item) => [item.createdAt, item.updatedAt]);
  const updatedAt = timestamps.length === 0 ? 0 : Math.max(...timestamps);
  return {
    id: `${turnKey}:follow-ups`,
    turnId,
    createdAt: updatedAt,
    updatedAt,
    searchableText: "",
    type: "turnFollowUps",
    pageIds,
  };
}

function buildAssistantMessageActionsModel(
  assistantItem: ThreadTranscriptBlockModel | null,
  input: TurnActionInput,
): ThreadAssistantMessageActionsModel | null {
  if (!assistantItem || assistantItem.type !== "assistantMessage") return null;
  if (assistantItem.entry.assistantPhase === "commentary") return null;

  const copyText = normalizeMessageCopyText(assistantItem.entry.markdownText ?? "");
  const hasCopyableContent = copyText.trim().length > 0;
  const isCompleted = !input.isStreamingTurn && assistantItem.status !== "inProgress";
  const canFork = isCompleted && Boolean(input.canForkTurn);
  const canCopy = hasCopyableContent && (isCompleted || input.allowCopyWhileStreaming === true);

  const hookStats = isCompleted ? input.hookStats : null;
  if (!canFork && !canCopy && !hookStats && !input.metadata && !input.showTimestampWithoutActions)
    return null;

  return {
    ...(hookStats ? { hookStats } : {}),
    copyText: canCopy ? copyText : null,
    ...(input.metadata ? { metadata: input.metadata } : {}),
    sentAtMs: resolveAssistantMessageSentAt(input.turn),
    canFork,
    ...(input.showTimestampWithoutActions ? { showTimestampWithoutActions: true } : {}),
    ...(input.timestampHoverOnly ? { timestampHoverOnly: true } : {}),
    ...(input.pinned ? { alwaysVisible: true } : {}),
  };
}

function hasAssistantActionRow(block: ThreadTranscriptBlockModel | null): boolean {
  return block?.type === "assistantMessage" && block.assistantMessageActions != null;
}

function applyAssistantMessageActions(
  assistantItem: ThreadTranscriptBlockModel | null,
  input: TurnActionInput,
): ThreadTranscriptBlockModel | null {
  if (!assistantItem || assistantItem.type !== "assistantMessage") return assistantItem;

  const assistantMessageActions = buildAssistantMessageActionsModel(assistantItem, input);
  if (!assistantMessageActions) return assistantItem;

  return {
    ...assistantItem,
    assistantMessageActions,
  };
}

function applyAssistantAfterBlocks(
  assistantItem: ThreadTranscriptBlockModel | null,
  assistantAfterBlocks: ThreadBlockModel[],
): ThreadTranscriptBlockModel | null {
  if (!assistantItem || assistantItem.type !== "assistantMessage") return assistantItem;
  if (assistantAfterBlocks.length === 0) return assistantItem;

  return {
    ...assistantItem,
    assistantAfterBlocks,
  };
}

function buildDeferredAssistantActionsBlock(
  assistantItem: ThreadTranscriptBlockModel | null,
  input: TurnActionInput,
): ThreadAssistantActionsBlockModel | null {
  if (!assistantItem || assistantItem.type !== "assistantMessage") return null;

  const actions = buildAssistantMessageActionsModel(assistantItem, input);
  return actions ? buildAssistantActionsBlock(assistantItem, actions) : null;
}

function buildAssistantActionsBlock(
  assistantItem: ThreadTranscriptBlockModel,
  actions: ThreadAssistantMessageActionsModel,
): ThreadAssistantActionsBlockModel {
  return {
    id: `${assistantItem.id}:actions`,
    turnId: assistantItem.turnId,
    createdAt: assistantItem.createdAt,
    updatedAt: assistantItem.updatedAt,
    searchableText: "",
    type: "assistantActions",
    entry: assistantItem.entry,
    actions,
  };
}

/** Parts a Turn's closing blocks from the reply's actions, for content that belongs between them. */
export function splitReplyActions(blocks: readonly ThreadBlockModel[]): {
  blocks: ThreadBlockModel[];
  actions: ThreadAssistantActionsBlockModel | null;
} {
  const rest: ThreadBlockModel[] = [];
  let actions: ThreadAssistantActionsBlockModel | null = null;
  for (const block of blocks) {
    if (block.type === "assistantActions") {
      actions = block;
    } else if (block.type === "assistantMessage" && block.assistantMessageActions) {
      const { assistantMessageActions, ...reply } = block;
      actions = buildAssistantActionsBlock(block, assistantMessageActions);
      rest.push(reply);
    } else {
      rest.push(block);
    }
  }
  return { blocks: rest, actions };
}

function buildGeneratedImageActionsBlock(
  source: ThreadTranscriptBlockModel | undefined,
  input: TurnActionInput,
): ThreadAssistantActionsBlockModel | null {
  if (!source || input.isStreamingTurn) return null;
  const canFork = Boolean(input.canForkTurn);
  if (!input.hookStats && !canFork && !input.metadata && !input.showTimestampWithoutActions)
    return null;
  return {
    id: `${source.id}:actions`,
    turnId: source.turnId,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    searchableText: "",
    type: "assistantActions",
    entry: source.entry,
    actions: {
      copyText: null,
      sentAtMs: resolveAssistantMessageSentAt(input.turn),
      ...(input.showTimestampWithoutActions ? { showTimestampWithoutActions: true } : {}),
      ...(input.timestampHoverOnly ? { timestampHoverOnly: true } : {}),
      ...(input.pinned ? { alwaysVisible: true } : {}),
      canFork,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.hookStats ? { hookStats: input.hookStats } : {}),
    },
  };
}

function buildSearchUnits(input: {
  isStreamingTurn: boolean;
  buckets: ThreadTurnRenderBuckets;
  turn: CodexConversationTurn | null;
  turnId: string | null;
  turnKey: string;
  turnSearchKey: string;
  userMessageBlocks: ThreadTranscriptBlockModel[];
}): ThreadSearchUnitModel[] {
  const userUnits = input.userMessageBlocks.map((block, index) => ({
    key: `${input.turnSearchKey}:user:${index}`,
    itemId: block.entry.rawItemId ?? block.entry.itemId,
    turnId: input.turnId,
    turnKey: input.turnKey,
    text: projectCodexMarkdownToPlainText(block.entry.markdownText ?? block.searchableText),
    blockType: "userMessage" as const,
  }));

  const assistantUnits = new Map<string, ThreadSearchUnitModel>();
  for (const block of [
    ...input.buckets.preUserItems,
    ...input.buckets.agentItems,
    ...(input.buckets.assistantItem ? [input.buckets.assistantItem] : []),
    ...input.buckets.postAssistantItems,
  ]) {
    if (block.type !== "assistantMessage") continue;
    const text = projectCodexMarkdownToPlainText(block.entry.markdownText ?? block.searchableText);
    if (!text) continue;
    const key = assistantSearchUnitKey(input.turnSearchKey, block);
    assistantUnits.set(key, {
      key,
      itemId: block.entry.rawItemId ?? block.entry.itemId,
      turnId: input.turnId,
      turnKey: input.turnKey,
      text,
      blockType: "assistantMessage",
    });
  }

  const units = [...userUnits, ...assistantUnits.values()];
  if (!input.turn) return units;
  const order = new Map<string, number>();
  for (const [index, item] of input.turn.items.entries()) {
    const identity = item.rawItemId ?? item.itemId;
    if (!order.has(identity)) order.set(identity, index);
  }
  return units.sort(
    (left, right) =>
      (order.get(left.itemId ?? "") ?? Infinity) - (order.get(right.itemId ?? "") ?? Infinity),
  );
}

const assistantSearchUnitKey = (turnKey: string, block: ThreadTranscriptBlockModel): string =>
  `${turnKey}:assistant:${block.entry.rawItemId ?? block.entry.itemId}`;

function hasRenderableAssistantContent(block: ThreadTranscriptBlockModel | null): boolean {
  if (!block || block.type !== "assistantMessage") return false;
  return block.status === "completed" || (block.entry.markdownText ?? "").trim().length > 0;
}

function applySubagentCommentaryOwnership(
  buckets: ThreadTurnRenderBuckets,
  subagentActivityState: ThreadTurnSubagentActivityState,
): ThreadTurnRenderBuckets {
  if (!subagentActivityState.hasActivity) return buckets;

  const assistantItem = buckets.assistantItem;
  if (!assistantItem || assistantItem.type !== "assistantMessage") return buckets;
  if (assistantItem.entry.assistantPhase !== "commentary") return buckets;
  if (!hasRenderableAssistantContent(assistantItem)) return buckets;

  return {
    ...buckets,
    assistantItem: null,
    agentItems: [
      ...buckets.agentItems.filter(
        (item) =>
          item.type !== "subagentActivityInlineGroup" || item.subagentActivityAnchorItemId !== null,
      ),
      assistantItem,
      ...buckets.agentItems.filter(
        (item) =>
          item.type === "subagentActivityInlineGroup" && item.subagentActivityAnchorItemId === null,
      ),
    ],
  };
}

function decorateAssistantBlock(
  block: ThreadTranscriptBlockModel,
  latestAssistantId: string | null,
  assistantSearchUnitKey: string,
  input: TurnActionInput & {
    includeActions: boolean;
    assistantAfterBlocks?: ThreadBlockModel[];
  },
): ThreadTranscriptBlockModel {
  if (block.type !== "assistantMessage") return block;
  const blockWithSearchKey = withSearchUnitKey(block, assistantSearchUnitKey);
  if (latestAssistantId === null || block.id !== latestAssistantId) return blockWithSearchKey;
  const blockWithAfter =
    applyAssistantAfterBlocks(blockWithSearchKey, input.assistantAfterBlocks ?? []) ??
    blockWithSearchKey;
  if (!input.includeActions) return blockWithSearchKey;

  return applyAssistantMessageActions(blockWithAfter, input) ?? blockWithAfter;
}

export function buildTurnViewModel(input: BuildTurnViewModelInput): ThreadTurnModel {
  const turnKey = input.turnKey ?? input.turnId;
  if (turnKey === null) {
    throw new Error("A nullable local turn requires its occurrence key");
  }
  const turnSearchKey = input.turnSearchKey ?? turnKey;
  const metadata = buildTurnFooterMetadata(input.turn, input.cwd, input.hostId);
  const completedMetadata =
    !input.isStreamingTurn && input.goalTimeUsedSeconds != null
      ? {
          skills: [],
          reviews: [],
          memories: [],
          ...metadata,
          goalTimeUsedSeconds: input.goalTimeUsedSeconds,
        }
      : metadata;
  const actionInput: TurnActionInput = {
    ...input,
    metadata: completedMetadata,
    hookStats: input.isStreamingTurn ? null : buildHookStats(input.turn?.hookRuns),
    pinned: resolvePinnedTurnActions(input),
  };
  const workedForItem = input.workedForItem ?? null;
  const workedForTiming = input.workedForTiming ?? null;
  const workedDurationMs = input.workedDurationMs ?? null;
  const subagentActivityState = input.subagentActivityState ?? EMPTY_SUBAGENT_ACTIVITY_STATE;
  const initialBuckets = applySubagentCommentaryOwnership(input.buckets, subagentActivityState);
  const isCancelledTurn = input.turn?.status === "interrupted";
  const shouldRenderWorkedForInAgentBody = input.turn?.status === "inProgress";
  const searchableAssistant = (block: ThreadTranscriptBlockModel): ThreadTranscriptBlockModel =>
    block.type === "assistantMessage"
      ? withSearchUnitKey(block, assistantSearchUnitKey(turnSearchKey, block))
      : block;
  let buckets: ThreadTurnRenderBuckets = {
    ...initialBuckets,
    preUserItems: initialBuckets.preUserItems.map(searchableAssistant),
    postAssistantItems: initialBuckets.postAssistantItems.map(searchableAssistant),
  };

  const userMessageSearchBlocks = collectUserMessageSearchBlocks(buckets);
  const searchBuckets = buckets;
  // A running Turn rebuilds on every item, and search reads it far less often than that.
  let searchUnits: ThreadSearchUnitModel[] | undefined;
  const readSearchUnits = () =>
    (searchUnits ??= buildSearchUnits({
      isStreamingTurn: input.isStreamingTurn,
      buckets: searchBuckets,
      turn: input.turn,
      turnId: input.turnId,
      turnKey,
      turnSearchKey,
      userMessageBlocks: userMessageSearchBlocks,
    }));
  const userSearchUnitKeyByBlockId = new Map(
    userMessageSearchBlocks.map(
      (block, index) => [block.id, `${turnSearchKey}:user:${index}`] as const,
    ),
  );
  const latestAssistantId = buckets.latestAssistantMessage?.id ?? null;
  const aboveComposerBlocks = resolveAboveComposerBlocks(buckets, input);
  const turnOwnerHiddenBlockIds = resolveTurnOwnerHiddenBlockIds(buckets, input.isStreamingTurn);
  const generatedImageGalleryBlock =
    input.includeGeneratedImages === false
      ? null
      : buildGeneratedImageGalleryBlock(input.turnId, turnKey, buckets, input);
  // Outputs belong to the reply: beneath its text and images, above its actions.
  const turnOutputsBlock = buildTurnOutputsBlock(
    input.turnId,
    turnKey,
    input.turn,
    input.endResources,
  );
  // What the turn left in the Inbox follows what it delivered.
  const turnFollowUpsBlock = buildTurnFollowUpsBlock(
    input.turnId,
    turnKey,
    input.turn,
    input.isStreamingTurn,
  );
  const nextAssistantItem =
    buckets.assistantItem === null
      ? null
      : decorateAssistantBlock(
          buckets.assistantItem,
          latestAssistantId,
          assistantSearchUnitKey(turnSearchKey, buckets.assistantItem),
          {
            ...actionInput,
            includeActions: input.voiceWorkActivity === undefined,
            assistantAfterBlocks: [
              ...(generatedImageGalleryBlock ? [generatedImageGalleryBlock] : []),
              ...(turnOutputsBlock ? [turnOutputsBlock] : []),
              ...(turnFollowUpsBlock ? [turnFollowUpsBlock] : []),
              ...buckets.postAssistantItems,
              ...(buckets.unifiedDiffItem ? [buckets.unifiedDiffItem] : []),
            ].filter((block) => !turnOwnerHiddenBlockIds.has(block.id)),
          },
        );
  const nextAgentItems = buckets.agentItems.map((block): ThreadAgentItemModel => {
    if (block.type === "assistantMessage") {
      return decorateAssistantBlock(
        block,
        latestAssistantId,
        assistantSearchUnitKey(turnSearchKey, block),
        {
          ...actionInput,
          includeActions: false,
        },
      );
    }
    if (block.type === "userMessage") {
      const [userBlock] = applyUserMessageActions([block], {
        turn: input.turn,
        canEditTurnUserPrefix: false,
        hookStats: actionInput.hookStats,
        fallbackHookStats: null,
        isTurnPrefix: false,
      });
      return withSearchUnitKey(
        userBlock ?? block,
        userSearchUnitKeyByBlockId.get(block.id) ?? `${turnSearchKey}:user:0`,
      );
    }
    return block;
  });
  const nextLatestAssistantMessage =
    nextAssistantItem?.id === latestAssistantId
      ? nextAssistantItem
      : (nextAgentItems.find(
          (block): block is ThreadTranscriptBlockModel =>
            block.type === "assistantMessage" && block.id === latestAssistantId,
        ) ?? buckets.latestAssistantMessage);
  // Later work can keep the reply inside the agent body; collapsing that work still shows it.
  const agentBodyReplyBlockId =
    nextAssistantItem === null &&
    nextLatestAssistantMessage?.type === "assistantMessage" &&
    nextLatestAssistantMessage.entry.assistantPhase !== "commentary" &&
    (nextLatestAssistantMessage.entry.markdownText?.trim().length ?? 0) > 0
      ? nextLatestAssistantMessage.id
      : null;
  const deferredAssistantActionsBlock =
    nextAssistantItem === null && input.voiceWorkActivity === undefined
      ? (buildDeferredAssistantActionsBlock(nextLatestAssistantMessage, actionInput) ??
        (generatedImageGalleryBlock
          ? buildGeneratedImageActionsBlock(buckets.toolOutputItems[0], actionInput)
          : null))
      : null;

  buckets = {
    ...buckets,
    userItems: applyUserMessageActions(
      buckets.userItems.map((block, index) =>
        withSearchUnitKey(
          block,
          userSearchUnitKeyByBlockId.get(block.id) ?? `${turnSearchKey}:user:${index}`,
        ),
      ),
      {
        ...input,
        hookStats: actionInput.hookStats,
        fallbackHookStats:
          !nextAssistantItem && !generatedImageGalleryBlock ? actionInput.hookStats : null,
        pinLastMessage:
          actionInput.pinned &&
          !hasAssistantActionRow(nextAssistantItem) &&
          deferredAssistantActionsBlock === null,
      },
    ),
    assistantItem: nextAssistantItem,
    agentItems: nextAgentItems,
    latestAssistantMessage: nextLatestAssistantMessage,
  };
  const visibleAgentItems = shouldRenderWorkedForInAgentBody
    ? buckets.agentItems
    : buckets.agentItems.filter((item) => item.type !== "workedFor");
  const activityPresentation = projectThreadActivityPresentation({
    agentItems: visibleAgentItems,
    assistantItem: buckets.assistantItem,
    proposedPlanItem: buckets.proposedPlanItem,
    isLatestTurn: input.isLatestTurn,
    isTurnInProgress: input.isStreamingTurn,
    isTurnCancelled: isCancelledTurn,
    isBlocked: input.isBlocked,
    showSafetyBufferingUi: input.turn?.safetyBuffering?.showBufferingUi === true,
    hasBlockingRequest: hasBlockingTurnRequest(buckets),
    hasPendingGeneratedOutput: (generatedImageGalleryBlock?.pendingImageCount ?? 0) > 0,
    hasPostAssistantUnits: buckets.postAssistantItems.length > 0,
    mcpApps: input.mcpApps,
    mcpServerStatuses: input.mcpServerStatuses ?? null,
  });
  const agentBodyUnits = activityPresentation.units;
  const agentBodyCollapsePresentation = projectAgentBodyCollapsePresentation(agentBodyUnits, {
    replyBlockId: agentBodyReplyBlockId,
  });
  const liveActivity: ThreadLiveActivityPresentation = activityPresentation.liveActivity;

  const leadingBlocks: ThreadBlockModel[] = [
    ...(input.voiceWorkActivity && workedForItem ? [workedForItem] : []),
    ...buckets.modelChangedItems,
    ...buckets.preUserItems,
    ...buckets.userItems.map((block) => {
      const clientId = readItemClientId(block.entry);
      return clientId ? { ...block, renderKey: `item:user-message:client:${clientId}` } : block;
    }),
    ...buckets.modelReroutedItems,
  ];
  const assistantAfterBlockIds = new Set(
    nextAssistantItem?.assistantAfterBlocks?.map((block) => block.id) ?? [],
  );
  const trailingBlocks: ThreadBlockModel[] = [
    ...(buckets.systemEventItem ? [buckets.systemEventItem] : []),
    ...(buckets.assistantItem ? [buckets.assistantItem] : []),
    ...(!buckets.assistantItem && generatedImageGalleryBlock ? [generatedImageGalleryBlock] : []),
    ...(turnOutputsBlock ? [turnOutputsBlock] : []),
    ...(turnFollowUpsBlock ? [turnFollowUpsBlock] : []),
    ...(deferredAssistantActionsBlock ? [deferredAssistantActionsBlock] : []),
    ...buckets.postAssistantItems,
    ...buckets.mcpServerElicitationItems,
    ...(buckets.proposedPlanItem ? [buckets.proposedPlanItem] : []),
    ...(buckets.unifiedDiffItem ? [buckets.unifiedDiffItem] : []),
    ...buckets.remoteTaskCreatedItems,
    ...buckets.personalityChangedItems,
    ...buckets.forkedFromConversationItems,
    ...buckets.contextClearedItems,
  ].filter(
    (block) => !turnOwnerHiddenBlockIds.has(block.id) && !assistantAfterBlockIds.has(block.id),
  );
  const resolvedBlocks = flattenBlocks(leadingBlocks, agentBodyUnits, trailingBlocks);
  const hasFinalAssistantStarted =
    (buckets.assistantItem?.type === "assistantMessage" &&
      buckets.assistantItem.entry.assistantPhase === "final_answer" &&
      hasRenderableAssistantContent(buckets.assistantItem)) ||
    (!input.isStreamingTurn && subagentActivityState.hasActivity);
  const hasRenderableAgentBodyUnits =
    hasFinalAssistantStarted &&
    !isCancelledTurn &&
    (agentBodyUnits.length > 0 || subagentActivityState.hasActivity);

  return {
    turnId: input.turnId,
    ...(input.voiceWorkActivity ? { voiceWorkActivity: input.voiceWorkActivity } : {}),
    turnKey,
    turn: input.turn,
    buckets,
    leadingBlocks,
    agentBodyUnits,
    trailingBlocks,
    blocks: resolvedBlocks,
    aboveComposerBlocks,
    workedForItem,
    workedForTiming,
    workedDurationMs,
    isLatestTurn: input.isLatestTurn,
    isStreamingTurn: input.isStreamingTurn,
    isBlocked: input.isBlocked,
    liveActivity,
    get searchableText() {
      return collectSearchableText(resolvedBlocks);
    },
    get searchUnits() {
      return readSearchUnits();
    },
    hasRenderableAgentBodyUnits,
    agentBodyReplyBlockId,
    defaultAgentBodyCollapsed:
      !input.voiceWorkActivity &&
      hasRenderableAgentBodyUnits &&
      !subagentActivityState.hasActiveActivity,
    collapsedMessageCount: countAgentBodyUnits(agentBodyCollapsePresentation.collapsibleUnits),
    deniedActionCount: countDeniedThreadActions(input.turn?.items ?? []),
  };
}
