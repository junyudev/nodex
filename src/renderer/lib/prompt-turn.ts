import { useCallback, useSyncExternalStore } from "react";
import {
  PROMPT_TURN_READ_LIMIT,
  UNKNOWN_PROMPT_TURN,
  type PromptTurn,
  type PromptTurnPhase,
  type PromptTurnsInput,
  type PromptTurnsOutput,
  type PromptTurnTarget,
} from "../../shared/prompt-turn";
import { agentRuntimeActivityStore } from "./agent-runtime-session-activity";
import { agentRuntimeRuntime, subscribeAgentRuntimeMessageChanges } from "./agent-runtime-runtime";

export type { PromptTurn, PromptTurnPhase, PromptTurnTarget } from "../../shared/prompt-turn";

export interface PromptTurnSource {
  readonly read: (input: PromptTurnsInput) => Promise<PromptTurnsOutput>;
  /** Signals a change that may move this chat's Turns. */
  readonly subscribe: (sessionId: string, listener: () => void) => () => void;
  /** Signals that execution became available after it was stopped. */
  readonly subscribeExecution: (listener: () => void) => () => void;
}

/** A reply as the panel shows it; `ready` with null text means the Turn ended without one. */
export type PromptReply =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly text: string | null };

export interface PromptTurnStore {
  readonly read: (target: PromptTurnTarget) => PromptTurn;
  readonly subscribe: (target: PromptTurnTarget, listener: () => void) => () => void;
  readonly readReply: (target: PromptTurnTarget) => PromptReply;
  /**
   * Asks for a subscribed Prompt's reply. A glance (`start: false`) reads it only while execution
   * runs; opening the reply may start execution to learn the Turn.
   */
  readonly loadReply: (target: PromptTurnTarget, options: { readonly start: boolean }) => void;
}

interface Entry {
  readonly target: PromptTurnTarget;
  value: PromptTurn;
  /** A read answered for this Prompt, now or earlier in this window. */
  known: boolean;
  /** The last read found execution stopped. */
  declined: boolean;
  dirty: boolean;
  /** In the read on its way. */
  pending: boolean;
  replyWanted: boolean;
  startWanted: boolean;
  failures: number;
  retry: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<() => void>;
}

const NO_REPLY: PromptReply = { status: "none" };
const LOADING_REPLY: PromptReply = { status: "loading" };
const EMPTY_REPLY: PromptReply = { status: "ready", text: null };
const SETTLED_PHASES: ReadonlySet<PromptTurnPhase> = new Set(["done", "failed", "interrupted"]);
const SETTLED_RETENTION = 512;
const REPLY_RETENTION = 64;
const RETRY_LIMIT = 5;
const retryDelay = (failures: number) => Math.min(30_000, 1_000 * 2 ** (failures - 1));
const keyOf = ({ sessionId, messageId }: PromptTurnTarget) => `${sessionId}\u0000${messageId}`;

/** Keeps the latest `limit` values, refreshing a key's place on every write. */
function retain<V>(map: Map<string, V>, key: string, value: V, limit: number) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
}

/**
 * Prompt status for every Page in the window. Reads of all observed Prompts coalesce into one
 * request of at most 100, across chats. A chat's Prompts are read again only when something can
 * have moved them: its live activity starts, changes state or settles, this window sends to it,
 * or execution starts. Settled answers and reply texts stay remembered for the window, so a Page
 * shows them at once while execution is stopped. A read that fails is retried with backoff.
 */
export function createPromptTurnStore(source: PromptTurnSource): PromptTurnStore {
  const entries = new Map<string, Entry>();
  const chats = new Map<string, { readonly keys: Set<string>; readonly release: () => void }>();
  const settled = new Map<string, PromptTurn>();
  const replies = new Map<string, PromptReply>();
  let releaseExecution: (() => void) | null = null;
  let scheduled = false;
  let reading = false;

  const notify = (entry: Entry) => {
    for (const listener of [...entry.listeners]) listener();
  };
  const markDirty = (entry: Entry) => {
    if (entry.retry) clearTimeout(entry.retry);
    entry.retry = null;
    entry.dirty = true;
    schedule();
  };
  const replyMissing = (entry: Entry) =>
    entry.replyWanted && entry.value.replyItemId !== null && !replies.has(entry.value.replyItemId);
  const fail = (entry: Entry) => {
    entry.failures += 1;
    if (entry.failures > RETRY_LIMIT) return;
    entry.retry = setTimeout(() => {
      entry.retry = null;
      if (entries.get(keyOf(entry.target)) === entry) markDirty(entry);
    }, retryDelay(entry.failures));
  };

  const flush = async () => {
    scheduled = false;
    if (reading) return;
    reading = true;
    try {
      while (true) {
        const batch = [...entries.values()]
          .filter((entry) => entry.dirty)
          .slice(0, PROMPT_TURN_READ_LIMIT);
        if (batch.length === 0) break;
        for (const entry of batch) {
          entry.dirty = false;
          entry.pending = true;
        }
        const start = batch.some((entry) => entry.startWanted);
        const asked = new Set(
          batch
            .filter(
              ({ replyWanted, value }) =>
                replyWanted && !(value.replyItemId && replies.has(value.replyItemId)),
            )
            .map(({ target }) => keyOf(target)),
        );
        const output = await source
          .read({
            targets: batch.map(({ target }) => ({
              ...target,
              ...(asked.has(keyOf(target)) ? { reply: true } : {}),
            })),
            ...(start ? { start } : {}),
          })
          .catch((): PromptTurnsOutput | undefined => undefined);
        const answered = new Map(output?.map((turn) => [keyOf(turn), turn]));
        // An answer's text never changes, so it is kept even when its Turn is read again.
        for (const { replyItemId, reply } of output ?? [])
          if (replyItemId && reply !== undefined)
            retain(
              replies,
              replyItemId,
              reply === null ? EMPTY_REPLY : { status: "ready", text: reply },
              REPLY_RETENTION,
            );
        for (const entry of batch) {
          entry.pending = false;
          if (entries.get(keyOf(entry.target)) !== entry) continue;
          if (start) entry.startWanted = false;
          // A newer signal asked for a newer read; this answer may predate it.
          if (entry.dirty) continue;
          const turn = output ? answered.get(keyOf(entry.target)) : undefined;
          if (!turn) {
            if (output === null) entry.declined = true;
            // Someone opened the reply while this read was on its way without starting execution.
            if (entry.startWanted) markDirty(entry);
            else if (output !== null) fail(entry);
            notify(entry);
            continue;
          }
          const value: PromptTurn = {
            phase: turn.phase,
            runId: turn.runId,
            replyItemId: turn.replyItemId,
          };
          const changed =
            entry.value.phase !== value.phase ||
            entry.value.runId !== value.runId ||
            entry.value.replyItemId !== value.replyItemId;
          if (changed) entry.value = value;
          if (SETTLED_PHASES.has(value.phase))
            retain(settled, keyOf(entry.target), entry.value, SETTLED_RETENTION);
          else settled.delete(keyOf(entry.target));
          entry.known = true;
          entry.declined = false;
          entry.startWanted = false;
          // A done Turn whose answer was asked for and not read with it is read again later;
          // one that became done, or was wanted, after this read was asked is read at once.
          if (!replyMissing(entry)) entry.failures = 0;
          else if (asked.has(keyOf(entry.target))) fail(entry);
          else markDirty(entry);
          notify(entry);
        }
      }
    } finally {
      reading = false;
    }
  };
  function schedule() {
    if (scheduled || reading) return;
    scheduled = true;
    queueMicrotask(() => void flush());
  }

  const watchChat = (sessionId: string, key: string) => {
    const chat = chats.get(sessionId);
    if (chat) {
      chat.keys.add(key);
      return;
    }
    const keys = new Set([key]);
    const release = source.subscribe(sessionId, () => {
      for (const key of keys) {
        const entry = entries.get(key);
        if (entry) markDirty(entry);
      }
    });
    chats.set(sessionId, { keys, release });
  };
  const unwatchChat = (sessionId: string, key: string) => {
    const chat = chats.get(sessionId);
    if (!chat) return;
    chat.keys.delete(key);
    if (chat.keys.size > 0) return;
    chats.delete(sessionId);
    chat.release();
  };
  const watchExecution = () => {
    releaseExecution ??= source.subscribeExecution(() => {
      for (const entry of entries.values())
        if (entry.declined || !SETTLED_PHASES.has(entry.value.phase)) markDirty(entry);
    });
  };

  return {
    read: (target) => entries.get(keyOf(target))?.value ?? UNKNOWN_PROMPT_TURN,
    subscribe: (target, listener) => {
      if (!target.sessionId || !target.messageId) return () => {};
      const key = keyOf(target);
      let entry = entries.get(key);
      if (!entry) {
        const remembered = settled.get(key);
        entry = {
          target: { sessionId: target.sessionId, messageId: target.messageId },
          value: remembered ?? UNKNOWN_PROMPT_TURN,
          known: remembered !== undefined,
          declined: false,
          dirty: false,
          pending: false,
          replyWanted: false,
          startWanted: false,
          failures: 0,
          retry: null,
          listeners: new Set(),
        };
        entries.set(key, entry);
        watchChat(target.sessionId, key);
        watchExecution();
        markDirty(entry);
      }
      const current = entry;
      current.listeners.add(listener);
      return () => {
        current.listeners.delete(listener);
        if (current.listeners.size > 0 || entries.get(key) !== current) return;
        if (current.retry) clearTimeout(current.retry);
        entries.delete(key);
        unwatchChat(target.sessionId, key);
        if (entries.size > 0) return;
        releaseExecution?.();
        releaseExecution = null;
      };
    },
    readReply: (target) => {
      const entry = entries.get(keyOf(target));
      if (!entry) return NO_REPLY;
      const { phase, replyItemId } = entry.value;
      if (phase === "done" && !replyItemId) return EMPTY_REPLY;
      const cached = replyItemId ? replies.get(replyItemId) : undefined;
      if (cached && phase === "done") return cached;
      // Until a read on its way answers, the reply or the Turn it belongs to is being learned.
      const awaiting = entry.pending || entry.dirty || entry.retry !== null;
      return entry.replyWanted && awaiting && (phase === "done" || !entry.known)
        ? LOADING_REPLY
        : NO_REPLY;
    },
    loadReply: (target, { start }) => {
      const entry = entries.get(keyOf(target));
      if (!entry) return;
      entry.replyWanted = true;
      if (entry.known && !replyMissing(entry)) return notify(entry);
      if (start) entry.startWanted = true;
      // A glance while execution is stopped has nothing to read.
      if (!entry.pending && (start || !entry.declined)) markDirty(entry);
      notify(entry);
    },
  };
}

/** A chat's Turns move when its live work starts, changes state or settles. */
function activityKey(sessionId: string): string {
  const activity = agentRuntimeActivityStore.read(sessionId);
  return activity ? `${activity.status}:${activity.activeRunId ?? ""}` : "idle";
}

export const promptTurnStore = createPromptTurnStore({
  read: (input) => agentRuntimeRuntime.promptTurns(input),
  subscribe: (sessionId, listener) => {
    let last = activityKey(sessionId);
    const stopActivity = agentRuntimeActivityStore.subscribeSession(sessionId, () => {
      const next = activityKey(sessionId);
      if (next === last) return;
      last = next;
      listener();
    });
    // A send or queue change made here may leave activity as it was, as a queued message does.
    const stopMessages = subscribeAgentRuntimeMessageChanges((changed) => {
      if (changed === sessionId) listener();
    });
    return () => {
      stopActivity();
      stopMessages();
    };
  },
  subscribeExecution: (listener) => {
    let ready = agentRuntimeActivityStore.readConnection().status === "ready";
    return agentRuntimeActivityStore.subscribeConnection(() => {
      const next = agentRuntimeActivityStore.readConnection().status === "ready";
      if (next && !ready) listener();
      ready = next;
    });
  },
});

/** Missing message anchors are unknown and acquire nothing. */
export function usePromptTurn(
  { sessionId, messageId }: PromptTurnTarget,
  store: PromptTurnStore = promptTurnStore,
): PromptTurn {
  return useSyncExternalStore(
    useCallback(
      (listener) => store.subscribe({ sessionId, messageId }, listener),
      [sessionId, messageId, store],
    ),
    () => store.read({ sessionId, messageId }),
  );
}

/** The reply of a Prompt that `usePromptTurn` follows; ask for it with `store.loadReply`. */
export function usePromptReply(
  { sessionId, messageId }: PromptTurnTarget,
  store: PromptTurnStore = promptTurnStore,
): PromptReply {
  return useSyncExternalStore(
    useCallback(
      (listener) => store.subscribe({ sessionId, messageId }, listener),
      [sessionId, messageId, store],
    ),
    () => store.readReply({ sessionId, messageId }),
  );
}
