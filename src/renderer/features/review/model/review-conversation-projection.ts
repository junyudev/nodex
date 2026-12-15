import {
  extractReviewCodeCommentsFromConversation,
  type ReviewCodeComment,
} from "@/lib/review-code-comments";
import type { CodexConversationSnapshot, CodexTurnDiffPatchBatch } from "@/lib/types";
import {
  filterTurnDiffPayload,
  normalizeTurnDiffPatchBatches,
} from "@/features/local-conversation/projection/projectless-output-scope";

export interface ReviewConversationProjection {
  threadId: string | null;
  cwd: string | null;
  lastTurnId: string | null;
  lastTurnEntryId: string | null;
  lastTurnPatch: string;
  lastTurnPatchBatches: CodexTurnDiffPatchBatch[];
  codeComments: ReviewCodeComment[];
  identity: string;
}

function extractLastTurnPatch(
  conversation: CodexConversationSnapshot | null,
): Pick<
  ReviewConversationProjection,
  "lastTurnId" | "lastTurnEntryId" | "lastTurnPatch" | "lastTurnPatchBatches"
> {
  const turns = conversation?.turns ?? [];
  const scope = {
    cwd: conversation?.cwd,
    projectlessOutputDirectory: conversation?.projectlessOutputDirectory,
  };
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex];
    if (!turn) continue;
    for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = turn.items[itemIndex];
      const rawItem = item?.rawItem;
      if (typeof rawItem !== "object" || rawItem === null) continue;

      const unifiedDiff = (rawItem as { unifiedDiff?: unknown }).unifiedDiff;
      const patchBatches = (rawItem as { patchBatches?: unknown }).patchBatches;
      if (typeof unifiedDiff !== "string" && !Array.isArray(patchBatches)) continue;
      const payload = filterTurnDiffPayload(
        {
          unifiedDiff: typeof unifiedDiff === "string" ? unifiedDiff : "",
          cwd:
            typeof (rawItem as { cwd?: unknown }).cwd === "string"
              ? (rawItem as { cwd: string }).cwd
              : (conversation?.cwd ?? undefined),
          showRevertButton: (rawItem as { showRevertButton?: unknown }).showRevertButton === true,
          patchBatches: normalizeTurnDiffPatchBatches(patchBatches),
        },
        scope,
      );
      if (!payload) continue;

      return {
        lastTurnId: turn.turnId,
        lastTurnEntryId: item?.entryId ?? item?.itemId ?? null,
        lastTurnPatch: payload.unifiedDiff,
        lastTurnPatchBatches: payload.patchBatches ?? [],
      };
    }

    if (typeof turn.diff === "string" && turn.diff.trim().length > 0) {
      const payload = filterTurnDiffPayload(
        {
          unifiedDiff: turn.diff,
          cwd: conversation?.cwd ?? undefined,
          patchBatches: [],
        },
        scope,
      );
      if (!payload) continue;
      return {
        lastTurnId: turn.turnId,
        lastTurnEntryId: null,
        lastTurnPatch: payload.unifiedDiff,
        lastTurnPatchBatches: payload.patchBatches ?? [],
      };
    }
  }

  return {
    lastTurnId: null,
    lastTurnEntryId: null,
    lastTurnPatch: "",
    lastTurnPatchBatches: [],
  };
}

export function buildReviewConversationProjection(
  conversation: CodexConversationSnapshot | null,
): ReviewConversationProjection {
  const lastTurn = extractLastTurnPatch(conversation);
  const codeComments = extractReviewCodeCommentsFromConversation(conversation);
  const identity = JSON.stringify([
    conversation?.threadId ?? null,
    conversation?.cwd ?? null,
    conversation?.projectlessOutputDirectory ?? null,
    lastTurn.lastTurnId,
    lastTurn.lastTurnEntryId,
    lastTurn.lastTurnPatch,
    lastTurn.lastTurnPatchBatches,
    codeComments,
  ]);

  return {
    threadId: conversation?.threadId ?? null,
    cwd: conversation?.cwd ?? null,
    ...lastTurn,
    codeComments,
    identity,
  };
}

export function areReviewConversationProjectionsEqual(
  left: ReviewConversationProjection,
  right: ReviewConversationProjection,
): boolean {
  return left.identity === right.identity;
}

function itemMayAffectReviewProjection(item: unknown): boolean {
  if (typeof item !== "object" || item === null) return false;
  const candidate = item as {
    markdownText?: unknown;
    rawItem?: unknown;
  };
  if (
    typeof candidate.markdownText === "string" &&
    candidate.markdownText.includes("::code-comment")
  ) {
    return true;
  }
  if (typeof candidate.rawItem !== "object" || candidate.rawItem === null) {
    return false;
  }
  const rawItem = candidate.rawItem as {
    unifiedDiff?: unknown;
    patchBatches?: unknown;
    text?: unknown;
  };
  return (
    typeof rawItem.unifiedDiff === "string" ||
    Array.isArray(rawItem.patchBatches) ||
    (typeof rawItem.text === "string" && rawItem.text.includes("::code-comment"))
  );
}

function canReuseReviewProjection(input: {
  previousConversation: CodexConversationSnapshot | null;
  conversation: CodexConversationSnapshot | null;
}): boolean {
  const previous = input.previousConversation;
  const current = input.conversation;
  if (!previous || !current) return previous === current;
  if (
    previous.threadId !== current.threadId ||
    previous.cwd !== current.cwd ||
    previous.projectlessOutputDirectory !== current.projectlessOutputDirectory
  ) {
    return false;
  }

  // An older Turn's diff can arrive after a newer, prose-only Turn. Compare every changed
  // resident Turn, while keeping ordinary prose appends out of the Review projection.
  if (current.turns.length < previous.turns.length) return false;
  return current.turns.every((turn, index) => {
    const prior = previous.turns[index];
    if (prior === turn) return true;
    if (!prior) return !turn.diff?.trim() && !turn.items.some(itemMayAffectReviewProjection);
    if (prior.turnId !== turn.turnId || prior.diff !== turn.diff) return false;
    if (prior.items === turn.items) return true;
    const length = Math.max(prior.items.length, turn.items.length);
    for (let itemIndex = 0; itemIndex < length; itemIndex++) {
      const before = prior.items[itemIndex];
      const after = turn.items[itemIndex];
      if (before === after) continue;
      if (itemMayAffectReviewProjection(before) || itemMayAffectReviewProjection(after))
        return false;
    }
    return true;
  });
}

export function createReviewConversationProjectionSelector(): (
  conversation: CodexConversationSnapshot | null,
) => ReviewConversationProjection {
  let previousConversation: CodexConversationSnapshot | null = null;
  let previousProjection = buildReviewConversationProjection(null);

  return (conversation) => {
    if (canReuseReviewProjection({ previousConversation, conversation })) {
      previousConversation = conversation;
      return previousProjection;
    }
    previousConversation = conversation;
    previousProjection = buildReviewConversationProjection(conversation);
    return previousProjection;
  };
}
