import { parseAutomationHeartbeatReply } from "../../../shared/automation-heartbeat";
import { projectCanonicalQuietHeartbeat, type QuietHeartbeat } from "./projection/quiet-heartbeat";
import type {
  CodexCanonicalItem,
  CodexCanonicalTurnState,
  CodexConversationItem,
  CodexConversationTurn,
} from "../../../shared/types";
import {
  applyCodexTranscriptTextChange,
  codexTranscriptItemAddress,
  type CodexTranscriptChange,
  type CodexTranscriptEvent,
  type CodexTranscriptItemSlots,
  type CodexTranscriptKey,
  type CodexTranscriptMetadata,
  type CodexTranscriptSnapshot,
  type CodexTranscriptRealtimeItem,
  type CodexTranscriptTurn,
  type CodexTranscriptTurnDetails,
} from "../../../shared/codex-transcript-projection";
import {
  isCodexCanonicalWorkItem,
  isCodexStartupToolPrewarmText,
  projectCodexCanonicalTurnItemViews,
  projectCodexCanonicalTurnViews,
  projectCodexCanonicalVisibleTurnItemViews,
  resolveCodexCanonicalTurnOpeningUserMessageId,
  type ProjectCodexCanonicalTurnViewsInput,
} from "../../../shared/codex-canonical-item-projector";
import { projectCodexItemViewToTranscriptEntry } from "../../../shared/codex-transcript-entry-projection";
import { areStructurallyEqual } from "../../../shared/structural-equality";
import {
  CodexHistoryViewportRegistry,
  type CodexHistoryViewportBoundary,
} from "../../../shared/codex-history-policy";

export type CodexTranscriptReadConnection = (() => void) & {
  readonly setHistoryViewport?: (
    boundaries: readonly (CodexHistoryViewportBoundary | null)[],
  ) => void;
};

export interface CodexTranscriptStructure extends CodexTranscriptMetadata {
  readonly turns: readonly {
    readonly entityKey: string;
    readonly value: CodexTranscriptTurn;
    readonly itemIds: readonly (string | undefined)[];
    readonly hasUserMessage: boolean;
    readonly userMessageIdentities: readonly {
      readonly clientId: string;
      readonly accepted: boolean;
    }[];
    readonly hasAssistantMessage: boolean;
    readonly hasMcpApp: boolean;
    readonly isStartupPrewarm: boolean;
    readonly quietHeartbeat?: QuietHeartbeat;
    /** The Turn whose steps this one goes on with. */
    readonly continuesTurnId?: string;
  }[];
  /** Turns whose steps a later Turn goes on with, and so shows in their place. */
  readonly continuedTurnIds: ReadonlySet<string>;
}

export interface CodexTranscriptGeneratedImage {
  readonly entityKey: string;
  readonly item: Extract<CodexCanonicalItem, { type: "imageGeneration" }>;
  readonly itemIndex: number;
  readonly turnId: string | null;
  readonly turnStartedAtMs: number | null;
}

const EMPTY_GENERATED_IMAGES: readonly CodexTranscriptGeneratedImage[] = Object.freeze([]);

/** Work segments borrow native Turn content while owning only presentation lifecycle. */
export interface CodexTranscriptWorkSlice {
  readonly presentation: "codex" | "voice-work";
  readonly state: "active" | "terminal";
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly terminalReason: "turn" | null;
}

export interface CodexTranscriptTurnSlice {
  readonly itemIds: readonly string[];
  readonly includeInput: boolean;
  readonly includeTurnExtras: boolean;
  readonly preserveServerUserMessages?: boolean;
  readonly presentationStatus?: CodexCanonicalTurnState["status"];
  readonly work?: CodexTranscriptWorkSlice;
}

export interface CodexTranscriptTurnMetadataSnapshot {
  readonly details: CodexTranscriptTurnDetails;
  readonly items: readonly CodexCanonicalItem[];
  readonly latestSteeringItem: CodexCanonicalItem | null;
}

type Listener = () => void;
type NotificationScope = "structure" | "turn" | "item";
interface CachedTurnSlice {
  readonly details: CodexTranscriptTurnDetails;
  readonly items: readonly CodexCanonicalItem[];
  readonly lastWorkItemId: string | null;
  readonly openingUserMessageId: string | null | undefined;
  readonly value: CodexConversationTurn;
}
const EMPTY_SLOTS: CodexTranscriptItemSlots = { length: 0, entries: [] };

function transcriptMetadata(value: CodexTranscriptMetadata): CodexTranscriptMetadata {
  return {
    resumeState: value.resumeState,
    historyComplete: value.historyComplete,
    itemTimeline: value.itemTimeline,
    timeline: value.timeline,
    turnEntityKeys: value.turnEntityKeys,
  };
}

function validateSlots(
  slots: CodexTranscriptItemSlots,
  existing?: ReadonlyMap<string, number>,
): void {
  if (!Number.isSafeInteger(slots.length) || slots.length < 0)
    throw new Error("Invalid transcript slot length");
  const indices = new Set<number>();
  const itemIds = new Set<string>();
  for (const { index, itemId } of slots.entries) {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= slots.length ||
      indices.has(index) ||
      existing?.has(itemId) ||
      itemIds.has(itemId)
    )
      throw new Error("Invalid transcript slot address");
    indices.add(index);
    itemIds.add(itemId);
  }
}

/** These are content-independent bucket/visibility boundaries, not text revisions. */
function itemShape(
  item: CodexCanonicalItem | undefined | null,
  assistantVisible?: boolean,
): string {
  if (!item) return "absent";
  if (item.type === "agentMessage" || item.type === "plan")
    return `${item.type}:${"phase" in item ? item.phase : ""}:${assistantVisible ?? item.text.trim().length > 0}`;
  if (item.type === "reasoning")
    return `${item.type}:${item.summary.some((part) => part.trim().length > 0)}`;
  if (item.type === "commandExecution") return `${item.type}:${item.status}`;
  return item.type;
}

function isTextOnlyReplacement(
  before: CodexCanonicalItem | undefined,
  after: CodexCanonicalItem,
): boolean {
  if (!before || before.type !== after.type) return false;
  const ignored =
    before.type === "reasoning"
      ? ["summary", "content"]
      : before.type === "commandExecution"
        ? ["aggregatedOutput"]
        : before.type === "agentMessage" || before.type === "plan"
          ? ["text"]
          : [];
  if (ignored.length === 0) return false;
  const left = before as unknown as Record<string, unknown>;
  const right = after as unknown as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => ignored.includes(key) || left[key] === right[key])
  );
}

interface RunningProjection {
  /** First raw position touched since this projection, across any number of text updates. */
  unchanged: number;
  readonly canonical: CodexCanonicalTurnState;
  readonly items: CodexConversationItem[];
}

/** Ordinary output can change the last item and append more. Anything affecting the
 * opening, image runs, the last web search or the lifecycle uses the full projector. */
function projectRunningTail(
  threadId: string,
  before: RunningProjection,
  turn: CodexCanonicalTurnState,
): { items: CodexConversationItem[]; rawStart: number; viewStart: number } | null {
  const previous = before.canonical;
  if (
    turn.status !== "inProgress" ||
    turn.turnId !== previous.turnId ||
    turn.turnStartedAtMs !== previous.turnStartedAtMs ||
    turn.params !== previous.params ||
    turn.hookRuns !== previous.hookRuns ||
    turn.itemsPagination !== previous.itemsPagination ||
    turn.commandExecutionStartedAtMsById !== previous.commandExecutionStartedAtMsById ||
    turn.lifecycleStatusByItemId !== previous.lifecycleStatusByItemId ||
    turn.interruptedCommandExecutionItemIds !== previous.interruptedCommandExecutionItemIds ||
    turn.items.length < previous.items.length
  )
    return null;
  const start = before.unchanged;
  if (start < previous.items.length - 1 || start === 0) return null;
  const replaced = previous.items[start];
  if (
    replaced &&
    (replaced.id !== turn.items[start]?.id || replaced.type !== turn.items[start]?.type)
  )
    return null;
  // A web search at the old work boundary now counts as completed.
  if (
    previous.items.findLast((item) => item && isCodexCanonicalWorkItem(item))?.type === "webSearch"
  )
    return null;
  const tail = turn.items.slice(start);
  for (const item of tail) {
    if (
      item?.type !== "agentMessage" &&
      item?.type !== "commandExecution" &&
      item?.type !== "fileChange" &&
      item?.type !== "reasoning"
    )
      return null;
  }
  let end = before.items.length;
  if (replaced) {
    while (end && before.items[end - 1]?.rawItemId === replaced.id) end--;
  }
  const items = before.items.slice(0, end);
  const views = projectCodexCanonicalVisibleTurnItemViews({
    threadId,
    turnId: turn.turnId,
    items: tail,
    params: turn.params,
    openingUserMessageId: null,
    hasVisibleTurnParamsUserMessage: false,
    observedAtMs: turn.turnStartedAtMs ?? 0,
    turnStatus: turn.status,
    commandExecutionStartedAtMsById: turn.commandExecutionStartedAtMsById,
    lifecycleStatusByItemId: turn.lifecycleStatusByItemId,
    interruptedCommandExecutionItemIds: turn.interruptedCommandExecutionItemIds,
    isBackgroundSubagentsEnabled: true,
  });
  for (const view of views)
    items.push(projectCodexItemViewToTranscriptEntry(view, "live", items.length));
  return { items, rawStart: start, viewStart: end };
}

/** Window-scoped, read-only query owner. Subscription lifetime owns all retained references. */
export class CodexTranscriptReadOwner {
  private metadata: CodexTranscriptMetadata | null = null;
  private turns = new Map<string, CodexTranscriptTurn>();
  private items = new Map<string, CodexCanonicalItem>();
  private realtimeItems = new Map<string, CodexTranscriptRealtimeItem>();
  private staged: CodexTranscriptSnapshot | null = null;
  private structure: CodexTranscriptStructure | null = null;
  private readonly structureListeners = new Set<Listener>();
  private readonly generatedImageListeners = new Set<Listener>();
  private readonly itemSlotIndices = new Map<string, Map<string, number>>();
  private readonly generatedImageIndex = new Map<string, CodexTranscriptGeneratedImage>();
  private generatedImages = EMPTY_GENERATED_IMAGES;
  private readonly turnListeners = new Map<string, Set<Listener>>();
  private readonly itemListeners = new Map<string, Set<Listener>>();
  private readonly realtimeListeners = new Map<string, Set<Listener>>();
  private readonly turnVersions = new Map<string, number>();
  private readonly materializedTurns = new Map<string, CodexConversationTurn>();
  private readonly runningProjections = new Map<string, RunningProjection>();
  private readonly canonicalTurns = new Map<string, CodexCanonicalTurnState>();
  private readonly projectedItems = new Map<string, readonly CodexConversationItem[]>();
  private readonly projectedItemsByStatus = new Map<
    string,
    Map<CodexCanonicalTurnState["status"], readonly CodexConversationItem[]>
  >();
  private readonly turnSlices = new Map<
    string,
    WeakMap<CodexTranscriptTurnSlice, CachedTurnSlice>
  >();
  private readonly lastWorkItemIds = new Map<string, string | null>();
  private readonly openingUserMessageIds = new Map<string, string | null | undefined>();
  private readonly structureRows = new Map<
    string,
    {
      readonly version: number;
      readonly row: CodexTranscriptStructure["turns"][number];
      readonly latestSteeringItemId: string | null;
    }
  >();
  private pendingNotifications: Map<Set<Listener>, NotificationScope | undefined> | null = null;
  private subscriptionCount = 0;
  private disconnect: CodexTranscriptReadConnection | null = null;
  private disposed = false;
  private subscriptionGeneration = 0;
  private readonly viewports = new CodexHistoryViewportRegistry(() =>
    this.disconnect?.setHistoryViewport?.(this.viewports.getBoundaries()),
  );

  constructor(
    private readonly options: CodexTranscriptKey & {
      readonly connect?: (
        listener: (event: CodexTranscriptEvent) => Promise<void>,
      ) => CodexTranscriptReadConnection;
      readonly onIdle?: () => void;
      /** Each incremental change that reaches subscribed readers, by what they read. */
      readonly onNotified?: (scope: "structure" | "turn" | "item") => void;
    },
  ) {}

  get key(): CodexTranscriptKey {
    return { hostId: this.options.hostId, threadId: this.options.threadId };
  }

  private subscribe(listeners: Set<Listener>, listener: Listener): () => void {
    if (this.disposed) return () => {};
    listeners.add(listener);
    this.subscriptionCount += 1;
    // A reader arriving while the last one is still leaving takes over its connection.
    if (this.subscriptionCount === 1 && this.options.connect && !this.disconnect) {
      const generation = ++this.subscriptionGeneration;
      this.disconnect = this.options.connect(async (event) => {
        if (generation === this.subscriptionGeneration) this.applyEvent(event);
      });
      this.disconnect.setHistoryViewport?.(this.viewports.getBoundaries());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      listeners.delete(listener);
      this.subscriptionCount -= 1;
      if (this.subscriptionCount > 0) return;
      // Readers that leave and arrive in one render commit, in whatever order React runs their
      // effects, hand the connection over instead of closing it and reading the transcript again.
      queueMicrotask(() => {
        if (this.subscriptionCount > 0 || this.disposed) return;
        this.subscriptionGeneration += 1;
        this.disconnect?.();
        this.disconnect = null;
        this.viewports.clear();
        this.clear();
        this.options.onIdle?.();
      });
    };
  }

  subscribeStructure = (listener: Listener): (() => void) =>
    this.subscribe(this.structureListeners, listener);

  subscribeGeneratedImages = (listener: Listener): (() => void) =>
    this.subscribe(this.generatedImageListeners, listener);

  readGeneratedImages = (): readonly CodexTranscriptGeneratedImage[] => this.generatedImages;

  subscribeTurn = (entityKey: string, listener: Listener): (() => void) => {
    const listeners = this.turnListeners.get(entityKey) ?? new Set<Listener>();
    this.turnListeners.set(entityKey, listeners);
    const release = this.subscribe(listeners, listener);
    return () => {
      release();
      if (listeners.size === 0 && this.turnListeners.get(entityKey) === listeners)
        this.turnListeners.delete(entityKey);
    };
  };

  subscribeItem = (entityKey: string, itemId: string, listener: Listener): (() => void) => {
    const address = codexTranscriptItemAddress(entityKey, itemId);
    const listeners = this.itemListeners.get(address) ?? new Set<Listener>();
    this.itemListeners.set(address, listeners);
    const release = this.subscribe(listeners, listener);
    return () => {
      release();
      if (listeners.size === 0 && this.itemListeners.get(address) === listeners)
        this.itemListeners.delete(address);
    };
  };

  subscribeRealtimeItem = (itemId: string, listener: Listener): (() => void) => {
    const listeners = this.realtimeListeners.get(itemId) ?? new Set<Listener>();
    this.realtimeListeners.set(itemId, listeners);
    const release = this.subscribe(listeners, listener);
    return () => {
      release();
      if (listeners.size === 0 && this.realtimeListeners.get(itemId) === listeners)
        this.realtimeListeners.delete(itemId);
    };
  };
  readRealtimeItem = (itemId: string): CodexTranscriptRealtimeItem | null =>
    this.realtimeItems.get(itemId) ?? null;

  readStructure = (): CodexTranscriptStructure | null => this.structure;
  readTurnVersion = (entityKey: string): number => this.turnVersions.get(entityKey) ?? 0;
  readTurnDetails = (entityKey: string) => this.turns.get(entityKey)?.details ?? null;
  readItemSlots = (entityKey: string): CodexTranscriptItemSlots | null =>
    this.turns.get(entityKey)?.itemSlots ?? null;
  readItem = (entityKey: string, itemId: string): CodexCanonicalItem | null =>
    this.items.get(codexTranscriptItemAddress(entityKey, itemId)) ?? null;
  readOpeningUserMessageId = (entityKey: string): string | null | undefined =>
    this.openingUserMessageIds.get(entityKey);

  readLatestSteeringItem = (entityKey: string): CodexCanonicalItem | null => {
    const itemId = this.structureRows.get(entityKey)?.latestSteeringItemId;
    return itemId ? this.readItem(entityKey, itemId) : null;
  };

  setHistoryViewport(
    viewer: symbol,
    boundary: CodexHistoryViewportBoundary | null | undefined,
  ): void {
    if (this.disposed) return;
    this.viewports.set(viewer, boundary);
  }

  /** Sparse raw materialization preserves the original index, including absent slots. */
  readCanonicalTurn(entityKey: string): CodexCanonicalTurnState | null {
    const cached = this.canonicalTurns.get(entityKey);
    if (cached) return cached;
    const turn = this.turns.get(entityKey);
    if (!turn) return null;
    const row = this.structureRows.get(entityKey)?.row;
    const previous = row?.value === turn ? this.runningProjections.get(entityKey) : undefined;
    const items = previous ? previous.canonical.items.slice(0, previous.unchanged) : [];
    items.length = turn.itemSlots.length;
    if (previous && row) {
      for (let index = previous.unchanged; index < items.length; index++) {
        const itemId = row.itemIds[index];
        const item = itemId === undefined ? null : this.readItem(entityKey, itemId);
        if (item) items[index] = item;
      }
    } else {
      for (const { index, itemId } of turn.itemSlots.entries) {
        const item = this.readItem(entityKey, itemId);
        if (item) items[index] = item;
      }
    }
    const value = { ...turn.details, items };
    this.canonicalTurns.set(entityKey, value);
    return value;
  }

  /** Bind a render read to the subscribed revision; stale revisions never expose a newer Turn. */
  readTurnAtVersion(
    entityKey: string,
    expectedVersion: number,
    slice?: CodexTranscriptTurnSlice,
  ): CodexConversationTurn | null {
    if (this.readTurnVersion(entityKey) !== expectedVersion) return null;
    return slice ? this.readTurnSlice(entityKey, slice) : this.readTurn(entityKey);
  }

  /** A placement query binds selected raw addresses to their published topology revision. */
  readTurnMetadataAtVersion(
    entityKey: string,
    expectedVersion: number,
    itemIds?: readonly string[],
  ): CodexTranscriptTurnMetadataSnapshot | null {
    if (this.readTurnVersion(entityKey) !== expectedVersion) return null;
    const details = this.readTurnDetails(entityKey);
    if (!details) return null;
    const addresses =
      itemIds ?? this.readItemSlots(entityKey)?.entries.map(({ itemId }) => itemId) ?? [];
    return {
      details,
      items: addresses.flatMap((itemId) => {
        const item = this.readItem(entityKey, itemId);
        return item ? [item] : [];
      }),
      latestSteeringItem: this.readLatestSteeringItem(entityKey),
    };
  }

  /** A mounted text leaf projects only its addressed raw item, regardless of Turn size. */
  readProjectedItem(
    entityKey: string,
    itemId: string,
    displayItemId: string,
    presentationStatus?: CodexCanonicalTurnState["status"],
  ): CodexConversationItem | null {
    const address = codexTranscriptItemAddress(entityKey, itemId);
    if (
      presentationStatus !== undefined &&
      presentationStatus !== this.readTurnDetails(entityKey)?.status
    ) {
      const variants =
        this.projectedItemsByStatus.get(address) ??
        new Map<CodexCanonicalTurnState["status"], readonly CodexConversationItem[]>();
      let entries = variants.get(presentationStatus);
      if (!entries) {
        const item = this.readItem(entityKey, itemId);
        if (!item) return null;
        const projected = this.projectItem(entityKey, item, presentationStatus);
        if (!projected) return null;
        entries = projected;
        variants.set(presentationStatus, entries);
        this.projectedItemsByStatus.set(address, variants);
      }
      return entries.find((entry) => entry.itemId === displayItemId) ?? null;
    }
    let entries = this.projectedItems.get(address);
    if (!entries) {
      const item = this.readItem(entityKey, itemId);
      if (!item) return null;
      const projected = this.projectItem(entityKey, item);
      if (!projected) return null;
      entries = projected;
      this.projectedItems.set(address, entries);
    }
    return entries.find((entry) => entry.itemId === displayItemId) ?? null;
  }

  private projectItem(
    entityKey: string,
    item: CodexCanonicalItem,
    presentationStatus?: CodexCanonicalTurnState["status"],
  ): readonly CodexConversationItem[] | null {
    const details = this.readTurnDetails(entityKey);
    if (!details) return null;
    return projectCodexCanonicalTurnItemViews({
      threadId: this.options.threadId,
      turnId: details.turnId,
      items: [item],
      observedAtMs: details.turnStartedAtMs ?? 0,
      turnStatus: presentationStatus ?? details.status,
      commandExecutionStartedAtMsById: details.commandExecutionStartedAtMsById,
      lifecycleStatusByItemId: details.lifecycleStatusByItemId,
      interruptedCommandExecutionItemIds: details.interruptedCommandExecutionItemIds,
      isBackgroundSubagentsEnabled: true,
    }).map((view, sequence) => projectCodexItemViewToTranscriptEntry(view, "live", sequence));
  }

  /** Full reads are explicit (row construction, search, export), never a text-subscription snapshot. */
  readTurn(entityKey: string): CodexConversationTurn | null {
    const cached = this.materializedTurns.get(entityKey);
    if (cached) return cached;
    const canonical = this.readCanonicalTurn(entityKey);
    if (!canonical) return null;
    const value = this.materializeTurn(entityKey, canonical, { includeInput: true });
    this.materializedTurns.set(entityKey, value);
    return value;
  }

  /** Timeline fragments borrow only addressed items; canonical sparse slots stay untouched. */
  readTurnSlice(entityKey: string, slice: CodexTranscriptTurnSlice): CodexConversationTurn | null {
    const details = this.readTurnDetails(entityKey);
    if (!details) return null;
    const items = slice.itemIds.flatMap((itemId) => {
      const item = this.readItem(entityKey, itemId);
      return item ? [item] : [];
    });
    const lastWorkItemId = this.lastWorkItemIds.get(entityKey) ?? null;
    const openingUserMessageId = this.openingUserMessageIds.get(entityKey);
    const slices =
      this.turnSlices.get(entityKey) ?? new WeakMap<CodexTranscriptTurnSlice, CachedTurnSlice>();
    const cached = slices.get(slice);
    if (
      cached?.details === details &&
      cached.lastWorkItemId === lastWorkItemId &&
      cached.openingUserMessageId === openingUserMessageId &&
      cached.items.length === items.length &&
      cached.items.every((item, index) => item === items[index])
    )
      return cached.value;
    const work = slice.work;
    const isVoice = work?.presentation === "voice-work";
    const isActiveVoice = isVoice && work.state === "active";
    const canonical: CodexCanonicalTurnState = {
      ...details,
      items: items.filter(
        (item) =>
          (!isVoice || item.type !== "subAgentActivity") &&
          (!isActiveVoice || item.type !== "agentMessage"),
      ),
      status: slice.presentationStatus ?? details.status,
      ...(work ? { params: { ...details.params, input: [], clientUserMessageId: null } } : {}),
      ...(slice.includeTurnExtras
        ? {}
        : {
            diff: null,
            error: null,
            hookRuns: undefined,
            safetyBuffering: undefined,
            durationMs: null,
            completedAtMs: null,
            firstTurnWorkItemStartedAtMs: null,
            finalAssistantStartedAtMs: null,
            assistantResponseWorkDurationMs: null,
          }),
      ...(work
        ? {
            turnStartedAtMs: work.startedAtMs,
            completedAtMs: work.completedAtMs,
            durationMs:
              work.startedAtMs !== null && work.completedAtMs !== null
                ? Math.max(work.completedAtMs - work.startedAtMs, 0)
                : null,
            firstTurnWorkItemStartedAtMs: isActiveVoice ? null : work.startedAtMs,
            finalAssistantStartedAtMs: isVoice
              ? work.completedAtMs
              : details.finalAssistantStartedAtMs,
            assistantResponseWorkDurationMs: isVoice
              ? work.startedAtMs !== null && work.completedAtMs !== null
                ? Math.max(0, work.completedAtMs - work.startedAtMs)
                : null
              : details.assistantResponseWorkDurationMs,
          }
        : {}),
    };
    const value = this.materializeTurn(entityKey, canonical, {
      includeInput: slice.includeInput,
      lastNonUserWorkItemId: lastWorkItemId,
      openingUserMessageId: openingUserMessageId ?? null,
      preserveServerUserMessages: slice.preserveServerUserMessages,
      isBackgroundSubagentsEnabled: !isVoice,
    });
    slices.set(slice, {
      details,
      items,
      lastWorkItemId,
      openingUserMessageId,
      value,
    });
    this.turnSlices.set(entityKey, slices);
    return value;
  }

  private materializeTurn(
    entityKey: string,
    canonical: CodexCanonicalTurnState,
    options: Pick<
      ProjectCodexCanonicalTurnViewsInput,
      "lastNonUserWorkItemId" | "openingUserMessageId" | "preserveServerUserMessages"
    > & { readonly includeInput: boolean; readonly isBackgroundSubagentsEnabled?: boolean },
  ): CodexConversationTurn {
    const turnKey = canonical.entityKey ?? canonical.turnId ?? entityKey;
    const whole = this.canonicalTurns.get(entityKey) === canonical;
    const previous = whole ? this.runningProjections.get(entityKey) : null;
    const tail = previous && projectRunningTail(this.options.threadId, previous, canonical);
    const items =
      tail?.items ??
      projectCodexCanonicalTurnViews({
        threadId: this.options.threadId,
        turn: canonical,
        turnKey,
        observedAtMs: canonical.turnStartedAtMs ?? 0,
        isBackgroundSubagentsEnabled: options.isBackgroundSubagentsEnabled ?? true,
        lastNonUserWorkItemId: options.lastNonUserWorkItemId,
        openingUserMessageId: options.openingUserMessageId,
        preserveServerUserMessages: options.preserveServerUserMessages,
      })
        .filter((view) => options.includeInput || view.itemId !== `${turnKey}:input`)
        .map((view, sequence) => projectCodexItemViewToTranscriptEntry(view, "live", sequence));
    if (whole && canonical.status === "inProgress")
      this.runningProjections.set(entityKey, {
        canonical,
        items,
        unchanged: canonical.items.length,
      });
    // Hidden assistant prefixes have no leaf subscriber. Reuse the row's actual projection so
    // their first visible content can wake the row without parsing ordinary stream text twice.
    const assistantViews = new Map<string, CodexConversationItem[]>();
    for (let i = tail?.viewStart ?? 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.rawItemType !== "agentMessage" || !item.rawItemId) continue;
      const views = assistantViews.get(item.rawItemId) ?? [];
      views.push(item);
      assistantViews.set(item.rawItemId, views);
    }
    for (let i = tail?.rawStart ?? 0; i < canonical.items.length; i++) {
      const item = canonical.items[i];
      if (item?.type !== "agentMessage") continue;
      const address = codexTranscriptItemAddress(entityKey, item.id);
      if (
        !this.projectedItems.has(address) &&
        canonical.status === this.readTurnDetails(entityKey)?.status
      )
        this.projectedItems.set(address, assistantViews.get(item.id) ?? []);
    }
    return {
      threadId: this.options.threadId,
      entityKey,
      turnId: canonical.turnId,
      clientUserMessageId: options.includeInput
        ? (canonical.params.clientUserMessageId ?? null)
        : null,
      status: canonical.status,
      errorMessage: canonical.error?.message,
      diff: canonical.diff ?? undefined,
      itemIds: canonical.items.map((item) => item.id),
      items,
      turnStartedAtMs: canonical.turnStartedAtMs,
      ...(canonical.runtimeModelSelection
        ? { runtimeModelSelection: canonical.runtimeModelSelection }
        : {}),
      firstTurnWorkItemStartedAtMs: canonical.firstTurnWorkItemStartedAtMs ?? null,
      finalAssistantStartedAtMs: canonical.finalAssistantStartedAtMs,
      assistantResponseWorkDurationMs: canonical.assistantResponseWorkDurationMs,
      assistantMessageStartedAtMsById: canonical.assistantMessageStartedAtMsById,
      commandExecutionStartedAtMsById: canonical.commandExecutionStartedAtMsById,
      interruptedCommandExecutionItemIds: canonical.interruptedCommandExecutionItemIds
        ? [...canonical.interruptedCommandExecutionItemIds]
        : undefined,
      hookRuns: canonical.hookRuns ? [...canonical.hookRuns] : undefined,
      safetyBuffering: canonical.safetyBuffering
        ? {
            ...canonical.safetyBuffering,
            reasons: [...canonical.safetyBuffering.reasons],
            useCases: [...canonical.safetyBuffering.useCases],
          }
        : undefined,
      startedAt: canonical.turnStartedAtMs,
      completedAt: canonical.completedAtMs ?? null,
      durationMs: canonical.durationMs,
    };
  }

  applyEvent(event: CodexTranscriptEvent): void {
    if (this.disposed) return;
    if (event.type === "reset-start") {
      this.staged = {
        ...transcriptMetadata(event.value),
        turnsByKey: {},
        itemsByKey: {},
        realtimeItems: {},
      };
      return;
    }
    if (event.type === "reset-part") {
      if (!this.staged) throw new Error("Transcript reset part has no staging owner");
      Object.assign(this.staged.turnsByKey, event.turnsByKey);
      Object.assign(this.staged.itemsByKey, event.itemsByKey);
      Object.assign(this.staged.realtimeItems, event.realtimeItems);
      return;
    }
    if (event.type === "reset-commit") {
      if (!this.staged) throw new Error("Transcript reset commit has no staging owner");
      const value = this.staged;
      this.staged = null;
      this.installReset(value);
      return;
    }
    if (event.type === "reset") {
      this.staged = null;
      this.installReset(event.value);
      return;
    }
    if (this.staged) throw new Error("Transcript changes arrived during a staged reset");
    this.applyChanges(event.changes);
  }

  private installReset(snapshot: CodexTranscriptSnapshot | null): void {
    if (snapshot) {
      if (new Set(snapshot.turnEntityKeys).size !== snapshot.turnEntityKeys.length)
        throw new Error("Duplicate transcript Turn address");
      for (const entityKey of snapshot.turnEntityKeys) {
        const turn = snapshot.turnsByKey[entityKey];
        if (!turn) throw new Error("Transcript reset has no Turn details");
        validateSlots(turn.itemSlots);
        for (const { itemId } of turn.itemSlots.entries) {
          const item = snapshot.itemsByKey[codexTranscriptItemAddress(entityKey, itemId)];
          if (!item || item.id !== itemId)
            throw new Error("Transcript reset has no addressed item");
        }
      }
    }
    const oldTurnKeys = [...this.turnListeners.keys()];
    const oldItemKeys = [...this.itemListeners.keys()];
    const oldRealtimeKeys = [...this.realtimeListeners.keys()];
    const oldVersions = new Map(
      oldTurnKeys.map((entityKey) => [entityKey, this.readTurnVersion(entityKey)]),
    );
    this.clear();
    for (const entityKey of oldTurnKeys)
      this.turnVersions.set(entityKey, (oldVersions.get(entityKey) ?? 0) + 1);
    if (snapshot) {
      this.metadata = transcriptMetadata(snapshot);
      this.turns = new Map(Object.entries(snapshot.turnsByKey));
      this.items = new Map(Object.entries(snapshot.itemsByKey));
      this.realtimeItems = new Map(Object.entries(snapshot.realtimeItems));
      for (const [entityKey, turn] of this.turns) {
        this.itemSlotIndices.set(
          entityKey,
          new Map(turn.itemSlots.entries.map(({ itemId, index }) => [itemId, index])),
        );
        for (const { itemId } of turn.itemSlots.entries)
          this.indexGeneratedImage(entityKey, itemId);
      }
      this.publishGeneratedImages();
      this.rebuildStructure();
    }
    this.notify(this.structureListeners);
    this.notify(this.generatedImageListeners);
    for (const key of oldTurnKeys) this.notify(this.turnListeners.get(key));
    for (const key of oldItemKeys) this.notify(this.itemListeners.get(key));
    for (const key of oldRealtimeKeys) this.notify(this.realtimeListeners.get(key));
  }

  private applyChanges(changes: readonly CodexTranscriptChange[]): void {
    if (!this.metadata) throw new Error("Transcript changes require an installed reset");
    const metadata = this.metadata;
    let nextMetadata = metadata;
    const previousRealtime = new Map<string, CodexTranscriptRealtimeItem | undefined>();
    const previousTurns = new Map<string, CodexTranscriptTurn | undefined>();
    const previousItems = new Map<string, CodexCanonicalItem | undefined>();
    const changedItemEntities = new Map<string, string>();
    const imageContextTurns = new Set<string>();
    const replacementSlots = new Set<string>();
    const appendedSlots = new Map<string, CodexTranscriptItemSlots["entries"]>();
    const prependedSlots = new Map<string, CodexTranscriptItemSlots["entries"]>();
    const changedTurns = new Set<string>();
    const changedProjectionContext = new Set<string>();
    const changedItems = new Set<string>();
    const changedRealtime = new Set<string>();
    const projectedUpdates = new Map<string, readonly CodexConversationItem[]>();
    let structureChanged = false;
    const rememberTurn = (key: string) => {
      if (!previousTurns.has(key)) previousTurns.set(key, this.turns.get(key));
    };
    const rememberItem = (key: string, entityKey: string) => {
      changedItemEntities.set(key, entityKey);
      if (!previousItems.has(key)) previousItems.set(key, this.items.get(key));
      changedItems.add(key);
    };
    try {
      for (const change of changes) {
        if (
          "key" in change &&
          (change.key.hostId !== this.options.hostId ||
            change.key.threadId !== this.options.threadId)
        )
          throw new Error("Transcript update belongs to a different conversation");
        if (change.type === "structure") {
          nextMetadata = {
            ...nextMetadata,
            timeline: change.timeline,
            turnEntityKeys: change.turnEntityKeys,
          };
          structureChanged = true;
          continue;
        }
        if (change.type === "history") {
          nextMetadata = {
            ...nextMetadata,
            resumeState: change.resumeState,
            historyComplete: change.historyComplete,
          };
          structureChanged = true;
          continue;
        }
        if (change.type === "item-timeline") {
          nextMetadata = { ...nextMetadata, itemTimeline: change.value };
          structureChanged = true;
          continue;
        }
        if (change.type === "item-timeline-prepend") {
          if (!nextMetadata.itemTimeline)
            throw new Error("Transcript timeline prepend has no timeline");
          nextMetadata = {
            ...nextMetadata,
            itemTimeline: {
              entries: [...change.entries, ...nextMetadata.itemTimeline.entries],
              activeRealtimeSessionAtPageStart: change.activeRealtimeSessionAtPageStart,
            },
          };
          structureChanged = true;
          continue;
        }
        if (change.type === "item-timeline-entry") {
          const timeline: CodexTranscriptMetadata["itemTimeline"] = nextMetadata.itemTimeline;
          if (!timeline || change.index < 0 || change.index > timeline.entries.length)
            throw new Error("Transcript timeline entry is out of order");
          const entries: Array<
            NonNullable<CodexTranscriptMetadata["itemTimeline"]>["entries"][number]
          > = [...timeline.entries];
          entries[change.index] = change.entry;
          nextMetadata = { ...nextMetadata, itemTimeline: { ...timeline, entries } };
          structureChanged = true;
          continue;
        }
        if (change.type === "realtime-item" || change.type === "realtime-text") {
          const previous = this.realtimeItems.get(change.itemId);
          if (!previousRealtime.has(change.itemId)) previousRealtime.set(change.itemId, previous);
          changedRealtime.add(change.itemId);
          if (change.type === "realtime-item") {
            if (change.value) this.realtimeItems.set(change.itemId, change.value);
            else this.realtimeItems.delete(change.itemId);
            continue;
          }
          if (previous?.item.type !== "transcriptSegment")
            throw new Error("Transcript realtime text has no segment");
          this.realtimeItems.set(change.itemId, {
            ...previous,
            item: { ...previous.item, text: previous.item.text + change.delta },
          });
          continue;
        }
        const entityKey = change.key.entityKey;
        rememberTurn(entityKey);
        if (change.type === "remove-turn") {
          imageContextTurns.add(entityKey);
          const turn = this.turns.get(entityKey);
          for (const { itemId } of turn?.itemSlots.entries ?? []) {
            const address = codexTranscriptItemAddress(entityKey, itemId);
            rememberItem(address, entityKey);
            this.items.delete(address);
          }
          this.turns.delete(entityKey);
          this.structureRows.delete(entityKey);
          changedTurns.add(entityKey);
          structureChanged = true;
          continue;
        }
        if (change.type === "turn") {
          const previous = this.turns.get(entityKey);
          if (!previous) replacementSlots.add(entityKey);
          const previousDetails = previous?.details;
          if (
            previousDetails?.turnId !== change.details.turnId ||
            previousDetails?.turnStartedAtMs !== change.details.turnStartedAtMs
          )
            imageContextTurns.add(entityKey);
          if (
            !previousDetails ||
            previousDetails.turnId !== change.details.turnId ||
            previousDetails.turnStartedAtMs !== change.details.turnStartedAtMs ||
            previousDetails.status !== change.details.status ||
            !areStructurallyEqual(
              previousDetails.commandExecutionStartedAtMsById,
              change.details.commandExecutionStartedAtMsById,
            ) ||
            !areStructurallyEqual(
              previousDetails.lifecycleStatusByItemId,
              change.details.lifecycleStatusByItemId,
            ) ||
            !areStructurallyEqual(
              previousDetails.interruptedCommandExecutionItemIds,
              change.details.interruptedCommandExecutionItemIds,
            )
          )
            changedProjectionContext.add(entityKey);
          this.turns.set(entityKey, {
            details: change.details,
            hasSubagentActivity: change.hasSubagentActivity,
            itemSlots: previous?.itemSlots ?? EMPTY_SLOTS,
          });
          changedTurns.add(entityKey);
          structureChanged = true;
          continue;
        }
        const turn = this.turns.get(entityKey);
        if (!turn) throw new Error("Transcript item update has no Turn");
        if (
          change.type === "item-slots" ||
          change.type === "item-slots-append" ||
          change.type === "item-slots-prepend"
        ) {
          if (change.type === "item-slots") {
            imageContextTurns.add(entityKey);
            replacementSlots.add(entityKey);
          } else {
            const admitted = change.type === "item-slots-prepend" ? prependedSlots : appendedSlots;
            admitted.set(entityKey, [...(admitted.get(entityKey) ?? []), ...change.entries]);
          }
          const slots =
            change.type === "item-slots"
              ? change.slots
              : change.type === "item-slots-prepend"
                ? {
                    length: change.length,
                    entries: [
                      ...change.entries,
                      ...turn.itemSlots.entries.map((entry) => ({
                        ...entry,
                        index: entry.index + change.length - change.previousLength,
                      })),
                    ],
                  }
                : {
                    length: change.length,
                    entries: [...turn.itemSlots.entries, ...change.entries],
                  };
          if (
            change.type === "item-slots-append" &&
            (change.previousLength !== turn.itemSlots.length ||
              change.length < change.previousLength ||
              change.entries.some(({ index }) => index < change.previousLength))
          )
            throw new Error("Transcript slot append is out of order");
          if (
            change.type === "item-slots-prepend" &&
            (change.previousLength !== turn.itemSlots.length ||
              change.length < change.previousLength ||
              change.entries.some(({ index }) => index >= change.length - change.previousLength))
          )
            throw new Error("Transcript slot prepend is out of order");
          // The installed prefix is valid, and append indices cannot overlap it. A batch
          // that also moved or replaced slots has no committed index for that prefix yet.
          if (
            change.type === "item-slots-append" &&
            !replacementSlots.has(entityKey) &&
            !prependedSlots.has(entityKey)
          ) {
            validateSlots(
              { length: change.length, entries: appendedSlots.get(entityKey)! },
              this.itemSlotIndices.get(entityKey),
            );
          } else validateSlots(slots);
          this.turns.set(entityKey, { ...turn, itemSlots: slots });
          changedTurns.add(entityKey);
          structureChanged = true;
          continue;
        }
        const address = codexTranscriptItemAddress(entityKey, change.key.itemId);
        const previous = this.items.get(address);
        const next =
          change.type === "item"
            ? change.value
            : previous
              ? applyCodexTranscriptTextChange(previous, change)
              : null;
        if (!next && change.type !== "item") throw new Error("Transcript text update has no item");
        // Appends start past the old prefix. Reorders and prepends drop it at commit.
        const projected = this.runningProjections.get(entityKey);
        if (projected) {
          const index = this.itemSlotIndices.get(entityKey)?.get(change.key.itemId);
          if (index !== undefined) projected.unchanged = Math.min(projected.unchanged, index);
        }
        rememberItem(address, entityKey);
        if (next) this.items.set(address, next);
        else this.items.delete(address);
        let previousAssistantVisible: boolean | undefined;
        let nextAssistantVisible: boolean | undefined;
        if (
          previous?.type === "agentMessage" &&
          next?.type === "agentMessage" &&
          this.turnListeners.get(entityKey)?.size &&
          !changedTurns.has(entityKey)
        ) {
          const previousViews =
            projectedUpdates.get(address) ??
            this.projectedItems.get(address) ??
            this.projectItem(entityKey, previous);
          const nextViews = this.projectItem(entityKey, next);
          previousAssistantVisible = previousViews?.some((view) => !!view.markdownText?.trim());
          nextAssistantVisible = nextViews?.some((view) => !!view.markdownText?.trim());
          if (nextViews) projectedUpdates.set(address, nextViews);
        }
        const settledHeartbeatChanged =
          turn.details.status === "completed" &&
          previous?.type === "agentMessage" &&
          next?.type === "agentMessage" &&
          !areStructurallyEqual(
            parseAutomationHeartbeatReply(previous.text),
            parseAutomationHeartbeatReply(next.text),
          );
        if (
          settledHeartbeatChanged ||
          (change.type === "item" && (!next || !isTextOnlyReplacement(previous, next))) ||
          itemShape(previous, previousAssistantVisible) !== itemShape(next, nextAssistantVisible)
        ) {
          changedTurns.add(entityKey);
          structureChanged = true;
        }
      }
    } catch (error) {
      this.metadata = metadata;
      for (const [key, value] of previousRealtime) {
        if (value) this.realtimeItems.set(key, value);
        else this.realtimeItems.delete(key);
      }
      for (const [key, value] of previousTurns) {
        if (value) this.turns.set(key, value);
        else this.turns.delete(key);
      }
      for (const [key, value] of previousItems) {
        if (value) this.items.set(key, value);
        else this.items.delete(key);
      }
      throw error;
    }
    this.metadata = nextMetadata;
    for (const entityKey of previousTurns.keys()) {
      if (!this.turns.has(entityKey)) this.itemSlotIndices.delete(entityKey);
    }
    for (const entityKey of replacementSlots) {
      const slots = this.turns.get(entityKey)?.itemSlots;
      if (slots)
        this.itemSlotIndices.set(
          entityKey,
          new Map(slots.entries.map(({ itemId, index }) => [itemId, index])),
        );
    }
    for (const [entityKey, entries] of appendedSlots) {
      if (replacementSlots.has(entityKey) || !this.turns.has(entityKey)) continue;
      const indices = this.itemSlotIndices.get(entityKey) ?? new Map<string, number>();
      for (const { itemId, index } of entries) indices.set(itemId, index);
      this.itemSlotIndices.set(entityKey, indices);
    }
    for (const [entityKey] of prependedSlots) {
      if (replacementSlots.has(entityKey)) continue;
      const slots = this.turns.get(entityKey)?.itemSlots;
      if (slots)
        this.itemSlotIndices.set(
          entityKey,
          new Map(slots.entries.map(({ itemId, index }) => [itemId, index])),
        );
    }
    let imagesChanged = false;
    for (const [address, entityKey] of changedItemEntities) {
      const before = previousItems.get(address);
      const after = this.items.get(address);
      if (before?.type !== "imageGeneration" && after?.type !== "imageGeneration") continue;
      imagesChanged = this.indexGeneratedImage(entityKey, after?.id ?? before!.id) || imagesChanged;
    }
    for (const [entityKey, entries] of appendedSlots) {
      if (replacementSlots.has(entityKey)) continue;
      for (const { itemId } of entries) {
        const item = this.items.get(codexTranscriptItemAddress(entityKey, itemId));
        if (item?.type === "imageGeneration")
          imagesChanged = this.indexGeneratedImage(entityKey, itemId) || imagesChanged;
      }
    }
    for (const [entityKey, entries] of prependedSlots) {
      if (replacementSlots.has(entityKey)) continue;
      for (const image of [...this.generatedImageIndex.values()])
        if (image.entityKey === entityKey)
          imagesChanged = this.indexGeneratedImage(entityKey, image.item.id) || imagesChanged;
      for (const { itemId } of entries) {
        const item = this.items.get(codexTranscriptItemAddress(entityKey, itemId));
        if (item?.type === "imageGeneration")
          imagesChanged = this.indexGeneratedImage(entityKey, itemId) || imagesChanged;
      }
    }
    if (imageContextTurns.size > 0) {
      for (const image of [...this.generatedImageIndex.values()]) {
        if (!imageContextTurns.has(image.entityKey)) continue;
        imagesChanged = this.indexGeneratedImage(image.entityKey, image.item.id) || imagesChanged;
      }
      // A newly admitted slot can refer to an image received earlier in the same reset lifetime.
      for (const entityKey of imageContextTurns) {
        const previousSlots = previousTurns.get(entityKey)?.itemSlots;
        const slots = this.turns.get(entityKey)?.itemSlots;
        if (previousSlots === slots) continue;
        for (const { itemId } of slots?.entries ?? []) {
          const item = this.items.get(codexTranscriptItemAddress(entityKey, itemId));
          if (item?.type === "imageGeneration")
            imagesChanged = this.indexGeneratedImage(entityKey, itemId) || imagesChanged;
        }
      }
    }
    if (imagesChanged || metadata.turnEntityKeys !== nextMetadata.turnEntityKeys) {
      if (this.publishGeneratedImages()) this.notify(this.generatedImageListeners);
    }
    for (const entityKey of previousTurns.keys()) {
      if (
        this.turns.get(entityKey)?.details.status !== "inProgress" ||
        replacementSlots.has(entityKey) ||
        prependedSlots.has(entityKey)
      )
        this.runningProjections.delete(entityKey);
      this.canonicalTurns.delete(entityKey);
      this.materializedTurns.delete(entityKey);
    }
    for (const address of changedItems) {
      this.projectedItems.delete(address);
      this.projectedItemsByStatus.delete(address);
    }
    for (const [address, views] of projectedUpdates) this.projectedItems.set(address, views);
    for (const entityKey of changedTurns) {
      this.turnVersions.set(entityKey, this.readTurnVersion(entityKey) + 1);
      if (!this.turns.has(entityKey)) {
        this.turnSlices.delete(entityKey);
        this.lastWorkItemIds.delete(entityKey);
        this.openingUserMessageIds.delete(entityKey);
      }
      if (!changedProjectionContext.has(entityKey)) continue;
      for (const { itemId } of this.turns.get(entityKey)?.itemSlots.entries ?? []) {
        const address = codexTranscriptItemAddress(entityKey, itemId);
        this.projectedItems.delete(address);
        this.projectedItemsByStatus.delete(address);
        changedItems.add(address);
      }
    }
    if (structureChanged) {
      // Slot receipts prove existing bodies are unchanged. Recompute flags
      // from admitted addresses and cached metadata, not the resident Turn.
      const admitted = new Map([...appendedSlots, ...prependedSlots]);
      for (const entityKey of replacementSlots) admitted.delete(entityKey);
      for (const [address, entityKey] of changedItemEntities)
        if (previousItems.get(address) !== undefined) admitted.delete(entityKey);
      this.rebuildStructure(admitted);
      this.notify(this.structureListeners, "structure");
    }
    for (const entityKey of changedTurns) this.notify(this.turnListeners.get(entityKey), "turn");
    for (const address of changedItems) this.notify(this.itemListeners.get(address), "item");
    for (const key of changedRealtime) this.notify(this.realtimeListeners.get(key), "item");
  }

  private indexGeneratedImage(entityKey: string, itemId: string): boolean {
    const address = codexTranscriptItemAddress(entityKey, itemId);
    const previous = this.generatedImageIndex.get(address);
    const item = this.items.get(address);
    const turn = this.turns.get(entityKey);
    const itemIndex = this.itemSlotIndices.get(entityKey)?.get(itemId);
    if (item?.type !== "imageGeneration" || !turn || itemIndex === undefined)
      return this.generatedImageIndex.delete(address);
    const turnId = turn.details.turnId;
    const turnStartedAtMs = turn.details.turnStartedAtMs ?? null;
    if (
      previous?.item === item &&
      previous.itemIndex === itemIndex &&
      previous.turnId === turnId &&
      previous.turnStartedAtMs === turnStartedAtMs
    )
      return false;
    this.generatedImageIndex.set(address, {
      entityKey,
      item,
      itemIndex,
      turnId,
      turnStartedAtMs,
    });
    return true;
  }

  /** Only image changes and their native order rebuild this bounded aggregate. Text deltas never scan it. */
  private publishGeneratedImages(): boolean {
    const turnOrder = new Map(
      this.metadata?.turnEntityKeys.map((key, index) => [key, index]) ?? [],
    );
    const next = [...this.generatedImageIndex.values()]
      .filter((image) => turnOrder.has(image.entityKey))
      .sort(
        (left, right) =>
          turnOrder.get(left.entityKey)! - turnOrder.get(right.entityKey)! ||
          left.itemIndex - right.itemIndex,
      );
    if (
      next.length === this.generatedImages.length &&
      next.every((image, index) => image === this.generatedImages[index])
    )
      return false;
    this.generatedImages = next.length ? Object.freeze(next) : EMPTY_GENERATED_IMAGES;
    return true;
  }

  private rebuildStructure(
    admitted?: ReadonlyMap<string, CodexTranscriptItemSlots["entries"]>,
  ): void {
    if (!this.metadata) {
      this.structure = null;
      return;
    }
    const turns = this.metadata.turnEntityKeys.flatMap((entityKey) => {
      const value = this.turns.get(entityKey);
      if (!value) return [];
      const version = this.readTurnVersion(entityKey);
      const cached = this.structureRows.get(entityKey);
      if (cached?.version === version && cached.row.value === value) return [cached.row];
      const itemIds = Array<string | undefined>(value.itemSlots.length);
      const newSlots = cached ? admitted?.get(entityKey) : undefined;
      let hasUserMessage =
        value.details.params.input.length > 0 ||
        (newSlots !== undefined && cached?.row.hasUserMessage === true);
      const userMessageIdentities =
        newSlots === undefined ? [] : [...(cached?.row.userMessageIdentities ?? [])];
      let hasAssistantMessage = newSlots !== undefined && cached?.row.hasAssistantMessage === true;
      let hasMcpApp = newSlots !== undefined && cached?.row.hasMcpApp === true;
      let continuesTurnId = newSlots === undefined ? undefined : cached?.row.continuesTurnId;
      let isStartupPrewarm = value.details.params.input.some(
        (input) => input.type === "text" && isCodexStartupToolPrewarmText(input.text),
      );
      isStartupPrewarm ||= newSlots !== undefined && cached?.row.isStartupPrewarm === true;
      let lastWorkItemId =
        newSlots === undefined ? null : (this.lastWorkItemIds.get(entityKey) ?? null);
      let lastWorkItemIndex =
        lastWorkItemId === null
          ? -1
          : (this.itemSlotIndices.get(entityKey)?.get(lastWorkItemId) ?? -1);
      let latestSteeringItemId =
        newSlots === undefined ? null : (cached?.latestSteeringItemId ?? null);
      let latestSteeringItemIndex =
        latestSteeringItemId === null
          ? -1
          : (this.itemSlotIndices.get(entityKey)?.get(latestSteeringItemId) ?? -1);
      const rawItems =
        newSlots === undefined ? Array<CodexCanonicalItem>(value.itemSlots.length) : [];
      for (const { index, itemId } of value.itemSlots.entries) itemIds[index] = itemId;
      for (const { index, itemId } of newSlots ?? value.itemSlots.entries) {
        const item = this.readItem(entityKey, itemId);
        if (item) {
          if (newSlots === undefined) rawItems[index] = item;
          else rawItems.push(item);
        }
        if (item?.type === "steeringUserMessage" && index > latestSteeringItemIndex) {
          latestSteeringItemId = item.id;
          latestSteeringItemIndex = index;
        }
        if (item && index > lastWorkItemIndex && isCodexCanonicalWorkItem(item)) {
          lastWorkItemId = item.id;
          lastWorkItemIndex = index;
        }
        if (item?.type === "userMessage" && item.clientId)
          userMessageIdentities.push({
            clientId: item.clientId,
            accepted: value.details.turnId !== null,
          });
        if (item?.type === "steeringUserMessage" && item.clientUserMessageId)
          userMessageIdentities.push({
            clientId: item.clientUserMessageId,
            accepted: item.status !== "pending",
          });
        hasUserMessage ||= item?.type === "userMessage";
        hasAssistantMessage ||= item?.type === "agentMessage";
        if (item?.type === "todo-list") continuesTurnId ??= item.continuesTurnId;
        hasMcpApp ||=
          item?.type === "mcpToolCall" &&
          (item.mcpAppResourceUri != null || item.mcpAppUi?.resourceUri != null);
        isStartupPrewarm ||=
          item?.type === "userMessage" &&
          item.content.some(
            (content) => content.type === "text" && isCodexStartupToolPrewarmText(content.text),
          );
      }
      const quietHeartbeat = projectCanonicalQuietHeartbeat(value.details, itemIds, (id) =>
        this.readItem(entityKey, id),
      );
      const row = {
        entityKey,
        ...(quietHeartbeat ? { quietHeartbeat } : {}),
        ...(continuesTurnId === undefined ? {} : { continuesTurnId }),
        value,
        itemIds,
        hasUserMessage,
        userMessageIdentities,
        hasAssistantMessage,
        hasMcpApp,
        isStartupPrewarm,
      };
      this.structureRows.set(entityKey, { version, row, latestSteeringItemId });
      this.lastWorkItemIds.set(entityKey, lastWorkItemId);
      const openingId = value.details.itemsPagination?.openingUserMessageId;
      const cachedOpening =
        newSlots === undefined ? undefined : this.openingUserMessageIds.get(entityKey);
      const admittedOpening = resolveCodexCanonicalTurnOpeningUserMessageId({
        ...value.details,
        items: rawItems,
      });
      const openingChanged =
        cached?.row.value.details.params.clientUserMessageId !==
        value.details.params.clientUserMessageId;
      this.openingUserMessageIds.set(
        entityKey,
        openingId !== undefined
          ? openingId
          : ((openingChanged
              ? (admittedOpening ?? cachedOpening)
              : (cachedOpening ?? admittedOpening)) ??
              (value.details.itemsPagination?.hasLoadedOldest === false ? undefined : null)),
      );
      return [row];
    });
    this.structure = {
      ...this.metadata,
      turns,
      continuedTurnIds: new Set(turns.flatMap(({ continuesTurnId }) => continuesTurnId ?? [])),
    };
  }

  /** A delivery may touch an address several times before its Run settles. Wake it once. */
  batch(apply: () => void): void {
    if (this.pendingNotifications) return apply();
    const pending = new Map<Set<Listener>, NotificationScope | undefined>();
    this.pendingNotifications = pending;
    try {
      apply();
    } finally {
      this.pendingNotifications = null;
      for (const [listeners, changed] of pending) this.notify(listeners, changed);
    }
  }

  private notify(listeners: Set<Listener> | undefined, changed?: NotificationScope): void {
    if (!listeners?.size) return;
    if (this.pendingNotifications) {
      this.pendingNotifications.set(listeners, changed);
      return;
    }
    if (changed) this.options.onNotified?.(changed);
    for (const listener of listeners) listener();
  }

  private clear(): void {
    this.metadata = null;
    this.turns.clear();
    this.items.clear();
    this.itemSlotIndices.clear();
    this.generatedImageIndex.clear();
    this.generatedImages = EMPTY_GENERATED_IMAGES;
    this.realtimeItems.clear();
    this.staged = null;
    this.structure = null;
    this.runningProjections.clear();
    this.canonicalTurns.clear();
    this.materializedTurns.clear();
    this.projectedItems.clear();
    this.projectedItemsByStatus.clear();
    this.turnSlices.clear();
    this.lastWorkItemIds.clear();
    this.openingUserMessageIds.clear();
    this.structureRows.clear();
    this.turnVersions.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disconnect?.();
    this.disconnect = null;
    this.viewports.clear();
    this.clear();
    this.notify(this.structureListeners);
    this.notify(this.generatedImageListeners);
    for (const listeners of this.turnListeners.values()) this.notify(listeners);
    for (const listeners of this.itemListeners.values()) this.notify(listeners);
    for (const listeners of this.realtimeListeners.values()) this.notify(listeners);
    this.structureListeners.clear();
    this.generatedImageListeners.clear();
    this.turnListeners.clear();
    this.itemListeners.clear();
    this.realtimeListeners.clear();
    this.turnVersions.clear();
  }
}
