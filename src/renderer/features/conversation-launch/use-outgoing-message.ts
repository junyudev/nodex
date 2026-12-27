import { useCallback, useEffect, useSyncExternalStore } from "react";

import type { CodexConversationTurn } from "../../lib/types";
import type { CodexTranscriptStructure } from "../local-conversation/normalized-transcript-read-owner";
import {
  hasDurableCanonicalOutgoingMessage,
  QUEUE_VISIBILITY_DELAY_MS,
  projectOutgoingMessageTurns,
  selectOutgoingFollowUps,
  selectOutgoingMessage,
  outgoingMessageOwner,
  type OutgoingMessagePresentationTarget,
  type OutgoingMessage,
} from "./outgoing-message-owner";

export function useOutgoingMessagesSnapshot() {
  return useSyncExternalStore(
    outgoingMessageOwner.subscribe,
    outgoingMessageOwner.getSnapshot,
    outgoingMessageOwner.getSnapshot,
  );
}

/** Read the clock when rows arrive as well as when a young row reaches its visibility time. */
export function useQueueVisibilityCutoff(
  queuedFollowUps: readonly { createdAtMs: number; pause?: { kind: string } | null }[],
): number {
  const readQueueCutoff = useCallback(() => {
    const cutoff = Date.now() - QUEUE_VISIBILITY_DELAY_MS;
    return queuedFollowUps.reduce(
      (latest, row) => (row.createdAtMs <= cutoff ? Math.max(latest, row.createdAtMs) : latest),
      -Infinity,
    );
  }, [queuedFollowUps]);
  const subscribeQueueVisibility = useCallback(
    (changed: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => {
        const now = Date.now();
        const next = queuedFollowUps.reduce((earliest, row) => {
          const visibleAt = row.createdAtMs + QUEUE_VISIBILITY_DELAY_MS;
          return visibleAt <= now || row.pause?.kind === "failed"
            ? earliest
            : Math.min(earliest, visibleAt);
        }, Infinity);
        if (!Number.isFinite(next)) return;
        timer = setTimeout(() => {
          changed();
          schedule();
        }, next - now);
      };
      schedule();
      return () => clearTimeout(timer);
    },
    [queuedFollowUps],
  );
  return useSyncExternalStore(subscribeQueueVisibility, readQueueCutoff);
}

export function useOutgoingMessage(
  target: OutgoingMessagePresentationTarget,
): OutgoingMessage | null {
  const snapshot = useOutgoingMessagesSnapshot();
  return selectOutgoingMessage(snapshot, target);
}

/** Whether a message left its chat instead of arriving in it, so no view waits for it any more. */
export function useOutgoingMessageDismissed(messageId: string | null): boolean {
  const { dismissed } = useOutgoingMessagesSnapshot();
  return messageId !== null && dismissed?.has(messageId) === true;
}

/** Follow-ups whose delivery is still being observed. */
export function useOutgoingFollowUps(threadId: string | null): readonly OutgoingMessage[] {
  return selectOutgoingFollowUps(useOutgoingMessagesSnapshot(), threadId);
}

export function useOutgoingMessageTurns(
  target: OutgoingMessagePresentationTarget,
  canonicalTurns: readonly CodexConversationTurn[],
): {
  readonly submission: OutgoingMessage | null;
  readonly turns: CodexConversationTurn[];
} {
  const snapshot = useOutgoingMessagesSnapshot();
  const submission = selectOutgoingMessage(snapshot, target);
  return {
    submission,
    turns: projectOutgoingMessageTurns(snapshot, target, canonicalTurns),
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
