import { useIntl } from "@/lib/i18n";
import { readCanonicalClientUserMessageId } from "../conversation-launch/outgoing-message-owner";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useCodexAppServerManagerForConversationId } from "./local-conversation-store";
import { useConversationRuntimeOverride } from "./conversation-runtime";
import type { CodexConversationItem, CodexConversationTurn } from "../../../shared/types";
import { createDelegatedTaskReadQuery } from "./projection/delegated-task-read-query";
import type { ThreadTranscriptBlockModel } from "./thread-stage-types";
import {
  CodexTranscriptReadOwner,
  type CodexTranscriptTurnSlice,
  type CodexTranscriptGeneratedImage,
} from "./normalized-transcript-read-owner";
import {
  resolveThoughtHeading,
  THOUGHT_STATUS_FALLBACK_MESSAGE,
} from "../../../shared/thought-presentation";
import type { ConversationTurnListEntry } from "./selectors";
import { isNormalizedConversationTurnEntry } from "./selectors";
import { isCodexTimelineTurnEntry } from "./projection/normalized-timeline-entries";
import { listsUnfinishedSteps } from "./projection/turn-steps";
import {
  resolveThreadLatestTurnPhase,
  type ThreadLatestTurnPhase,
} from "./view/local-conversation-turn-virtualization";

export const CodexTranscriptReadOwnerContext = createContext<CodexTranscriptReadOwner | null>(null);
export const CodexTranscriptTurnEntityContext = createContext<string | null>(null);
export const CodexTranscriptTurnStatusContext =
  createContext<CodexTranscriptTurnSlice["presentationStatus"]>(undefined);
const subscribeNothing = () => () => {};
const readEmptyStructure = () => null;
const emptyGeneratedImages: readonly CodexTranscriptGeneratedImage[] = Object.freeze([]);
const readEmptyGeneratedImages = () => emptyGeneratedImages;

export function CodexTranscriptReadOwnerProvider({
  conversationId,
  hostId,
  children,
}: {
  readonly conversationId: string | null;
  readonly hostId: string;
  readonly children: ReactNode;
}) {
  const owner = useCodexTranscriptReadOwner(conversationId, hostId);
  return (
    <CodexTranscriptReadOwnerContext.Provider value={owner}>
      {children}
    </CodexTranscriptReadOwnerContext.Provider>
  );
}

export function useCodexTranscriptReadOwner(conversationId: string | null, hostId?: string) {
  const override = useConversationRuntimeOverride();
  const manager = useCodexAppServerManagerForConversationId(conversationId, hostId);
  const subscribe = useCallback(
    (listener: () => void) =>
      override
        ? override.subscribe(conversationId, listener)
        : conversationId
          ? manager.addConversationCallback(conversationId, listener)
          : () => {},
    [conversationId, manager, override],
  );
  const readOwner = useCallback(
    () =>
      override
        ? (override.transcriptReadOwner?.(conversationId) ?? null)
        : conversationId
          ? manager.readTranscriptReadOwner(conversationId)
          : null,
    [conversationId, manager, override],
  );
  return useSyncExternalStore(subscribe, readOwner, readOwner);
}

export function useCodexConversationTranscriptStructure(conversationId: string | null) {
  const owner = useCodexTranscriptReadOwner(conversationId);
  const structure = useSyncExternalStore(
    owner?.subscribeStructure ?? subscribeNothing,
    owner?.readStructure ?? readEmptyStructure,
  );
  return { owner, structure };
}

export function useCodexTranscriptStructure() {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const structure = useSyncExternalStore(
    owner?.subscribeStructure ?? subscribeNothing,
    owner?.readStructure ?? readEmptyStructure,
  );
  return { owner, structure };
}

/** Whether a later Turn goes on with a Turn's steps. Only that later one still shows them. */
export function useAreTurnStepsContinued(turnId: string | null): boolean {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  return useSyncExternalStore(
    owner?.subscribeStructure ?? subscribeNothing,
    () => turnId !== null && owner?.readStructure()?.continuedTurnIds.has(turnId) === true,
  );
}

/** Generated image presentation shares the resident index without subscribing to unrelated transcript text. */
export function useCodexTranscriptGeneratedImages(owner: CodexTranscriptReadOwner | null) {
  return useSyncExternalStore(
    owner?.subscribeGeneratedImages ?? subscribeNothing,
    owner?.readGeneratedImages ?? readEmptyGeneratedImages,
  );
}

/** Placement reads only latest-Turn lifecycle and keyed raw slots; stream text never projects a full Turn. */
export function useCodexTranscriptLatestTurnMetadata(entry: ConversationTurnListEntry | null): {
  readonly isInProgress: boolean;
  /** It runs, or ended with steps that a Wait or a delegated task can still go on with. */
  readonly mayGoOn: boolean;
  readonly phase: ThreadLatestTurnPhase;
  readonly clientUserMessageId: string | null;
  readonly latestSteeringUserMessageKey: string | null;
  readonly latestSteeringItemId: string | null;
} | null {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const entityKey =
    entry && isNormalizedConversationTurnEntry(entry) ? entry.historyEntityKey : null;
  const subscribe = useCallback(
    (listener: () => void) =>
      owner && entityKey ? owner.subscribeTurn(entityKey, listener) : () => {},
    [entityKey, owner],
  );
  const version = useSyncExternalStore(subscribe, () =>
    owner && entityKey ? owner.readTurnVersion(entityKey) : 0,
  );
  return useMemo(() => {
    if (!entry) return null;
    if (!isNormalizedConversationTurnEntry(entry) || !owner || !entityKey) {
      const turn = isNormalizedConversationTurnEntry(entry) ? entry.readTurn() : entry.turn;
      if (!turn) return null;
      const steering = turn.items.findLast(
        (item) => item.rawItemType === "steeringUserMessage" || item.type === "steeringUserMessage",
      );
      return {
        isInProgress: turn.status === "inProgress",
        mayGoOn: turn.status === "inProgress" || listsUnfinishedSteps(turn.items),
        phase: resolveThreadLatestTurnPhase(turn),
        clientUserMessageId: readCanonicalClientUserMessageId(turn),
        latestSteeringUserMessageKey: steering?.rawItemId ?? steering?.itemId ?? null,
        latestSteeringItemId: steering?.rawItemId ?? steering?.itemId ?? null,
      };
    }
    const slice = isCodexTimelineTurnEntry(entry) ? entry.timelineSlice : undefined;
    const metadata = owner.readTurnMetadataAtVersion(entityKey, version, slice?.itemIds);
    if (!metadata) return null;
    const { details, items, latestSteeringItem: steering } = metadata;
    const activeVoice = slice?.work?.presentation === "voice-work" && slice.work.state === "active";
    let commentary = false;
    let phase: ThreadLatestTurnPhase = "idle";
    if (entry.turnStatus === "inProgress") {
      for (const item of items) {
        if (item.type !== "agentMessage" || activeVoice) continue;
        if (item.phase === "commentary") {
          commentary = true;
          continue;
        }
        phase = "final_answer";
        break;
      }
      if (phase === "idle")
        phase =
          activeVoice || commentary || details.firstTurnWorkItemStartedAtMs != null
            ? "prework"
            : details.finalAssistantStartedAtMs == null
              ? "idle"
              : "final_answer";
    }
    return {
      isInProgress: entry.turnStatus === "inProgress",
      // A Turn that ended no longer streams, so reading it whole here repeats no projection.
      mayGoOn:
        entry.turnStatus === "inProgress" ||
        listsUnfinishedSteps(owner.readTurn(entityKey)?.items ?? []),
      phase,
      clientUserMessageId: details.params.clientUserMessageId ?? null,
      latestSteeringUserMessageKey:
        steering?.type === "steeringUserMessage"
          ? (steering.restoreMessage.id ?? steering.id)
          : null,
      latestSteeringItemId: steering?.id ?? null,
    };
  }, [entityKey, entry, owner, version]);
}

/** Raw text is deliberately absent from this snapshot; only row topology wakes the row. */
export function useCodexTranscriptTurn(
  entityKey: string | null,
  fallback: CodexConversationTurn | null,
  slice?: CodexTranscriptTurnSlice,
): CodexConversationTurn | null {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  return useCodexTranscriptTurnFromOwner(owner, entityKey, fallback, slice);
}

export function useCodexTranscriptTurnFromOwner(
  owner: CodexTranscriptReadOwner | null,
  entityKey: string | null,
  fallback: CodexConversationTurn | null,
  slice?: CodexTranscriptTurnSlice,
): CodexConversationTurn | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      owner && entityKey ? owner.subscribeTurn(entityKey, listener) : () => {},
    [entityKey, owner],
  );
  const version = useSyncExternalStore(subscribe, () =>
    owner && entityKey ? owner.readTurnVersion(entityKey) : 0,
  );
  return useMemo(() => {
    if (!owner || !entityKey) return fallback;
    return owner.readTurnAtVersion(entityKey, version, slice);
  }, [entityKey, fallback, owner, slice, version]);
}

/** Canonical text leaves retain their display identity while reading only their raw owner. */
export function useCodexTranscriptBlock(
  block: ThreadTranscriptBlockModel,
): ThreadTranscriptBlockModel {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const entityKey = useContext(CodexTranscriptTurnEntityContext);
  const presentationStatus = useContext(CodexTranscriptTurnStatusContext);
  const itemId =
    block.type === "assistantMessage" ||
    block.type === "reasoning" ||
    block.type === "proposedPlan" ||
    block.type === "exec"
      ? block.entry.rawItemId
      : undefined;
  const subscribe = useCallback(
    (listener: () => void) =>
      owner && entityKey && itemId ? owner.subscribeItem(entityKey, itemId, listener) : () => {},
    [entityKey, itemId, owner],
  );
  const item = useSyncExternalStore(subscribe, () =>
    owner && entityKey && itemId
      ? owner.readProjectedItem(entityKey, itemId, block.entry.itemId, presentationStatus)
      : null,
  );
  if (!item) return block;
  return { ...block, entry: item, status: item.status, updatedAt: item.updatedAt };
}

/** Task state changes replace addressed entries without rebuilding the Turn's structural model. */
export function useCodexTranscriptDelegatedTaskEntries(entries: readonly CodexConversationItem[]) {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const entityKey = useContext(CodexTranscriptTurnEntityContext);
  const presentationStatus = useContext(CodexTranscriptTurnStatusContext);
  const query = useMemo(
    () => createDelegatedTaskReadQuery(owner, entityKey, entries, presentationStatus),
    [entries, entityKey, owner, presentationStatus],
  );
  return useSyncExternalStore(query.subscribe, query.read);
}

/**
 * The thinking status line is a separate keyed consumer from the complete Turn model: the current
 * Thought's latest heading as it streams, otherwise generic Thinking. Thought prose never appears here.
 */
export function CodexTranscriptReasoningSummary({
  item,
  fallback,
}: {
  readonly item: ThreadTranscriptBlockModel | null;
  readonly fallback: string | null;
}) {
  const intl = useIntl();
  const heading = useCodexTranscriptReasoningHeading(item);
  return <>{heading ?? fallback ?? intl.formatMessage(THOUGHT_STATUS_FALLBACK_MESSAGE)}</>;
}

/** The latest heading of a streaming Thought, or `null` until it names one. */
export function useCodexTranscriptReasoningHeading(
  item: ThreadTranscriptBlockModel | null,
): string | null {
  const block = useCodexTranscriptBlock(item ?? EMPTY_REASONING_BLOCK);
  return item ? resolveThoughtHeading(block.entry.markdownText) : null;
}

const EMPTY_REASONING_BLOCK: ThreadTranscriptBlockModel = {
  id: "unbound-reasoning",
  turnId: null,
  createdAt: 0,
  updatedAt: 0,
  searchableText: "",
  type: "reasoning",
  entry: {
    threadId: "",
    turnId: null,
    itemId: "",
    type: "reasoning",
    kind: "reasoning",
    createdAt: 0,
    updatedAt: 0,
  },
};
