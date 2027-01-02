import type {
  CodexConversationItem,
  CodexConversationTurn,
  CodexPromptInput,
  CodexUserAttachment,
} from "../../lib/types";
import type {
  AgentRuntimeOutgoingMessage,
  AgentRuntimeOutgoingSettlement,
  AgentRuntimeSessionTarget,
} from "../../../shared/agent-runtime-api";
import type { HeldMessage } from "../../../shared/mods/messages";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { errorMessage } from "../../lib/error-message";
import type { CodexTranscriptStructure } from "../local-conversation/normalized-transcript-read-owner";
import { markOutgoingMessageEntrance } from "./outgoing-message-entrance";
import { outgoingMessageOutbox, type OutgoingMessageOutbox } from "./outgoing-message-outbox";

export type OutgoingMessagePhase =
  | "accepted"
  | "materializingTarget"
  | "startingThread"
  | "adoptingOwner"
  | "startingTurn"
  | "failed";

export interface OutgoingMessageIdentity {
  readonly launchId: string;
  readonly clientUserMessageId: string;
}

/** What a send carries of its outgoing message: the identity its chat admits it under. */
export interface OutgoingMessageSubmission {
  readonly clientUserMessageId: string;
  /** When the person sent it, in epoch milliseconds. */
  readonly startedAtMs: number;
}

export interface OutgoingMessageHandle extends OutgoingMessageIdentity {
  readonly originProjectId: string | null;
  readonly originSessionId: string;
  readonly acceptedAt: number;
}

export interface OutgoingMessageFailure {
  readonly message: string;
  readonly stage: "materializingTarget" | "startingThread" | "adoptingOwner" | "startingTurn";
  /** The Mods that held it. Its send waits here for the person to decide. */
  readonly held?: HeldMessage;
}

/**
 * A message the person sent that its chat has not shown yet. It stands in the transcript, in the
 * person's own words, from the moment they send until the chat's own row for it appears. A
 * launch also starts the chat it is sent to; any other message goes to a chat that exists.
 */
export interface OutgoingMessage extends OutgoingMessageIdentity {
  /** The message starts a new chat; its target has no Thread until the launch adopts one. */
  readonly launch: boolean;
  /** A follow-up keeps the delivery action selected at submission. */
  readonly followUp: OutgoingFollowUpIntent | null;
  readonly steerTarget: OutgoingSteerTarget | null;
  readonly steerAdmissionStarted?: true;
  readonly queueVisible: boolean;
  readonly queueAdmissionSequence?: number;
  /** While the message is being sent, whether the person can take it back or already asked to. */
  readonly withdrawal?: "available" | "requested" | undefined;
  readonly originProjectId: string | null;
  readonly originSessionId: string;
  readonly targetProjectId: string | null;
  readonly targetSessionId: string;
  readonly threadId: string | null;
  readonly clientThreadId: string | null;
  readonly prompt: string;
  readonly promptInput: CodexPromptInput | undefined;
  readonly phase: OutgoingMessagePhase;
  readonly acceptedAt: number;
  readonly updatedAt: number;
  readonly failure: OutgoingMessageFailure | null;
}

/** The person took the message back before its chat received it. */
export class OutgoingMessageWithdrawnError extends Error {
  constructor(
    /**
     * - `cancelled`: they no longer want it sent.
     * - `editing`: its words go to the chat's composer, beside any draft already there.
     * - `replaced`: they sent something else or dismissed it, so nothing returns.
     */
    readonly outcome: "cancelled" | "editing" | "replaced" = "cancelled",
  ) {
    super("This message was taken back before it was sent");
    this.name = "OutgoingMessageWithdrawnError";
  }
}

/**
 * Hands the message to the process that delivers it. `submit` runs only while the person has not
 * taken the message back, and from then on the message no longer depends on this window.
 */
export type HandOverOutgoingMessage = <T>(
  recipient: AgentRuntimeSessionTarget,
  submit: () => Promise<T>,
) => Promise<T>;

interface OutgoingDelivery {
  /** Set once the message left this window; taking it back is then the outbox's to decide. */
  recipient: AgentRuntimeSessionTarget | null;
  withdrawn: boolean;
  /** Ends the wait of the send in this window; null for a message this window did not send. */
  readonly abandon: ((outcome?: OutgoingMessageWithdrawnError["outcome"]) => void) | null;
  /** Settles a send that waits for the person because a Mod held its message. */
  resume: {
    readonly resolve: (answer: unknown) => void;
    readonly reject: (error: unknown) => void;
  } | null;
  /** Settles with the send, whatever became of it. */
  readonly settled: Promise<void>;
  /** The outbox keeps a refused message until the person resends, edits or dismisses it. */
  refused: boolean;
}

const IDLE_DELIVERY: OutgoingDelivery = {
  recipient: null,
  withdrawn: false,
  abandon: null,
  resume: null,
  settled: Promise.resolve(),
  refused: false,
};

export type OutgoingFollowUpIntent = "queue" | "steer";

interface OutgoingSteerTarget {
  readonly turnId: string | null;
  readonly clientUserMessageId: string | null;
  readonly entityKey?: string;
}

export const QUEUE_VISIBILITY_DELAY_MS = 250;
/** A view asks about the message it just showed, so only the latest ones matter. */
const REMEMBERED_DISMISSALS = 32;

export interface OutgoingMessagesSnapshot {
  readonly submissions: readonly OutgoingMessage[];
  readonly confirmedQueueTimes?: ReadonlyMap<string, number>;
  /** Messages that left their chat instead of arriving in it, by their identity. */
  readonly dismissed?: ReadonlySet<string>;
}

export interface OutgoingMessagePresentationTarget {
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly threadId: string | null;
  readonly clientThreadId?: string | null;
}

export interface BeginOutgoingMessageInput {
  readonly originProjectId: string | null;
  readonly originSessionId: string;
  readonly prompt: string;
  readonly promptInput?: CodexPromptInput;
  /** The chat that exists and receives the message; absent, the message launches a new chat. */
  readonly threadId?: string;
  /** A follow-up to the chat's reply in progress; requires `threadId`. */
  readonly followUp?: OutgoingFollowUpIntent;
  readonly steerTarget?: OutgoingSteerTarget;
  /** Commands that survive a panel remount retain their original admission identity. */
  readonly identity?: OutgoingMessageIdentity & { readonly acceptedAt: number };
}

interface OutgoingMessageOwnerDependencies {
  readonly createId?: () => string;
  readonly now?: () => number;
  readonly outbox?: OutgoingMessageOutbox;
}

function submissionNow(): number {
  if (typeof performance !== "undefined") return performance.timeOrigin + performance.now();
  return Date.now();
}

type OutgoingMessagePatch = Partial<
  Pick<
    OutgoingMessage,
    // A send whose content was still loading shows its final words once they are known.
    | "prompt"
    | "promptInput"
    | "targetProjectId"
    | "targetSessionId"
    | "threadId"
    | "clientThreadId"
    | "phase"
    | "failure"
    | "queueVisible"
    | "queueAdmissionSequence"
    | "steerAdmissionStarted"
    | "withdrawal"
  >
>;

const EMPTY_SNAPSHOT: OutgoingMessagesSnapshot = Object.freeze({
  submissions: Object.freeze([]),
});

const PHASE_ORDER: Readonly<Record<Exclude<OutgoingMessagePhase, "failed">, number>> = {
  accepted: 0,
  materializingTarget: 1,
  startingThread: 2,
  adoptingOwner: 3,
  startingTurn: 4,
};

function isStalePhase(
  current: OutgoingMessagePhase,
  next: OutgoingMessagePhase | undefined,
): boolean {
  if (!next || next === current || next === "failed") return false;
  if (current === "failed") return true;
  return PHASE_ORDER[next] < PHASE_ORDER[current];
}

export function readCanonicalClientUserMessageId(turn: CodexConversationTurn): string | null {
  if (turn.clientUserMessageId) return turn.clientUserMessageId;
  for (const item of turn.items) {
    if (item.semanticKind !== "userMessage" && item.kind !== "userMessage") continue;
    if (!item.rawItem || typeof item.rawItem !== "object") continue;
    const clientId = (item.rawItem as { readonly clientId?: unknown }).clientId;
    if (typeof clientId === "string" && clientId.trim()) return clientId;
  }
  return null;
}

export function hasCanonicalOutgoingMessage(
  turns: readonly CodexConversationTurn[],
  clientUserMessageId: string,
): boolean {
  return turns.some((turn) => readCanonicalClientUserMessageId(turn) === clientUserMessageId);
}

/** A renderer-optimistic turn has no server id and is not yet a safe handoff boundary. */
export function hasDurableCanonicalOutgoingMessage(
  turns: readonly CodexConversationTurn[],
  clientUserMessageId: string,
  normalizedTurns?: CodexTranscriptStructure["turns"],
): boolean {
  return (
    normalizedTurns?.some(
      ({ value: { details } }) =>
        details.turnId !== null && details.params.clientUserMessageId === clientUserMessageId,
    ) === true ||
    turns.some(
      (turn) =>
        turn.turnId !== null && readCanonicalClientUserMessageId(turn) === clientUserMessageId,
    )
  );
}

function buildUserAttachments(submission: OutgoingMessage): CodexUserAttachment[] {
  const itemId = `outgoing-message:${submission.clientUserMessageId}`;
  const promptInput = submission.promptInput;
  if (!promptInput) return [];

  const attached = promptInput.fileAttachments ?? [];
  const recordings = attached.flatMap((file, index): CodexUserAttachment[] =>
    file.dictation
      ? [
          {
            type: "recording",
            id: `${itemId}:recording:${index}`,
            source: file.fsPath || file.path,
            durationMs: file.dictation.durationMs,
          },
        ]
      : [],
  );
  const files = [
    ...attached
      .filter((file) => !file.dictation && !file.inText)
      .map((file) => ({
        label: file.label,
        path: file.path,
        sourceKind: "mention" as const,
      })),
    ...(promptInput.addedFiles ?? []).map((file) => ({
      label: file.label,
      path: file.path,
      sourceKind: "mention" as const,
    })),
    ...(promptInput.mentions ?? []).map((mention) => ({
      label: mention.name,
      path: mention.path,
      sourceKind: "mention" as const,
    })),
    ...(promptInput.skills ?? []).map((skill) => ({
      label: skill.name,
      path: skill.path,
      sourceKind: "skill" as const,
    })),
  ].map((file, index): CodexUserAttachment => ({
    type: "file",
    id: `${itemId}:file:${index}`,
    ...file,
  }));
  const images = [
    ...(promptInput.images ?? []).map((image) => ({
      source: image.source,
      caption: image.caption,
    })),
    ...(promptInput.appshots ?? []).map((appshot) => ({
      source: appshot.imageDataUrl,
      caption: appshot.appName,
    })),
  ].map((image, index): CodexUserAttachment => ({
    type: "image",
    id: `${itemId}:image:${index}`,
    source: image.source,
    sourceKind: "inline-image",
    ...(image.caption ? { caption: image.caption } : {}),
  }));
  const pastedTexts = (promptInput.textAttachments ?? []).map(
    ({ file, preview, characterCount }, index): CodexUserAttachment => ({
      type: "pasted-text",
      id: `${itemId}:pasted-text:${index}`,
      source: file.fsPath || file.path,
      preview,
      characterCount,
    }),
  );
  return [...files, ...recordings, ...pastedTexts, ...images];
}

const presentationTurns = new WeakMap<OutgoingMessage, CodexConversationTurn>();
export function buildOutgoingMessagePresentationTurn(
  submission: OutgoingMessage,
): CodexConversationTurn {
  const cached = presentationTurns.get(submission);
  if (cached) return cached;
  const itemId = `outgoing-message:${submission.clientUserMessageId}`;
  const threadId = submission.threadId ?? `launch:${submission.launchId}`;
  const userAttachments = buildUserAttachments(submission);
  const failed = submission.phase === "failed";
  const turn: CodexConversationTurn = {
    threadId,
    turnId: null,
    entityKey: `turn-local:${submission.clientUserMessageId}`,
    clientUserMessageId: submission.clientUserMessageId,
    status: failed ? "failed" : "inProgress",
    ...(failed && submission.failure ? { errorMessage: submission.failure.message } : {}),
    itemIds: [itemId],
    turnStartedAtMs: submission.acceptedAt,
    startedAt: submission.acceptedAt,
    items: [
      {
        threadId,
        turnId: null,
        itemId,
        type: "userMessage",
        kind: "userMessage",
        semanticKind: "userMessage",
        role: "user",
        status: failed ? "failed" : "completed",
        source: "live",
        markdownText: submission.promptInput?.text ?? submission.prompt,
        ...(submission.followUp === "steer" ? { steeringStatus: "pending" as const } : {}),
        ...(failed
          ? { deliveryStatus: "not-sent" as const }
          : submission.followUp !== "steer"
            ? { deliveryStatus: "pending" as const }
            : {}),
        ...(userAttachments.length > 0 ? { userAttachments } : {}),
        ...(submission.promptInput?.commentAttachments?.length
          ? { commentAttachments: [...submission.promptInput.commentAttachments] }
          : {}),
        rawItem: {
          id: itemId,
          type: "userMessage",
          clientId: submission.clientUserMessageId,
          content: [],
        },
        createdAt: submission.acceptedAt,
        updatedAt: submission.updatedAt,
      },
    ],
  };
  presentationTurns.set(submission, turn);
  return turn;
}

function matchesPresentationTarget(
  submission: OutgoingMessage,
  target: OutgoingMessagePresentationTarget,
): boolean {
  if (submission.followUp !== null) return false;
  if (target.threadId && submission.threadId === target.threadId) return true;
  // A message to an existing chat belongs to that chat alone, never to a sibling in its Session.
  if (!submission.launch) return false;
  if (target.clientThreadId && submission.clientThreadId === target.clientThreadId) return true;
  if (!target.sessionId) return false;
  return submission.targetSessionId === target.sessionId;
}

export function selectOutgoingMessage(
  snapshot: OutgoingMessagesSnapshot,
  target: OutgoingMessagePresentationTarget,
): OutgoingMessage | null {
  return (
    [...snapshot.submissions]
      .reverse()
      .find((candidate) => matchesPresentationTarget(candidate, target)) ?? null
  );
}

const NO_FOLLOW_UPS: readonly OutgoingMessage[] = Object.freeze([]);
const followUpSelections = new WeakMap<
  OutgoingMessagesSnapshot,
  Map<string, readonly OutgoingMessage[]>
>();

/** One chat's follow-ups still on their way, in the order the person sent them. */
export function selectOutgoingFollowUps(
  snapshot: OutgoingMessagesSnapshot,
  threadId: string | null,
): readonly OutgoingMessage[] {
  if (threadId === null) return NO_FOLLOW_UPS;
  let selections = followUpSelections.get(snapshot);
  if (!selections) {
    selections = new Map();
    followUpSelections.set(snapshot, selections);
  }
  const cached = selections.get(threadId);
  if (cached) return cached;
  const selected = snapshot.submissions.filter(
    (submission) => submission.followUp !== null && submission.threadId === threadId,
  );
  const result = selected.length === 0 ? NO_FOLLOW_UPS : Object.freeze(selected);
  selections.set(threadId, result);
  return result;
}

export function readItemClientId(item: CodexConversationItem): string | undefined {
  if (item.semanticKind !== "userMessage" && item.kind !== "userMessage") return;
  const raw = item.rawItem as { clientId?: string; clientUserMessageId?: string } | undefined;
  const clientId = raw?.clientId ?? raw?.clientUserMessageId;
  return typeof clientId === "string" && clientId.length > 0 ? clientId : undefined;
}

export interface CanonicalFollowUpTurn {
  readonly entityKey?: string;
  readonly turnId: string | null;
  readonly clientUserMessageId?: string | null;
  readonly messages: readonly { readonly clientId: string; readonly accepted: boolean }[];
}

export function readLegacyFollowUpTurns(
  turns: readonly CodexConversationTurn[],
): CanonicalFollowUpTurn[] {
  return turns.map((turn) => ({
    entityKey: turn.entityKey,
    turnId: turn.turnId,
    clientUserMessageId: turn.clientUserMessageId,
    messages: turn.items.flatMap((item) => {
      const clientId = readItemClientId(item);
      return clientId
        ? [
            {
              clientId,
              accepted: item.steeringStatus !== "pending" || item.userInputIntent !== undefined,
            },
          ]
        : [];
    }),
  }));
}

/** The committed transcript and queue decide which local follow-ups still need presentation. */
export function projectOutgoingFollowUps(input: {
  readonly followUps: readonly OutgoingMessage[];
  readonly turns: readonly CanonicalFollowUpTurn[];
  readonly openingTurn?: CodexConversationTurn | null;
  readonly durableQueueRevision?: number;
  readonly durableQueue?: readonly {
    readonly clientUserMessageId: string;
    readonly mature: boolean;
  }[];
}) {
  const turns =
    input.openingTurn &&
    !input.turns.some((turn) => turn.clientUserMessageId === input.openingTurn?.clientUserMessageId)
      ? [...input.turns, ...readLegacyFollowUpTurns([input.openingTurn])]
      : input.turns;
  const transcript = new Map<string, boolean>();
  for (const turn of input.turns) {
    if (turn.clientUserMessageId) transcript.set(turn.clientUserMessageId, turn.turnId !== null);
    for (const message of turn.messages)
      transcript.set(
        message.clientId,
        transcript.get(message.clientId) === true || message.accepted,
      );
  }
  const queue = new Map(input.durableQueue?.map((row) => [row.clientUserMessageId, row.mature]));
  const steers = new Map<string | null, CodexConversationItem[]>();
  const detached: CodexConversationTurn[] = [];
  const outgoingQueue: OutgoingMessage[] = [];
  const retire: string[] = [];
  for (const submission of input.followUps) {
    const id = submission.clientUserMessageId;
    if (transcript.has(id)) {
      if (transcript.get(id) === true) retire.push(id);
      continue;
    }
    if (submission.followUp === "queue") {
      if (
        (queue.get(id) === true && (submission.queueVisible || submission.failure)) ||
        (submission.queueAdmissionSequence !== undefined &&
          input.durableQueueRevision !== undefined &&
          input.durableQueueRevision >= submission.queueAdmissionSequence &&
          !queue.has(id))
      )
        retire.push(id);
      else outgoingQueue.push(submission);
      continue;
    }
    if (submission.followUp !== "steer") continue;
    const target = submission.steerTarget;
    const turn = turns.find((candidate) =>
      target?.turnId != null
        ? target.turnId === candidate.turnId
        : target?.clientUserMessageId != null
          ? target.clientUserMessageId === candidate.clientUserMessageId
          : target?.entityKey !== undefined && candidate.entityKey === target.entityKey,
    );
    const optimistic = buildOutgoingMessagePresentationTurn(submission);
    if (!turn) {
      detached.push(submission.failure ? optimistic : { ...optimistic, status: "completed" });
      continue;
    }
    const key = turn.entityKey ?? turn.turnId;
    const items = steers.get(key) ?? [];
    items.push(optimistic.items[0]!);
    steers.set(key, items);
  }
  return { steers, detached, outgoingQueue, retire };
}

export function projectOutgoingMessageTurns(
  snapshot: OutgoingMessagesSnapshot,
  target: OutgoingMessagePresentationTarget,
  canonicalTurns: readonly CodexConversationTurn[],
): CodexConversationTurn[] {
  const submission = selectOutgoingMessage(snapshot, target);
  if (!submission || hasCanonicalOutgoingMessage(canonicalTurns, submission.clientUserMessageId)) {
    return canonicalTurns as CodexConversationTurn[];
  }
  return [...canonicalTurns, buildOutgoingMessagePresentationTurn(submission)];
}

export interface OutgoingMessageOwner {
  readonly getSnapshot: () => OutgoingMessagesSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly begin: (input: BeginOutgoingMessageInput) => OutgoingMessageHandle;
  readonly update: (launchId: string, patch: OutgoingMessagePatch) => void;
  readonly fail: (launchId: string, failure: OutgoingMessageFailure) => void;
  readonly rejectDependentSteers: (
    openingMessageId: string,
    failure: OutgoingMessageFailure,
    onlyWaiting?: boolean,
  ) => void;
  /** Ends a message its chat now shows itself. */
  readonly complete: (launchId: string) => void;
  /**
   * Takes a message out of its chat, which never shows it: its words went back to the person, or
   * they no longer want it.
   */
  readonly dismiss: (launchId: string) => void;
  /** Retires the message its chat now holds elsewhere, such as in its queue. */
  readonly retire: (clientUserMessageId: string) => void;
  readonly admitQueue: (clientUserMessageId: string, sequence: number) => void;
  /**
   * Orders submissions whose admission depends on an earlier message in the same chat.
   * Stop takes its place after earlier admissions, which release the lane before steering delivery.
   */
  readonly deliver: <T>(threadId: string, delivery: () => Promise<T>) => Promise<T>;
  /**
   * Sends one message in its chat's order, for as long as that takes. The chat's next message goes
   * once this one is handed over. Taking the message back rejects with
   * `OutgoingMessageWithdrawnError`.
   */
  readonly send: <T>(
    message: { readonly messageId: string; readonly threadId: string | null },
    delivery: (handOver: HandOverOutgoingMessage) => Promise<T>,
  ) => Promise<T>;
  /**
   * Takes a message back. One its chat never received ends its send; one the chat already holds
   * stops what it started there. One a Mod held returns to the composer.
   */
  readonly withdraw: (messageId: string) => Promise<void>;
  /** Sends a held message again without the Mods that held it, for this message only. */
  readonly sendWithout: (messageId: string, modIds: readonly string[]) => Promise<void>;
  /**
   * Offers a message taken back in this window whose own send is gone, such as one kept across a
   * reload, to the composers. The one that gives its words back answers true; without any, the
   * message stays where it stood, marked Not sent. With `merge`, its words join a newer draft.
   */
  readonly onReturned: (
    listener: (message: OutgoingMessage, merge: boolean) => boolean,
  ) => () => void;
  /** Gives the words of a message taken back to edit to its chat's composer, if one is open. */
  readonly returnToComposer: (launchId: string) => boolean;
  readonly projectTurns: (
    target: OutgoingMessagePresentationTarget,
    canonicalTurns: readonly CodexConversationTurn[],
  ) => CodexConversationTurn[];
  readonly dispose: () => void;
}

export function createOutgoingMessageOwner(
  dependencies: OutgoingMessageOwnerDependencies = {},
): OutgoingMessageOwner {
  const createId = dependencies.createId ?? createUuidV7;
  const now = dependencies.now ?? submissionNow;
  const listeners = new Set<() => void>();
  const returnListeners = new Set<(message: OutgoingMessage, merge: boolean) => boolean>();
  const deliveryTails = new Map<string, Promise<void>>();
  const { outbox } = dependencies;
  const deliveries = new Map<string, OutgoingDelivery>();
  const queueTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const receiptTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let confirmedQueueTimes = new Map<string, number>();
  let dismissed: ReadonlySet<string> = new Set();
  const clearQueueTimer = (launchId: string) => {
    clearTimeout(queueTimers.get(launchId));
    queueTimers.delete(launchId);
  };
  let snapshot = EMPTY_SNAPSHOT;

  const discard = (messageId: string) => {
    void outbox?.discard(messageId).catch(() => {});
  };
  const publish = (submissions: readonly OutgoingMessage[]): void => {
    for (const { clientUserMessageId: messageId } of snapshot.submissions) {
      if (submissions.some((submission) => submission.clientUserMessageId === messageId)) continue;
      const entry = deliveries.get(messageId);
      if (!entry) continue;
      deliveries.delete(messageId);
      if (!entry.refused || entry.withdrawn) continue;
      discard(messageId);
      if (entry.resume) entry.abandon?.("replaced");
    }
    snapshot = Object.freeze({
      submissions: Object.freeze([...submissions]),
      ...(confirmedQueueTimes.size ? { confirmedQueueTimes } : {}),
      ...(dismissed.size ? { dismissed } : {}),
    });
    for (const listener of listeners) listener();
  };

  const change = (launchId: string, patch: OutgoingMessagePatch): void => {
    let changed = false;
    const submissions = snapshot.submissions.map((submission) => {
      if (submission.launchId !== launchId) return submission;
      const candidate = Object.freeze({
        ...submission,
        ...patch,
        updatedAt: now(),
      });
      changed = Object.entries(patch).some(
        ([key, value]) => submission[key as keyof OutgoingMessage] !== value,
      );
      return changed ? candidate : submission;
    });
    if (changed) publish(submissions);
  };
  const update = (launchId: string, patch: OutgoingMessagePatch): void => {
    const row = snapshot.submissions.find((submission) => submission.launchId === launchId);
    if (row && !isStalePhase(row.phase, patch.phase)) change(launchId, patch);
  };

  const failWithdrawn = (launchId: string) =>
    fail(launchId, {
      message: new OutgoingMessageWithdrawnError().message,
      stage: "startingTurn",
    });
  const fail = (launchId: string, failure: OutgoingMessageFailure) =>
    update(launchId, { phase: "failed", failure });
  const rowOf = (messageId: string) =>
    snapshot.submissions.find((submission) => submission.clientUserMessageId === messageId);
  const updateMessage = (messageId: string, patch: OutgoingMessagePatch) => {
    const row = rowOf(messageId);
    if (row) update(row.launchId, patch);
  };
  const complete = (launchId: string) => {
    clearQueueTimer(launchId);
    const submissions = snapshot.submissions.filter(
      (submission) => submission.launchId !== launchId,
    );
    if (submissions.length === snapshot.submissions.length) return;
    publish(submissions);
  };
  const dismiss = (launchId: string) => {
    const row = snapshot.submissions.find((submission) => submission.launchId === launchId);
    if (!row) return;
    dismissed = new Set([...dismissed, row.clientUserMessageId].slice(-REMEMBERED_DISMISSALS));
    complete(launchId);
  };
  const giveBack = (launchId: string, merge: boolean): boolean => {
    const row = snapshot.submissions.find((submission) => submission.launchId === launchId);
    if (!row || ![...returnListeners].some((listener) => listener(row, merge))) return false;
    dismiss(launchId);
    return true;
  };
  /** Why the outbox keeps a refused message, when a Mod held it. */
  const readHeld = async (messageId: string): Promise<HeldMessage | undefined> => {
    const kept = await outbox?.read().catch(() => []);
    return kept?.find((message) => message.messageId === messageId)?.held;
  };
  const failHeld = (messageId: string, held: HeldMessage) => {
    const row = rowOf(messageId);
    if (row) fail(row.launchId, { message: held.message, stage: "startingTurn", held });
  };
  const deliver: OutgoingMessageOwner["deliver"] = (threadId, delivery) => {
    const delivered = (deliveryTails.get(threadId) ?? Promise.resolve()).then(delivery);
    const tail = delivered.then(
      () => {},
      () => {},
    );
    deliveryTails.set(threadId, tail);
    void tail.then(() => {
      if (deliveryTails.get(threadId) === tail) deliveryTails.delete(threadId);
    });
    return delivered;
  };

  const send: OutgoingMessageOwner["send"] = async ({ messageId, threadId }, delivery) => {
    if (deliveries.get(messageId)?.withdrawn) throw new OutgoingMessageWithdrawnError();
    let leaveLane = () => {};
    let reject = (_error: Error) => {};
    let settle = () => {};
    const abandoned = new Promise<never>((_, rejected) => {
      reject = rejected;
    });
    abandoned.catch(() => {});
    const entry: OutgoingDelivery = {
      recipient: null,
      withdrawn: false,
      abandon: (outcome) => {
        leaveLane();
        reject(new OutgoingMessageWithdrawnError(outcome));
      },
      resume: null,
      settled: new Promise((resolve) => {
        settle = resolve;
      }),
      refused: false,
    };
    if (rowOf(messageId)) {
      deliveries.set(messageId, entry);
      updateMessage(messageId, { withdrawal: "available" });
    }
    const start = async (release: () => void) => {
      if (entry.withdrawn) throw new OutgoingMessageWithdrawnError();
      leaveLane = release;
      return await delivery(async (recipient, submit) => {
        if (entry.withdrawn) throw new OutgoingMessageWithdrawnError();
        entry.recipient = recipient;
        const answer = submit();
        if (outbox?.keepsOrder()) release();
        try {
          return await answer;
        } catch (error) {
          if (entry.withdrawn) throw new OutgoingMessageWithdrawnError();
          entry.refused = true;
          const held = rowOf(messageId) ? await readHeld(messageId) : undefined;
          if (held && rowOf(messageId)) {
            // What the person decides ends this send, so what follows it still follows it. The
            // kept message is the one `submit` sent, and its answer is the same.
            const sentAgain = new Promise<unknown>((resolve, rejected) => {
              entry.resume = { resolve, reject: rejected };
            });
            release();
            failHeld(messageId, held);
            return (await sentAgain) as Awaited<typeof answer>;
          }
          if (!rowOf(messageId)) discard(messageId);
          throw error;
        }
      });
    };
    try {
      const delivered = await Promise.race([
        threadId === null ? start(() => {}) : admitInOrder(deliver, threadId, start),
        abandoned,
      ]);
      updateMessage(messageId, { withdrawal: undefined });
      return delivered;
    } finally {
      settle();
    }
  };

  const withdraw: OutgoingMessageOwner["withdraw"] = async (messageId) => {
    const entry = deliveries.get(messageId);
    if (!entry) {
      // Its send has not begun, and now never will.
      if (rowOf(messageId)) deliveries.set(messageId, { ...IDLE_DELIVERY, withdrawn: true });
      return;
    }
    if (entry.withdrawn || (entry.refused && !rowOf(messageId)?.failure?.held)) return;
    entry.withdrawn = true;
    const { recipient } = entry;
    const row = rowOf(messageId);
    if (!recipient || !outbox) {
      entry.abandon?.();
      return;
    }
    if (entry.refused) {
      try {
        await outbox.withdraw({ ...recipient, messageId });
      } catch (error) {
        entry.withdrawn = false;
        throw error;
      }
      if (entry.abandon) entry.abandon("editing");
      else if (row && !giveBack(row.launchId, true)) failWithdrawn(row.launchId);
      return;
    }
    updateMessage(messageId, { withdrawal: "requested" });
    // Without an ordered outbox, only a chat that holds the message can stop it.
    if (!outbox.keepsOrder()) await entry.settled;
    try {
      const { withdrawn } = await outbox.withdraw({ ...recipient, messageId });
      if (!withdrawn) return;
      if (entry.abandon) return entry.abandon();
      if (row && !giveBack(row.launchId, false)) failWithdrawn(row.launchId);
    } catch (error) {
      entry.withdrawn = false;
      updateMessage(messageId, { withdrawal: "available" });
      throw error;
    }
  };

  const sendWithout: OutgoingMessageOwner["sendWithout"] = async (messageId, withoutMods) => {
    const entry = deliveries.get(messageId);
    const row = rowOf(messageId);
    if (!outbox || !entry?.refused || entry.withdrawn || !row) return;
    entry.refused = false;
    change(row.launchId, {
      phase: row.launch ? "startingThread" : "startingTurn",
      failure: null,
      withdrawal: "available",
    });
    try {
      const answer = await outbox.resend({ messageId, withoutMods });
      if (!entry.withdrawn) entry.resume?.resolve(answer);
    } catch (error) {
      if (entry.withdrawn) return;
      entry.refused = true;
      const held = await readHeld(messageId);
      if (held) return failHeld(messageId, held);
      fail(row.launchId, { message: errorMessage(error), stage: "startingTurn" });
      entry.resume?.reject(error);
    }
  };

  /** A message kept from before this window opened stands where the person sent it. */
  const restore = (message: AgentRuntimeOutgoingMessage) => {
    const launch = message.kind === "launch";
    if (rowOf(message.messageId) || (!launch && message.threadId === null)) return;
    // A chat's transcript shows one message on its way; the ones behind it wait in the queue.
    const waits =
      message.kind === "queue" ||
      snapshot.submissions.some(
        ({ followUp, threadId }) => followUp === null && threadId === message.threadId,
      );
    deliveries.set(message.messageId, {
      ...IDLE_DELIVERY,
      recipient: {
        sessionId: message.sessionId,
        ...(message.threadId === null ? {} : { threadId: message.threadId }),
      },
      refused: message.refusal !== null,
    });
    publish([
      ...snapshot.submissions,
      Object.freeze<OutgoingMessage>({
        launchId: message.launchId ?? message.messageId,
        clientUserMessageId: message.messageId,
        launch,
        followUp: message.steer ? "steer" : !launch && waits ? "queue" : null,
        steerTarget: message.steer && {
          turnId: message.steer.runId,
          clientUserMessageId: message.steer.openingMessageId,
        },
        queueVisible: true,
        withdrawal: "available",
        originProjectId: message.projectId,
        originSessionId: message.sessionId,
        targetProjectId: message.projectId,
        targetSessionId: message.sessionId,
        threadId: message.threadId,
        clientThreadId: null,
        prompt: message.text,
        promptInput: {
          text: message.text,
          images: [...message.images],
          addedFiles: message.files.map((file) => ({ ...file, fsPath: file.path })),
          textAttachments: [...message.pastedTexts],
        },
        phase: message.refusal === null ? "startingThread" : "failed",
        acceptedAt: message.acceptedAt,
        updatedAt: message.acceptedAt,
        failure:
          message.refusal === null
            ? null
            : {
                message: message.refusal,
                stage: "startingTurn",
                ...(message.held ? { held: message.held } : {}),
              },
      }),
    ]);
  };
  const applySettlement = (settlement: AgentRuntimeOutgoingSettlement) => {
    const row = rowOf(settlement.messageId);
    const entry = deliveries.get(settlement.messageId);
    // A send in this window answers for itself.
    if (!row || !entry || entry.abandon) return;
    // Another window may have sent a message again that this one shows as refused.
    if (settlement.outcome === "delivered")
      change(row.launchId, {
        phase: "startingTurn",
        failure: null,
        withdrawal: undefined,
        ...(settlement.threadId === null ? {} : { threadId: settlement.threadId }),
      });
    else if (settlement.outcome === "refused") {
      entry.refused = true;
      fail(row.launchId, {
        message: settlement.reason,
        stage: "startingTurn",
        ...(settlement.held ? { held: settlement.held } : {}),
      });
    } else if (!entry.withdrawn) dismiss(row.launchId);
  };
  let detachOutbox: (() => void) | null = null;
  const attachOutbox = async () => {
    if (!outbox || detachOutbox) return;
    const settledWhileReading = new Map<string, AgentRuntimeOutgoingSettlement>();
    let reading = true;
    detachOutbox = outbox.subscribe((settlement) => {
      if (reading) settledWhileReading.set(settlement.messageId, settlement);
      applySettlement(settlement);
    });
    const kept = await outbox.read();
    reading = false;
    for (const message of kept) {
      const settlement = settledWhileReading.get(message.messageId);
      if (settlement && settlement.outcome !== "refused") continue;
      restore(message);
      if (settlement) applySettlement(settlement);
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      // Messages kept from before this window opened appear with its first reader.
      attachOutbox().catch(() => {});
      return () => listeners.delete(listener);
    },
    send,
    withdraw,
    sendWithout,
    returnToComposer: (launchId) => giveBack(launchId, true),
    onReturned: (listener) => {
      returnListeners.add(listener);
      return () => returnListeners.delete(listener);
    },
    deliver,
    begin: (input) => {
      const launchId = input.identity?.launchId ?? createId();
      const clientUserMessageId = input.identity?.clientUserMessageId ?? createId();
      const acceptedAt = input.identity?.acceptedAt ?? now();
      const threadId = input.threadId ?? null;
      const followUp = threadId === null ? null : (input.followUp ?? null);
      const retained = snapshot.submissions.filter((submission) => {
        if (submission.launchId === launchId) return false;
        if (followUp !== null) return true;
        // A chat's transcript shows one outgoing message; a newer send replaces a failed one.
        if (threadId !== null)
          return (
            submission.launch || submission.followUp !== null || submission.threadId !== threadId
          );
        const matchesOrigin =
          submission.originSessionId === input.originSessionId &&
          submission.originProjectId === input.originProjectId;
        const matchesCurrentTarget =
          submission.targetSessionId === input.originSessionId &&
          submission.targetProjectId === input.originProjectId;
        return !submission.launch || (!matchesOrigin && !matchesCurrentTarget);
      });
      const submission: OutgoingMessage = Object.freeze({
        launchId,
        clientUserMessageId,
        launch: threadId === null,
        followUp,
        steerTarget: input.steerTarget ?? null,
        queueVisible: false,
        originProjectId: input.originProjectId,
        originSessionId: input.originSessionId,
        targetProjectId: input.originProjectId,
        targetSessionId: input.originSessionId,
        threadId,
        clientThreadId: null,
        prompt: input.prompt,
        promptInput: input.promptInput,
        phase: threadId === null ? "accepted" : "startingTurn",
        acceptedAt,
        updatedAt: acceptedAt,
        failure: null,
      });
      // Marked before it is published, so its first row already enters with motion.
      markOutgoingMessageEntrance(clientUserMessageId);
      publish([...retained, submission]);
      if (followUp === "queue") {
        clearQueueTimer(launchId);
        queueTimers.set(
          launchId,
          setTimeout(() => {
            queueTimers.delete(launchId);
            update(launchId, { queueVisible: true });
          }, QUEUE_VISIBILITY_DELAY_MS),
        );
      }
      return {
        launchId,
        clientUserMessageId,
        originProjectId: input.originProjectId,
        originSessionId: input.originSessionId,
        acceptedAt,
      };
    },
    update,
    fail,
    rejectDependentSteers: (openingMessageId, failure, onlyWaiting) => {
      for (const submission of snapshot.submissions) {
        if (
          submission.followUp === "steer" &&
          (!onlyWaiting || !submission.steerAdmissionStarted) &&
          submission.steerTarget?.turnId === null &&
          submission.steerTarget.clientUserMessageId === openingMessageId
        )
          update(submission.launchId, { phase: "failed", failure });
      }
    },
    complete,
    dismiss,
    admitQueue: (clientUserMessageId, queueAdmissionSequence) => {
      const row = rowOf(clientUserMessageId);
      if (row?.followUp === "queue") update(row.launchId, { queueAdmissionSequence });
    },
    retire: (clientUserMessageId) => {
      const submission = rowOf(clientUserMessageId);
      if (!submission) return;
      clearQueueTimer(submission.launchId);
      if (submission.followUp === "queue") {
        // The row may be off-page. Keep only the submission time through the presentation delay.
        confirmedQueueTimes = new Map(confirmedQueueTimes).set(
          clientUserMessageId,
          submission.acceptedAt,
        );
        receiptTimers.set(
          clientUserMessageId,
          setTimeout(() => {
            receiptTimers.delete(clientUserMessageId);
            confirmedQueueTimes = new Map(confirmedQueueTimes);
            confirmedQueueTimes.delete(clientUserMessageId);
            publish(snapshot.submissions);
          }, QUEUE_VISIBILITY_DELAY_MS),
        );
      }
      publish(snapshot.submissions.filter((row) => row !== submission));
    },
    projectTurns: (target, canonicalTurns) =>
      projectOutgoingMessageTurns(snapshot, target, canonicalTurns),
    dispose: () => {
      listeners.clear();
      returnListeners.clear();
      detachOutbox?.();
      deliveries.clear();
      deliveryTails.clear();
      for (const timer of queueTimers.values()) clearTimeout(timer);
      queueTimers.clear();
      for (const timer of receiptTimers.values()) clearTimeout(timer);
      receiptTimers.clear();
      confirmedQueueTimes = new Map();
      dismissed = new Set();
      snapshot = EMPTY_SNAPSHOT;
    },
  };
}

export const outgoingMessageOwner = createOutgoingMessageOwner({ outbox: outgoingMessageOutbox });

/** Runs `start` in a chat's lane, which it leaves once `release` is called or it settles. */
async function admitInOrder<T>(
  deliver: OutgoingMessageOwner["deliver"],
  threadId: string,
  start: (release: () => void) => Promise<T>,
): Promise<T> {
  const { result } = await deliver(
    threadId,
    () =>
      new Promise<{ result: Promise<T> }>((resolve) => {
        const result = Promise.resolve().then(() => start(() => resolve({ result })));
        const release = () => resolve({ result });
        void result.then(release, release);
      }),
  );
  return result;
}

/** Release the per-chat lane once a start is known to its owner. Its receipt can arrive later. */
export const admitOutgoingTurn = <T>(
  threadId: string,
  start: (onAdmitted: () => void) => Promise<T>,
): Promise<T> => admitInOrder(outgoingMessageOwner.deliver, threadId, start);
