import { workBuddyAgent } from "../../../../shared/agents/workbuddy";
import type { ComposerChatKey } from "@/lib/composer-draft-intents";
import { captureCodexTurnPresentation } from "@/lib/codex-turn-presentation";
import { getIntl } from "@/lib/i18n";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  useCodexAppServerManagerForConversationId,
  useConversationRuntime,
} from "../local-conversation-store";
import { ReviewDiffPanel } from "@/components/workbench/review-diff-panel";
import type {
  CodexConversationItem,
  CodexConversationSnapshot,
  CodexFileChange,
  CodexFileChangeMap,
} from "@/lib/types";
import { useScopedAtomValue, useSetScopedAtom } from "@/lib/maitai";
import {
  reviewRouteStateAtom,
  prepareReviewOpenAtom,
  type ResolvedTurnDiffReview,
  type ReviewSelectedTurnIdentity,
} from "@/features/review/model/review-view-state";
import {
  areReviewConversationProjectionsEqual,
  createReviewConversationProjectionSelector,
} from "@/features/review/model/review-conversation-projection";
import {
  filterTurnDiffPayload,
  normalizeTurnDiffPatchBatches,
} from "@/features/local-conversation/projection/projectless-output-scope";
import { recordReviewRuntimeEvent } from "@/features/review/testing/review-runtime-probe";
import type { WorkbenchPendingReviewOpen } from "../../../../shared/nodex-app-tools/workbench-reveal";
import { workbenchReviewOpenIntent } from "@/lib/workbench-review-open";
import type { AgentRuntimeSessionTarget } from "../../../../shared/agent-runtime-api";
import { acquireAgentRuntimeConversationOwner } from "../agent-runtime-conversation-owner";
import { createAgentRuntimeConversationRuntime } from "../agent-runtime-conversation-adapter";
import type { ConversationRuntime } from "../conversation-runtime";
import { useExternalSelector } from "@/lib/use-external-store-selector";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { createUuidV7 } from "../../../../shared/uuid-v7";
import type {
  CodexTranscriptReadOwner,
  CodexTranscriptTurnSlice,
} from "../normalized-transcript-read-owner";
import {
  buildCodexTurnDiffFromPatchBatches,
  materializeCodexFileChange,
} from "../../../../shared/codex-file-change";

interface ConnectedReviewDiffPanelProps {
  composerChatKey?: ComposerChatKey | null;
  threadId: string | null;
  projectWorkspacePath?: string | null;
  searchOpenTick: number;
  pendingOpen?: WorkbenchPendingReviewOpen | null;
  onOpenConsumed?: (operationId: string) => void;
  runtimeTarget?: AgentRuntimeSessionTarget & { readonly threadId: string };
}

const emptySubscribe = () => () => {};
const reviewSlices = new WeakMap<CodexTranscriptReadOwner, Map<string, CodexTranscriptTurnSlice>>();
// Each read of the same immutable transcript item must yield the same patch changes, including
// between notification and render. Hydration replaces the map and supplies fresh changes.
const reviewChanges = new WeakMap<CodexFileChangeMap, CodexFileChange[]>();
function reviewItemChanges(item: CodexConversationItem | undefined) {
  const changes = item?.fileChange?.changes;
  if (!changes) return [];
  const existing = reviewChanges.get(changes);
  if (existing) return existing;
  const patches = Object.entries(changes).map(([path, patch]) =>
    materializeCodexFileChange(path, patch),
  );
  reviewChanges.set(changes, patches);
  return patches;
}

interface OmittedFileChange {
  readonly itemId: string;
  readonly version: string;
}

/**
 * Review shows the last Turn that changed files and any Turn chosen for review. Their items read
 * the diffs the timeline withheld; other Turns stay as they are.
 */
function reviewedOmittedFileChanges(
  conversation: CodexConversationSnapshot | null,
  selectedTurnId: string | null,
): readonly OmittedFileChange[] {
  const turns = conversation?.turns ?? [];
  const reviewed = new Set([
    turns.findLast(
      (turn) => turn.diff?.trim() || turn.items.some((item) => item.fileChange?.outputOmitted),
    ),
    selectedTurnId === null ? undefined : turns.find((turn) => turn.turnId === selectedTurnId),
  ]);
  return [...reviewed].flatMap(
    (turn) =>
      turn?.items.flatMap((item) =>
        item.fileChange?.outputOmitted
          ? [
              {
                itemId: item.rawItemId ?? item.itemId,
                version: item.outputVersion ?? String(item.updatedAt),
              },
            ]
          : [],
      ) ?? [],
  );
}

const sameOmittedFileChanges = (
  left: readonly OmittedFileChange[],
  right: readonly OmittedFileChange[],
) =>
  left.length === right.length &&
  left.every(
    (change, index) =>
      change.itemId === right[index]?.itemId && change.version === right[index]?.version,
  );

/** Review borrows only resident keyed Turns; it never requests another history window. */
function readReviewConversation(runtime: ConversationRuntime, threadId: string | null) {
  const conversation = runtime.read(threadId);
  const reader = runtime.transcriptReadOwner?.(threadId);
  if (!conversation || !reader) return conversation;
  const rows = reader.readStructure()?.turns ?? [];
  const slices = reviewSlices.get(reader) ?? new Map<string, CodexTranscriptTurnSlice>();
  reviewSlices.set(reader, slices);
  const keys = new Set(rows.map((row) => row.entityKey));
  for (const key of slices.keys()) if (!keys.has(key)) slices.delete(key);
  const turns = rows.flatMap(({ entityKey }) => {
    const itemIds = (reader.readItemSlots(entityKey)?.entries ?? []).flatMap(({ itemId }) => {
      const item = reader.readItem(entityKey, itemId);
      return item?.type === "fileChange" ||
        (item?.type === "agentMessage" && item.text.includes("::code-comment"))
        ? [itemId]
        : [];
    });
    const previous = slices.get(entityKey);
    const slice =
      previous &&
      previous.itemIds.length === itemIds.length &&
      previous.itemIds.every((id, index) => id === itemIds[index])
        ? previous
        : { itemIds, includeInput: false, includeTurnExtras: true };
    slices.set(entityKey, slice);
    const turn = reader.readTurnSlice(entityKey, slice);
    if (!turn) return [];
    if (turn.diff) return [turn];
    const patches = turn.items.flatMap(reviewItemChanges);
    return patches.length
      ? [
          {
            ...turn,
            diff: buildCodexTurnDiffFromPatchBatches([{ cwd: conversation.cwd, changes: patches }]),
          },
        ]
      : [turn];
  });
  return { ...conversation, turns };
}

function useReviewConversation<T>(
  runtime: ConversationRuntime,
  threadId: string | null,
  selector: (value: CodexConversationSnapshot | null) => T,
  equal: (left: T, right: T) => boolean,
) {
  const subscribe = useCallback(
    (listener: () => void) => {
      const reader = runtime.transcriptReadOwner?.(threadId);
      const turns = new Map<string, () => void>();
      const reconcile = () => {
        const keys = new Set(reader?.readStructure()?.turns.map((turn) => turn.entityKey));
        for (const [key, release] of turns) {
          if (keys.has(key)) continue;
          release();
          turns.delete(key);
        }
        for (const key of keys) {
          if (!turns.has(key) && reader) turns.set(key, reader.subscribeTurn(key, listener));
        }
        listener();
      };
      const releaseRuntime = runtime.subscribe(threadId, reconcile);
      const releaseStructure = reader?.subscribeStructure(reconcile);
      reconcile();
      return () => {
        releaseRuntime();
        releaseStructure?.();
        for (const release of turns.values()) release();
      };
    },
    [runtime, threadId],
  );
  return useExternalSelector(
    subscribe,
    () => selector(readReviewConversation(runtime, threadId)),
    equal,
  );
}

function refreshSelectedTurnDiffTarget(
  selectedTurn: ReviewSelectedTurnIdentity | null,
  conversation: CodexConversationSnapshot | null,
  projectWorkspacePath: string | null,
): ResolvedTurnDiffReview | null {
  if (!selectedTurn || !conversation) return null;

  const turn = conversation.turns.find((candidate) => candidate.turnId === selectedTurn.turnId);
  const item = turn?.items.find(
    (candidate) => (candidate.entryId ?? candidate.itemId) === selectedTurn.entryId,
  );
  const rawItem = item?.rawItem;
  const filePatches = reviewItemChanges(item);
  const fileBatches = filePatches.length ? [{ cwd: conversation.cwd, changes: filePatches }] : [];
  const itemPayload =
    rawItem !== null && typeof rawItem === "object"
      ? filterTurnDiffPayload(
          {
            unifiedDiff:
              typeof (rawItem as { unifiedDiff?: unknown }).unifiedDiff === "string"
                ? (rawItem as { unifiedDiff: string }).unifiedDiff
                : buildCodexTurnDiffFromPatchBatches(fileBatches),
            cwd:
              typeof (rawItem as { cwd?: unknown }).cwd === "string"
                ? (rawItem as { cwd: string }).cwd
                : (conversation.cwd ?? projectWorkspacePath ?? undefined),
            showRevertButton: (rawItem as { showRevertButton?: unknown }).showRevertButton === true,
            patchBatches: normalizeTurnDiffPatchBatches(
              (rawItem as { patchBatches?: unknown }).patchBatches ?? fileBatches,
            ),
          },
          {
            cwd: conversation.cwd ?? projectWorkspacePath,
            projectlessOutputDirectory: conversation.projectlessOutputDirectory,
          },
        )
      : null;
  const derivedTurnPayload =
    selectedTurn.entryId === `turn-diff:${turn?.turnId ?? ""}` && turn
      ? filterTurnDiffPayload(
          {
            unifiedDiff: turn.diff ?? "",
            cwd: conversation.cwd ?? projectWorkspacePath ?? undefined,
            patchBatches: [],
          },
          {
            cwd: conversation.cwd ?? projectWorkspacePath,
            projectlessOutputDirectory: conversation.projectlessOutputDirectory,
          },
        )
      : null;
  const payload = itemPayload ?? derivedTurnPayload;
  if (!payload) return null;

  const cwd = payload.cwd ?? conversation.cwd ?? projectWorkspacePath;

  return {
    threadId: selectedTurn.threadId,
    turnId: selectedTurn.turnId,
    entryId: selectedTurn.entryId,
    patch: payload.unifiedDiff,
    cwd: cwd ?? null,
    showRevertButton: payload.showRevertButton === true,
    patchBatches: payload.patchBatches ?? undefined,
  };
}

function areSelectedTurnDiffTargetsEqual(
  left: ResolvedTurnDiffReview | null,
  right: ResolvedTurnDiffReview | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftPatchBatches = left.patchBatches ?? [];
  const rightPatchBatches = right.patchBatches ?? [];
  const patchBatchesEqual =
    left.patchBatches === right.patchBatches ||
    (leftPatchBatches.length === rightPatchBatches.length &&
      leftPatchBatches.every((batch, index) => {
        const other = rightPatchBatches[index];
        return (
          other !== undefined &&
          batch.cwd === other.cwd &&
          batch.changes.length === other.changes.length &&
          batch.changes.every((change, position) => change === other.changes[position])
        );
      }));
  return (
    left.threadId === right.threadId &&
    left.turnId === right.turnId &&
    left.entryId === right.entryId &&
    left.patch === right.patch &&
    left.cwd === right.cwd &&
    left.showRevertButton === right.showRevertButton &&
    patchBatchesEqual
  );
}

/** Share one set of resident Turn subscriptions for the visible patches and their detail reads. */
function useReviewDiffs(
  runtime: ConversationRuntime,
  transcriptThreadId: string | null,
  selectedTurn: ReviewSelectedTurnIdentity | null,
  projectWorkspacePath: string | null,
) {
  const project = useMemo(() => createReviewConversationProjectionSelector(), []);
  const view = useReviewConversation(
    runtime,
    transcriptThreadId,
    (conversation) => ({
      conversationProjection: project(conversation),
      refreshedSelectedTurnDiff: refreshSelectedTurnDiffTarget(
        selectedTurn,
        conversation,
        projectWorkspacePath,
      ),
      omittedFileChanges: reviewedOmittedFileChanges(conversation, selectedTurn?.turnId ?? null),
    }),
    (left, right) =>
      areReviewConversationProjectionsEqual(
        left.conversationProjection,
        right.conversationProjection,
      ) &&
      areSelectedTurnDiffTargetsEqual(
        left.refreshedSelectedTurnDiff,
        right.refreshedSelectedTurnDiff,
      ) &&
      sameOmittedFileChanges(left.omittedFileChanges, right.omittedFileChanges),
  );
  const { omittedFileChanges } = view;
  // Each version of an item is read once, however often the reviewed Turns update meanwhile.
  const requestedFileChanges = useRef(new Set<string>());
  useEffect(() => {
    const previous = requestedFileChanges.current;
    const next = new Set<string>();
    for (const { itemId, version } of omittedFileChanges) {
      const key = JSON.stringify([transcriptThreadId, itemId, version]);
      next.add(key);
      if (previous.has(key)) continue;
      void runtime.readItemDetail?.(transcriptThreadId, itemId).catch(() => {
        requestedFileChanges.current.delete(key);
      });
    }
    requestedFileChanges.current = next;
  }, [omittedFileChanges, runtime, transcriptThreadId]);
  return view;
}

export function ConnectedReviewDiffPanel({
  composerChatKey,
  threadId,
  projectWorkspacePath,
  searchOpenTick,
  pendingOpen,
  onOpenConsumed,
  runtimeTarget,
}: ConnectedReviewDiffPanelProps) {
  recordReviewRuntimeEvent({ type: "connected-render" });
  const reviewRouteState = useScopedAtomValue(reviewRouteStateAtom);
  const prepareOpen = useSetScopedAtom(prepareReviewOpenAtom);
  const consumeOpen = useEffectEvent((pending: NonNullable<typeof pendingOpen>) => {
    prepareOpen(workbenchReviewOpenIntent(pending));
    onOpenConsumed?.(pending.operationId);
  });
  useEffect(() => {
    if (!pendingOpen || pendingOpen.intent.threadId !== threadId) return;
    consumeOpen(pendingOpen);
  }, [pendingOpen, threadId]);
  const transcriptThreadId = reviewRouteState.transcriptThreadId ?? threadId;
  const targetSessionId = runtimeTarget?.sessionId;
  const targetThreadId = runtimeTarget?.threadId;
  const acquired = useMemo(
    () =>
      targetSessionId && targetThreadId
        ? acquireAgentRuntimeConversationOwner({
            sessionId: targetSessionId,
            threadId: targetThreadId,
          })
        : null,
    [targetSessionId, targetThreadId],
  );
  useEffect(() => acquired?.retain(), [acquired]);
  const readKind = () => {
    const projection = acquired?.owner.getSnapshot().conversation?.snapshot.projection;
    const driver = projection?.providerThreads.find(
      (item) => item.id === projection.thread.activeProviderThreadId,
    )?.driver;
    if (driver === "claudeAgent") return "claude";
    if (driver === "antigravity") return "antigravity";
    if (driver === "opencode") return "opencode";
    if (driver === workBuddyAgent.driver) return driver;
    if (driver === "acpRegistry") return "acp";
    return "codex";
  };
  const kind = useSyncExternalStore(acquired?.owner.subscribe ?? emptySubscribe, readKind);
  const nativeRuntime = useConversationRuntime(transcriptThreadId);
  const runtime = acquired
    ? createAgentRuntimeConversationRuntime(kind, runtimeTarget!, acquired.owner)
    : nativeRuntime;
  const { conversationProjection, refreshedSelectedTurnDiff } = useReviewDiffs(
    runtime,
    transcriptThreadId,
    reviewRouteState.source === "selected-turn" ? reviewRouteState.selectedTurn : null,
    projectWorkspacePath ?? null,
  );
  const manager = useCodexAppServerManagerForConversationId(transcriptThreadId);
  const workbenchOwner = useWorkbenchWindowOwner();
  const startThreadPrompt = useCallback(
    async (targetThreadId: string, prompt: string) => {
      const presentationTicket = await captureCodexTurnPresentation(workbenchOwner, {
        kind: "thread",
        threadId: targetThreadId,
      });
      if (runtimeTarget) {
        if (targetThreadId !== runtimeTarget.threadId)
          throw new Error(
            getIntl().formatMessage({
              id: "conversation.connectedReviewDiffPanel.executionTargetChanged",
              defaultMessage: "The Review execution target changed",
            }),
          );
        return agentRuntimeRuntime.message({
          ...runtimeTarget,
          presentationTicket,
          message: { messageId: createUuidV7(), text: prompt, images: [] },
        });
      }
      return manager.startTurn(targetThreadId, prompt, undefined, presentationTicket);
    },
    [manager, workbenchOwner, runtimeTarget],
  );

  return (
    <ReviewDiffPanel
      composerChatKey={composerChatKey}
      conversationProjection={conversationProjection}
      onStartThreadPrompt={startThreadPrompt}
      threadId={transcriptThreadId}
      projectWorkspacePath={
        runtimeTarget ? conversationProjection.cwd : (projectWorkspacePath ?? null)
      }
      selectedTurnDiff={refreshedSelectedTurnDiff}
      searchOpenTick={searchOpenTick}
    />
  );
}

export const connectedReviewDiffPanelTestHelpers = {
  useReviewDiffs,
  refreshSelectedTurnDiffTarget,
  readReviewConversation,
  reviewedOmittedFileChanges,
};
