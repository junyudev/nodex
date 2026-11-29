import { useEffect, useSyncExternalStore } from "react";

import type { CodexConversationTurn } from "../../lib/types";
import type { CodexTranscriptStructure } from "../local-conversation/normalized-transcript-read-owner";
import {
  hasDurableCanonicalOutgoingMessage,
  projectOutgoingMessageTurns,
  selectOutgoingFollowUps,
  selectOutgoingMessage,
  outgoingMessageOwner,
  buildOutgoingMessagePresentationTurn,
  type OutgoingMessagePresentationTarget,
  type OutgoingMessage,
} from "./outgoing-message-owner";

function useOutgoingMessagesSnapshot() {
  return useSyncExternalStore(
    outgoingMessageOwner.subscribe,
    outgoingMessageOwner.getSnapshot,
    outgoingMessageOwner.getSnapshot,
  );
}

export function useOutgoingMessage(
  target: OutgoingMessagePresentationTarget,
): OutgoingMessage | null {
  const snapshot = useOutgoingMessagesSnapshot();
  return selectOutgoingMessage(snapshot, target);
}

/** The chat's follow-ups still on their way, shown beside its composer until its queue has them. */
export function useOutgoingFollowUps(threadId: string | null): readonly OutgoingMessage[] {
  return selectOutgoingFollowUps(useOutgoingMessagesSnapshot(), threadId);
}

export function useOutgoingMessageTurns(
  target: OutgoingMessagePresentationTarget,
  canonicalTurns: readonly CodexConversationTurn[],
): {
  readonly submission: OutgoingMessage | null;
  readonly turns: CodexConversationTurn[];
  readonly presentationTurn: CodexConversationTurn | null;
} {
  const snapshot = useOutgoingMessagesSnapshot();
  const submission = selectOutgoingMessage(snapshot, target);
  return {
    submission,
    turns: projectOutgoingMessageTurns(snapshot, target, canonicalTurns),
    presentationTurn: submission ? buildOutgoingMessagePresentationTurn(submission) : null,
  };
}

function scheduleAfterStablePresentation(callback: () => void): () => void {
  const usesAnimationFrame = typeof requestAnimationFrame === "function";
  const schedule = usesAnimationFrame
    ? requestAnimationFrame
    : (frameCallback: FrameRequestCallback) =>
        setTimeout(() => frameCallback(performance.now()), 0) as unknown as number;
  const cancel = usesAnimationFrame
    ? cancelAnimationFrame
    : (handle: number) => clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
  let secondFrame: number | null = null;
  const firstFrame = schedule(() => {
    secondFrame = schedule(callback);
  });

  return () => {
    cancel(firstFrame);
    if (secondFrame !== null) cancel(secondFrame);
  };
}

/**
 * Retires the fallback only after the canonical row has survived the final transcript commit.
 * Keeping it across two presentation frames covers route/body remounts without duplicating the
 * row: projection already yields to canonical data whenever that data is present.
 */
export function useAcknowledgeOutgoingMessage(
  target: OutgoingMessagePresentationTarget,
  canonicalTurns: readonly CodexConversationTurn[],
  ready: boolean,
  normalizedTurns?: CodexTranscriptStructure["turns"],
): void {
  const snapshot = useOutgoingMessagesSnapshot();
  const submission = selectOutgoingMessage(snapshot, target);
  const durableCanonicalSubmissionVisible = Boolean(
    submission &&
    hasDurableCanonicalOutgoingMessage(
      canonicalTurns,
      submission.clientUserMessageId,
      normalizedTurns,
    ),
  );
  const launchId = submission?.launchId ?? null;
  useEffect(() => {
    if (!ready || !launchId || !durableCanonicalSubmissionVisible) return;
    return scheduleAfterStablePresentation(() => {
      outgoingMessageOwner.complete(launchId);
    });
  }, [durableCanonicalSubmissionVisible, launchId, ready]);
}
