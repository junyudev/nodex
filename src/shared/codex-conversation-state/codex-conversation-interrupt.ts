import {
  CODEX_STEER_TURN_BIND_TIMEOUT_MS,
  waitForCodexSteerObservation,
  nativeSteerTurnId,
  type CanonicalOwnerSteerClient,
} from "./codex-owner-steer";
import type { Draft } from "immer";
import type { CodexCanonicalConversationState } from "./codex-conversation-state";
import { latestAssignedConversationTurn, latestConversationTurn } from "./codex-turn-selectors";
import { CodexTurnDeliveryError } from "./codex-turn-delivery";
import { conversationTurnDraft, residentConversationTurnEntries } from "./codex-turn-mutation";

export interface CanonicalInterruptClient {
  readonly observe?: Pick<CanonicalOwnerSteerClient, "subscribe" | "onDispose">;
  readonly getConversation: (id: string) => CodexCanonicalConversationState | undefined;
  readonly updateConversation: (
    id: string,
    recipe: (draft: Draft<CodexCanonicalConversationState>) => void,
  ) => void;
  readonly sendInterrupt: (threadId: string, turnId: string) => Promise<unknown>;
  readonly cleanBackgroundTerminals: (id: string) => Promise<unknown>;
  /** Runtime owns the bounded, best-effort REPL cleanup and reports failures itself. */
  readonly killNodeReplExecutions: (sessionId: string, turnId: string) => Promise<void>;
  readonly onAdmitted?: () => void;
  readonly onInterruptStarted: (id: string) => void;
  readonly errorMessage: (error: unknown) => string;
  readonly warn: (error: unknown) => void;
}

export function mutateCanonicalInterruptedTurn(
  state: Draft<CodexCanonicalConversationState>,
  id: string,
): void {
  const overlay = state.turns.findLast(
    (turn) => turn.turnId === id && turn.status === "inProgress",
  );
  if (overlay) {
    overlay.status = "interrupted";
    return;
  }
  const entry = residentConversationTurnEntries(state).findLast(
    ({ turn }) => turn.turnId === id && turn.status === "inProgress",
  );
  if (!entry) return;
  const turn = conversationTurnDraft(state, entry.address);
  if (turn) turn.status = "interrupted";
}

/** Interrupts exactly the observed active turn, respecting expected-turn races and cleanup order. */
export async function interruptCanonicalConversationTurn(
  client: CanonicalInterruptClient,
  id: string,
  expectedTurnId?: string,
  backgroundCleanup = false,
  stopWaitingSteers = backgroundCleanup,
): Promise<string | null> {
  const state = client.getConversation(id);
  const turn = stopWaitingSteers
    ? latestConversationTurn(state)
    : latestAssignedConversationTurn(state);
  const matchesTurnId = (candidate: string | null | undefined, expected: string) =>
    candidate != null && nativeSteerTurnId(candidate) === nativeSteerTurnId(expected);
  if (
    expectedTurnId !== undefined &&
    (!matchesTurnId(turn?.turnId, expectedTurnId) || turn?.status !== "inProgress")
  )
    return null;
  if (turn?.status !== "inProgress") {
    try {
      await client.cleanBackgroundTerminals(id);
    } catch (error) {
      client.warn(error);
    }
    return null;
  }
  const fenceId = stopWaitingSteers ? globalThis.crypto.randomUUID() : undefined;
  const fence = (matches: (candidate: NonNullable<typeof turn>) => boolean) => {
    if (!fenceId) return;
    client.updateConversation(id, (draft) => {
      const entry = residentConversationTurnEntries(draft).findLast(
        ({ turn: candidate }) => candidate.status === "inProgress" && matches(candidate),
      );
      if (!entry) return;
      const target = conversationTurnDraft(draft, entry.address)!;
      if (!target.stopRequested?.includes(fenceId))
        target.stopRequested = [...(target.stopRequested ?? []), fenceId];
    });
  };
  const clearFence = () => {
    if (!fenceId) return;
    client.updateConversation(id, (draft) => {
      for (const entry of residentConversationTurnEntries(draft)) {
        const candidate = conversationTurnDraft(draft, entry.address)!;
        if (!candidate.stopRequested?.includes(fenceId)) continue;
        const remaining = candidate.stopRequested.filter((value) => value !== fenceId);
        candidate.stopRequested = remaining.length ? remaining : undefined;
      }
    });
  };
  const opening = turn.params.clientUserMessageId;
  const originalId = turn.turnId;
  fence((candidate) =>
    originalId === null
      ? candidate.turnId === null && candidate.params.clientUserMessageId === opening
      : matchesTurnId(candidate.turnId, originalId),
  );
  client.onAdmitted?.();
  const turnId =
    originalId ??
    (opening && client.observe
      ? await waitForCodexSteerObservation(
          client.observe,
          () => {
            const latest = latestConversationTurn(client.getConversation(id));
            if (latest?.params.clientUserMessageId !== opening || latest.status !== "inProgress")
              throw new Error("The stopped reply did not start");
            return latest.turnId;
          },
          Date.now() + CODEX_STEER_TURN_BIND_TIMEOUT_MS,
        ).catch(() => null)
      : null);
  if (turnId === null) return null;
  const exactTurnId = expectedTurnId ?? (stopWaitingSteers ? turnId : undefined);
  const threadId = state?.id ?? id;
  const sessionId = state?.sessionId ?? threadId;
  const cleanup: Promise<void>[] = [];
  const kill = (value: string) => {
    if (cleanup.length === 0) client.onInterruptStarted(id);
    cleanup.push(
      (async () => {
        try {
          await client.killNodeReplExecutions(sessionId, value);
        } catch (error) {
          client.warn(error);
        }
      })(),
    );
  };
  const mark = (value: string) =>
    client.updateConversation(id, (draft) => mutateCanonicalInterruptedTurn(draft, value));
  const liftRejectedFence = (error: unknown) => {
    const unknown =
      error instanceof CodexTurnDeliveryError
        ? error.delivery.stage === "outcome-unknown"
        : /timeout|timed out|disconnect|connection.?closed|connection.?reset|disposed/i.test(
            client.errorMessage(error),
          );
    if (!unknown) clearFence();
  };
  if (exactTurnId == null) kill(turnId);
  let interruptedTurnId: string | null = turnId;
  try {
    await client.sendInterrupt(threadId, turnId);
    mark(turnId);
  } catch (error) {
    const message = client.errorMessage(error);
    const actual =
      message.match(/expected active turn id `?[^`\s]+`? but found `?([^`\s]+)`?/)?.[1] ??
      message.match(/ExpectedTurnMismatch\s*\{[^}]*actual:\s*"([^"]+)"/)?.[1];
    if (actual != null) {
      if (exactTurnId != null && !matchesTurnId(actual, exactTurnId)) {
        clearFence();
        interruptedTurnId = null;
        return null;
      }
      interruptedTurnId = actual;
      if (exactTurnId == null) kill(actual);
      fence((candidate) => matchesTurnId(candidate.turnId, actual));
      try {
        await client.sendInterrupt(threadId, actual);
      } catch (retryError) {
        if (client.errorMessage(retryError) !== "no active turn to interrupt") {
          liftRejectedFence(retryError);
          throw retryError;
        }
      }
      mark(actual);
      mark(turnId);
    } else if (message === "no active turn to interrupt") {
      if (exactTurnId != null) {
        clearFence();
        interruptedTurnId = null;
        return null;
      }
      mark(turnId);
    } else {
      liftRejectedFence(error);
      throw error;
    }
  } finally {
    if (exactTurnId != null && interruptedTurnId != null) {
      kill(turnId);
      if (interruptedTurnId !== turnId) kill(interruptedTurnId);
    }
    if (backgroundCleanup) void Promise.all(cleanup);
    else await Promise.all(cleanup);
  }
  return interruptedTurnId;
}
