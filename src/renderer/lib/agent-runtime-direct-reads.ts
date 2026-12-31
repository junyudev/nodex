import type { KnownChat } from "./known-chat";
import type { AgentHistoryPage, AgentTurnItem } from "@nodex/agent-runtime/contracts";
import type {
  AgentRuntimeControlInput,
  AgentRuntimeConversation,
  AgentRuntimeHistoryInput,
  AgentRuntimeItemInput,
  AgentRuntimeObserveInput,
  AgentRuntimePromptIndex,
  AgentRuntimeQueuePage,
  AgentRuntimeQueueReadInput,
  AgentRuntimeQueuedPreview,
  AgentRuntimeRunInput,
  AgentRuntimeRunMessage,
  AgentRuntimeSessionEvent,
  AgentRuntimeSessionTarget,
} from "../../shared/agent-runtime-api";
import {
  AgentRuntimeReaderError,
  type AgentRuntimeReader,
  type AgentRuntimeReadOptions,
} from "./agent-runtime-reader";

/**
 * Chat reads a personal-Space window answers from its own reader, straight from the Agent
 * Runtime. Each returns null when the window should ask its Host instead: the window has no
 * reader, does not yet know the chat's Project, or the Runtime cannot serve the chat as it is,
 * such as one whose root Thread needs the Host's repair. A chat that once needed the Host keeps
 * reading and observing through it, so its reads and its observation never come from two places.
 */
export interface AgentRuntimeDirectReads {
  read(
    target: AgentRuntimeSessionTarget,
    background: boolean,
  ): Promise<AgentRuntimeConversation | null>;
  control(
    target: AgentRuntimeControlInput,
    background: boolean,
  ): Promise<AgentRuntimeConversation | null>;
  history(input: AgentRuntimeHistoryInput): Promise<AgentHistoryPage | null>;
  promptIndex(target: AgentRuntimeSessionTarget): Promise<AgentRuntimePromptIndex | null>;
  item(input: AgentRuntimeItemInput): Promise<AgentTurnItem | null | undefined>;
  readQueuePage(
    input: AgentRuntimeQueueReadInput,
    options?: AgentRuntimeReadOptions,
  ): Promise<AgentRuntimeQueuePage | null>;
  readQueuedPreview(
    input: AgentRuntimeRunInput,
    options?: AgentRuntimeReadOptions,
  ): Promise<AgentRuntimeQueuedPreview | null | undefined>;
  readRunMessage(input: AgentRuntimeRunInput): Promise<AgentRuntimeRunMessage | null | undefined>;
  subscribe(
    input: AgentRuntimeSessionTarget &
      Pick<AgentRuntimeObserveInput, "afterSequence" | "eventTypes" | "subagentTree" | "delivery">,
    listener: (event: AgentRuntimeSessionEvent) => void,
    options?: AgentRuntimeReadOptions,
  ): Promise<(() => void) | null>;
}

export type ChatBinding = Pick<KnownChat, "rootThreadId" | "projectId">;

export interface AgentRuntimeDirectReadOptions {
  /** This window's reader, or null when it has none. */
  readonly reader: () => AgentRuntimeReader | null;
  /** The Session binding already held by the window's chat lists. */
  readonly bindingOf: (sessionId: string) => ChatBinding | null;
}

export function createAgentRuntimeDirectReads(
  options: AgentRuntimeDirectReadOptions,
): AgentRuntimeDirectReads {
  /** Threads whose chats read through the Host, by the window's choice above. */
  const hosted = new Set<string>();

  const readerFor = (threadId: string | undefined) =>
    threadId && !hosted.has(threadId) ? options.reader() : null;

  /**
   * A refusal hands the chat to the Host from then on. A lost connection, or a new chat whose
   * Thread is not there yet, only sends this one read there; the next one asks the Runtime again.
   */
  const miss = (threadId: string, cause: unknown) => {
    if (cause instanceof AgentRuntimeReaderError && (cause.retryable || cause.reason === "missing"))
      return;
    hosted.add(threadId);
  };

  /** Runs one direct read; null asks the Host instead. */
  const attempt = async <T>(
    threadId: string,
    run: (reader: AgentRuntimeReader) => Promise<T | null>,
  ): Promise<T | null> => {
    const reader = readerFor(threadId);
    if (!reader) return null;
    try {
      const value = await run(reader);
      if (value === null) hosted.add(threadId);
      return value;
    } catch (cause) {
      miss(threadId, cause);
      return null;
    }
  };

  /** A chat whose Thread is missing or deleted here is the Host's to repair or explain. */
  const compose = (
    target: AgentRuntimeSessionTarget & { readonly threadId: string },
    binding: ChatBinding,
    snapshot: AgentRuntimeConversation["snapshot"],
    extra?: Pick<AgentRuntimeConversation, "waitingAdmissions">,
  ): AgentRuntimeConversation | null => {
    const thread = snapshot.projection.thread;
    if (
      thread.id !== target.threadId ||
      thread.deletedAt !== null ||
      thread.lineage.rootThreadId !== binding.rootThreadId ||
      (thread.id === binding.rootThreadId && thread.sideChat)
    )
      return null;
    return {
      ...extra,
      sessionId: target.sessionId,
      projectId: binding.projectId,
      threadId: target.threadId,
      snapshot,
    };
  };

  return {
    read: (target, background) => {
      const { threadId } = target;
      const binding = options.bindingOf(target.sessionId);
      if (!threadId || !binding?.rootThreadId) return Promise.resolve(null);
      return attempt(threadId, async (reader) =>
        compose(
          { ...target, threadId },
          binding,
          await reader.request("thread.snapshot", { threadId }, { background }),
        ),
      );
    },
    control: (target, background) => {
      const { threadId } = target;
      const binding = options.bindingOf(target.sessionId);
      // Requiring a live root is the Host's check; a plain control read is the window's.
      if (!threadId || target.requireActive || !binding?.rootThreadId) return Promise.resolve(null);
      return attempt(threadId, async (reader) => {
        const [snapshot, details] = await Promise.all([
          reader.request(
            "thread.control",
            {
              threadId,
              ...(target.runId === undefined ? {} : { runId: target.runId }),
              ...(target.requestId === undefined ? {} : { requestId: target.requestId }),
            },
            { background },
          ),
          reader.request("thread.read-details", { threadId, runLimit: 1 }, { background }),
        ]);
        return compose({ ...target, threadId }, binding, snapshot, {
          waitingAdmissions: details.waitingAdmissions,
        });
      });
    },
    history: (input) =>
      input.threadId
        ? attempt(input.threadId, (reader) =>
            reader.request("thread.history", {
              threadId: input.threadId!,
              cursor: input.cursor,
              ...(input.throughEntryId === undefined
                ? {}
                : { throughEntryId: input.throughEntryId }),
              ...(input.conversationOnly === undefined
                ? {}
                : { conversationOnly: input.conversationOnly }),
            }),
          )
        : Promise.resolve(null),
    promptIndex: (target) =>
      target.threadId
        ? attempt(target.threadId, (reader) =>
            reader.request("thread.prompt-index", { threadId: target.threadId! }),
          )
        : Promise.resolve(null),
    item: async (input) => {
      // A full item for copy or export can exceed what a reader answers; the Host serves it.
      if (!input.threadId || input.full) return undefined;
      const threadId = input.threadId;
      const reader = readerFor(threadId);
      if (!reader) return undefined;
      try {
        return await reader.request("thread.item", {
          threadId,
          itemId: input.itemId,
          ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
        });
      } catch (cause) {
        miss(threadId, cause);
        return undefined;
      }
    },
    readQueuePage: (input, priority) =>
      input.threadId
        ? attempt(input.threadId, (reader) =>
            reader.request(
              "thread.queue",
              {
                threadId: input.threadId!,
                ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
              },
              priority,
            ),
          )
        : Promise.resolve(null),
    readQueuedPreview: async (input, priority) => {
      if (!input.threadId) return undefined;
      const threadId = input.threadId;
      const reader = readerFor(threadId);
      if (!reader) return undefined;
      try {
        return await reader.request(
          "thread.queued-preview",
          { threadId, runId: input.runId },
          priority,
        );
      } catch (cause) {
        miss(threadId, cause);
        return undefined;
      }
    },
    readRunMessage: async (input) => {
      if (!input.threadId) return undefined;
      const threadId = input.threadId;
      const reader = readerFor(threadId);
      if (!reader) return undefined;
      try {
        return await reader.request("thread.run-message", { threadId, runId: input.runId });
      } catch (cause) {
        miss(threadId, cause);
        return undefined;
      }
    },
    subscribe: async (input, listener, priority) => {
      const { sessionId, threadId } = input;
      if (!threadId) return null;
      const reader = readerFor(threadId);
      if (!reader) return null;
      const address = { sessionId, threadId };
      let ended = false;
      // Once a subscription has asked for a reset it is over, whatever else arrives.
      const reset = (reason: "runtime-restarted" | "stream-failed") => {
        if (ended) return;
        ended = true;
        listener({ type: "reset-required", ...address, reason });
      };
      try {
        return await reader.observe(
          {
            threadId,
            ...(input.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }),
            ...(input.eventTypes === undefined ? {} : { eventTypes: input.eventTypes }),
            ...(input.subagentTree === undefined ? {} : { subagentTree: input.subagentTree }),
            ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
          },
          (observation) => {
            if (ended) return;
            if (observation.type === "closed") return reset("runtime-restarted");
            if (observation.type === "event.error") return reset("stream-failed");
            if (observation.type === "event")
              return listener({ type: "event", ...address, event: observation.event });
            if (observation.type === "event.resume")
              return listener({ type: "resume", ...address, resume: observation.resume });
            if (observation.type === "event.item-patch")
              listener({
                type: "item-patch",
                ...address,
                sequence: observation.sequence,
                patch: observation.patch,
              });
          },
          priority,
        );
      } catch (cause) {
        miss(threadId, cause);
        return null;
      }
    },
  };
}
