import {
  createSteerTurnInactiveError,
  isSteerTurnInactiveError,
  normalizeSteerTurnError,
} from "../codex-steer-errors";
import type { CodexTurnPresentationTicket } from "../schemas/agent-runtime-api";
import type { Draft } from "immer";
import type {
  QueuedSubmission,
  TurnStartParams,
  TurnSteerParams,
  TurnSteerResponse,
} from "@nodex/codex-app-server-protocol/v2";
import type {
  CodexCanonicalConversationState,
  CodexCanonicalSteeringRestoreMessage,
  CodexCanonicalSteeringUserMessageItem,
  CodexCanonicalTurnState,
} from "./codex-conversation-state";
import {
  clearCodexUnconfirmedTurnSubmission,
  recordCodexUnconfirmedTurnSubmission,
  type CodexTurnDelivery,
} from "./codex-turn-delivery";
import { conversationTurnDraft, residentConversationTurnEntries } from "./codex-turn-mutation";
import { latestConversationTurn } from "./codex-turn-selectors";
import { buildCodexSteeringCompareKey } from "./codex-steering-compare";

export type CanonicalSteerNativeRequest =
  | { method: "turn/steer"; params: TurnSteerParams }
  | { method: "turn/start"; params: TurnStartParams };
export interface CanonicalOwnerSteerClient {
  read(): CodexCanonicalConversationState | null;
  update(recipe: (state: Draft<CodexCanonicalConversationState>) => void): void;
  subscribe(callback: () => void): Disposable;
  onDispose(callback: () => void): Disposable;
  createId(): string;
  sendNative(
    request: CanonicalSteerNativeRequest,
    options: { timeoutMs: number; onOutcomeUnknown(delivery: CodexTurnDelivery): void },
  ): Promise<TurnSteerResponse>;
  outcomeUnknown(error: unknown): CodexTurnDelivery | null;
  mismatchTurnId(error: unknown): string | null;
  /** Serialize a fallback start with other starts. A steer never holds this lane. */
  admitFallback?<T>(start: (onAdmitted?: () => void) => Promise<T>): Promise<T>;
  readonly isLocalHost: boolean;
  emitSteered(): void;
}
export interface CanonicalOwnerSteerInput {
  readonly conversationId: string;
  readonly input: TurnSteerParams["input"];
  readonly restoreMessage: CodexCanonicalSteeringRestoreMessage;
  readonly attachments?: readonly unknown[];
  readonly clientUserMessageId: string;
  readonly expectedTurnId?: string;
  readonly expectedOpeningMessageId?: string;
  readonly freshTurnFallback?: { readonly presentationTicket?: CodexTurnPresentationTicket };
  readonly serverQueuedSubmission?: QueuedSubmission;
  readonly additionalContext?: TurnSteerParams["additionalContext"];
  readonly serviceTier?: TurnStartParams["serviceTier"];
  readonly toolOutput?: TurnStartParams["toolOutput"];
  readonly onMessageAdded?: () => Promise<void>;
}
const activeTurnEntry = (state: CodexCanonicalConversationState | null) => {
  const turn = latestConversationTurn(state);
  return turn
    ? residentConversationTurnEntries(state).findLast((entry) => entry.turn === turn)
    : undefined;
};
export const CODEX_STEER_TURN_BIND_TIMEOUT_MS = 30_000;
export const CODEX_STEER_PEER_TIMEOUT_MS = 75_000;

export const nativeSteerTurnId = (turnId: string) =>
  /^(.*)-berry-display-\d+$/.exec(turnId)?.[1] ?? turnId;
/** Wait for canonical observation, including when the opening send is still being prepared. */
export function waitForCodexSteerObservation<T>(
  client: Pick<CanonicalOwnerSteerClient, "subscribe" | "onDispose">,
  read: () => T | null | undefined,
  deadline: number,
  timeoutError: () => Error = () => new CodexSteerOpeningNotSentError(),
): Promise<T> {
  return new Promise((resolve, reject) => {
    let subscription: Disposable | undefined;
    let disposal: Disposable | undefined;
    let settled = false;
    const finish = (error: Error | null, turn?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscription?.[Symbol.dispose]();
      disposal?.[Symbol.dispose]();
      if (error) reject(error);
      else resolve(turn!);
    };
    const timer = setTimeout(
      () => {
        check();
        finish(timeoutError());
      },
      Math.max(0, deadline - Date.now()),
    );
    const check = () => {
      if (settled) return;
      try {
        const turn = read();
        if (turn) finish(null, turn);
      } catch (cause) {
        finish(
          cause instanceof Error ? cause : new Error("Conversation is unavailable", { cause }),
        );
      }
    };
    disposal = client.onDispose(() => finish(new Error("Conversation manager disposed")));
    if (settled) {
      disposal[Symbol.dispose]();
      return;
    }
    subscription = client.subscribe(check);
    if (settled) subscription[Symbol.dispose]();
    else check();
  });
}
const openingNotSent = "The opening message for this steer was not sent";
export class CodexSteerOpeningNotSentError extends Error {
  constructor() {
    super(openingNotSent);
  }
}
export class CodexSteerStoppedError extends Error {
  constructor() {
    super("The reply was stopped before this message was sent");
  }
}
export function isCodexSteerStopped(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes("The reply was stopped before this message was sent") ||
      error.message.includes("The target reply was stopped"))
  );
}
export function isCodexSteerOpeningNotSent(error: unknown): boolean {
  return error instanceof Error && error.message.includes(openingNotSent);
}

const MAX_STEER_ADMISSIONS = 4;
const CODEX_STEER_SUCCESSOR_OBSERVATION_MS = 2_000;

const replyChanged = () => new Error("The active reply changed before this message could be sent");

function sameWireTurn(left: string, right: string): boolean {
  return nativeSteerTurnId(left) === nativeSteerTurnId(right);
}

/** After a definite miss, re-admit the same message against the current canonical reply. */
export async function runCanonicalOwnerSteer(
  client: CanonicalOwnerSteerClient,
  input: CanonicalOwnerSteerInput,
  startFreshTurn?: (
    onAdmitted: (() => void) | undefined,
    beforeStart: () => void,
  ) => Promise<TurnSteerResponse>,
): Promise<TurnSteerResponse> {
  const deadline = Date.now() + CODEX_STEER_TURN_BIND_TIMEOUT_MS;
  const inactive = () => createSteerTurnInactiveError(input.conversationId);
  const missed = new Set<string>();
  let reportedActive: { turnId: string; observeUntil: number } | null = null;
  let sawOpening = false;
  let openingBound = false;
  let messageAdded = false;
  let projected = false;
  let unknownRequestId: CodexTurnDelivery["requestId"] | null = null;
  const item: CodexCanonicalSteeringUserMessageItem = {
    type: "steeringUserMessage",
    id: client.createId(),
    status: "pending",
    targetTurnId: null,
    targetTurnStartedAtMs: null,
    serverUserMessageId: null,
    clientUserMessageId: input.clientUserMessageId,
    input: input.input,
    ...(input.serverQueuedSubmission
      ? { serverQueuedSubmission: structuredClone(input.serverQueuedSubmission) }
      : {}),
    attachments: [...(input.attachments ?? [])],
    restoreMessage: input.restoreMessage,
    compareKey: buildCodexSteeringCompareKey(
      input.input,
      input.restoreMessage.context.commentAttachments,
    ),
  };
  const matchesMessage = (candidate: CodexCanonicalSteeringUserMessageItem) =>
    candidate.clientUserMessageId === input.clientUserMessageId;
  const place = (turn: CodexCanonicalTurnState | null) => {
    if (input.toolOutput != null || (!turn && !projected)) return;
    projected = turn !== null;
    client.update((draft) => {
      const active = turn?.turnId
        ? residentConversationTurnEntries(draft).findLast(
            (entry) => entry.turn.turnId === turn.turnId,
          )
        : turn
          ? activeTurnEntry(draft)
          : undefined;
      const target = active ? conversationTurnDraft(draft, active.address) : undefined;
      let pending: Draft<CodexCanonicalSteeringUserMessageItem> | undefined;
      for (const entry of residentConversationTurnEntries(draft)) {
        const current = conversationTurnDraft(draft, entry.address)!;
        const existing = current.items.findIndex(
          (candidate) => candidate.type === "steeringUserMessage" && matchesMessage(candidate),
        );
        if (existing < 0) continue;
        const candidate = current.items[existing];
        if (candidate?.type !== "steeringUserMessage") continue;
        pending = candidate;
        if (current !== target) current.items.splice(existing, 1);
      }
      if (!target || !turn) return;
      if (!pending) pending = { ...item } as Draft<CodexCanonicalSteeringUserMessageItem>;
      pending.targetTurnId = turn.turnId;
      pending.targetTurnStartedAtMs = turn.turnStartedAtMs;
      if (!target.items.includes(pending)) target.items.push(pending);
    });
  };
  const recordUnknown = (delivery: CodexTurnDelivery) =>
    client.update((draft) => {
      unknownRequestId = delivery.requestId;
      recordCodexUnconfirmedTurnSubmission(draft, delivery, input.clientUserMessageId);
    });
  const clearUnknown = () =>
    client.update((draft) => {
      clearCodexUnconfirmedTurnSubmission(draft, unknownRequestId);
    });

  type Destination = { type: "steer"; turn: CodexCanonicalTurnState } | { type: "start" };
  const resolve = (): Destination | null => {
    const state = client.read();
    if (state?.unconfirmedTurnSubmissions?.length)
      throw new Error("An earlier turn submission is not yet confirmed");
    const current = latestConversationTurn(state);
    const entries = residentConversationTurnEntries(state);
    const submitted =
      input.expectedTurnId !== undefined || input.expectedOpeningMessageId !== undefined
        ? entries.findLast(
            ({ turn }) =>
              (turn.turnId !== null &&
                input.expectedTurnId !== undefined &&
                sameWireTurn(turn.turnId, input.expectedTurnId)) ||
              (input.expectedOpeningMessageId !== undefined &&
                turn.params.clientUserMessageId === input.expectedOpeningMessageId),
          )?.turn
        : current;
    if (submitted?.stopRequested) throw new CodexSteerStoppedError();
    if (input.expectedTurnId === undefined && input.expectedOpeningMessageId !== undefined) {
      if (!submitted) {
        if (sawOpening && !openingBound) throw new CodexSteerOpeningNotSentError();
        if (!openingBound) return null;
      }
      if (submitted) {
        if (submitted.turnId === null && submitted.status !== "inProgress")
          throw new CodexSteerOpeningNotSentError();
        sawOpening = true;
        openingBound ||= submitted.turnId !== null;
      }
    }
    if (reportedActive !== null) {
      const { turnId } = reportedActive;
      const successor = entries.findLast(
        ({ turn }) => turn.turnId !== null && sameWireTurn(turn.turnId, turnId),
      )?.turn;
      // A native mismatch is newer evidence than the transcript's old active Turn.
      if (!successor) return null;
      if (successor.stopRequested) throw new CodexSteerStoppedError();
      if (successor.status === "inProgress") return { type: "steer", turn: successor };
      reportedActive = null;
    }
    if (current?.stopRequested) throw new CodexSteerStoppedError();
    const active =
      current?.status === "inProgress" &&
      (current.turnId === null || !missed.has(nativeSteerTurnId(current.turnId)))
        ? current
        : null;
    if (active && (active === submitted || (startFreshTurn && active.turnId !== null)))
      return { type: "steer", turn: active };
    if (startFreshTurn) return { type: "start" };
    throw inactive();
  };
  const observeDestination = (read: () => Destination | null) =>
    waitForCodexSteerObservation(
      client,
      read,
      reportedActive?.observeUntil ?? deadline,
      reportedActive ? replyChanged : undefined,
    );
  const send = (expectedTurnId: string) => {
    const metadata = {
      ...input.restoreMessage.responsesapiClientMetadata,
      workspace_kind: client.read()?.workspaceKind ?? "project",
    };
    const context =
      input.additionalContext === undefined ? {} : { additionalContext: input.additionalContext };
    const request: CanonicalSteerNativeRequest =
      input.toolOutput == null
        ? {
            method: "turn/steer",
            params: {
              threadId: input.conversationId,
              input: input.input,
              expectedTurnId,
              clientUserMessageId: input.clientUserMessageId,
              ...context,
              responsesapiClientMetadata: metadata,
            },
          }
        : {
            method: "turn/start",
            params: {
              threadId: input.conversationId,
              input: [],
              toolOutput: input.toolOutput,
              ...context,
              responsesapiClientMetadata: metadata,
            },
          };
    return client.sendNative(request, { timeoutMs: 30_000, onOutcomeUnknown: recordUnknown });
  };

  try {
    for (let attempt = 0; attempt < MAX_STEER_ADMISSIONS; attempt += 1) {
      const destination = resolve() ?? (await observeDestination(resolve));
      if (destination.type === "start") {
        const start = async (onAdmitted?: () => void) => {
          if (resolve()?.type !== "start") return null;
          let redirected = false;
          try {
            const result = await startFreshTurn!(onAdmitted, () => {
              if (resolve()?.type !== "start") {
                redirected = true;
                throw replyChanged();
              }
              place(null);
            });
            place(null);
            return result;
          } catch (error) {
            if (redirected) return null;
            throw error;
          }
        };
        const result = await (client.admitFallback ? client.admitFallback(start) : start());
        if (result) return result;
        continue;
      }

      place(destination.turn);
      if (!messageAdded) {
        messageAdded = true;
        await input.onMessageAdded?.();
      }
      const bound = () => {
        const current = resolve();
        return current?.type === "steer" && current.turn.turnId === null ? null : current;
      };
      const current = bound() ?? (await observeDestination(bound));
      if (current.type !== "steer" || current.turn.turnId === null) continue;
      const reread = resolve();
      const turnId = current.turn.turnId;
      if (reread?.type !== "steer" || reread.turn.turnId !== turnId) continue;
      place(reread.turn);
      const verify = () => {
        const target = resolve();
        return target?.type === "steer" && target.turn.turnId === turnId;
      };
      if (!verify()) continue;

      let result: TurnSteerResponse;
      try {
        try {
          result = await send(turnId);
        } catch (error) {
          if (client.outcomeUnknown(error)) throw error;
          const alias = client.mismatchTurnId(error);
          if (alias === null || alias === turnId || nativeSteerTurnId(turnId) !== alias)
            throw error;
          if (!verify()) continue;
          result = await send(alias);
        }
      } catch (error) {
        if (client.outcomeUnknown(error)) throw error;
        const mismatch = client.mismatchTurnId(error);
        const normalized = normalizeSteerTurnError(error, input.conversationId);
        if (!mismatch && !isSteerTurnInactiveError(normalized)) throw normalized;
        if (!startFreshTurn) throw inactive();
        missed.add(nativeSteerTurnId(turnId));
        reportedActive =
          mismatch && !sameWireTurn(turnId, mismatch)
            ? {
                turnId: mismatch,
                observeUntil: Math.min(deadline, Date.now() + CODEX_STEER_SUCCESSOR_OBSERVATION_MS),
              }
            : null;
        continue;
      }
      if (client.isLocalHost)
        client.update((draft) => {
          for (const entry of residentConversationTurnEntries(draft)) {
            const pending = conversationTurnDraft(draft, entry.address)?.items.find(
              (candidate) => candidate.type === "steeringUserMessage" && matchesMessage(candidate),
            );
            if (pending?.type === "steeringUserMessage") pending.status = "accepted";
          }
        });
      client.emitSteered();
      clearUnknown();
      return result;
    }
    throw replyChanged();
  } catch (error) {
    const delivery = client.outcomeUnknown(error);
    if (delivery) recordUnknown(delivery);
    else {
      clearUnknown();
      place(null);
    }
    throw error;
  }
}
