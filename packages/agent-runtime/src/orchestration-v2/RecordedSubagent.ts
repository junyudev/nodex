import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { isProviderNativeSubagentThread, type ThreadId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

/**
 * Reads a provider-native subagent back by its own chat, for an adapter that has not met it yet.
 * Without a complete record there is nothing to go on with, and the caller treats it as unknown.
 * The provider's next report waits for the answer, so the wait has an end.
 */
export const readRecordedSubagent = Effect.fn("readRecordedSubagent")(
  function* (records: Pick<ProjectionStoreV2Shape, "getThreadRecords">, childThreadId: ThreadId) {
    const child = yield* records.getThreadRecords(childThreadId, [
      "providerThreads",
      "providerTurns",
    ]);
    const { parentThreadId } = child.thread.lineage;
    if (!isProviderNativeSubagentThread(child.thread) || parentThreadId === null) return undefined;
    const { subagents } = yield* records.getThreadRecords(parentThreadId, ["subagents"], {
      subagentChildThreadId: childThreadId,
    });
    const task = subagents.find(({ origin }) => origin === "provider_native");
    const providerThread = child.providerThreads.find(({ id }) => id === task?.providerThreadId);
    if (task === undefined || providerThread === undefined) return undefined;
    const { turnItems } = yield* records.getThreadRecords(parentThreadId, ["turnItems"], {
      turnItemTypes: ["subagent"],
    });
    const row = turnItems.find((item) => item.type === "subagent" && item.subagentId === task.id);
    if (row === undefined) return undefined;
    return {
      task,
      childThread: child.thread,
      providerThread,
      turnItemOrdinal: row.ordinal,
      lastTurnOrdinal: Math.max(0, ...child.providerTurns.map(({ ordinal }) => ordinal)),
    } satisfies ProviderAdapter.ProviderAdapterV2RecordedSubagent;
  },
  (effect, _records, childThreadId) =>
    effect.pipe(
      Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(undefined)),
      Effect.timeout("5 seconds"),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read an earlier subagent back.", {
          threadId: childThreadId,
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    ),
);
