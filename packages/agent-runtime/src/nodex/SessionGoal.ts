import { CommandId, ThreadId } from "@nodex/runtime-contracts";
import { IdAllocatorV2 } from "@nodex/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { readExecutionHandoff } from "../orchestration-v2/ExecutionHandoff.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";

export const SessionGoalInput = Schema.Struct({
  threadId: ThreadId,
  commandId: CommandId,
  action: Schema.Literals(["pause", "clear"]),
});
export type SessionGoalInput = typeof SessionGoalInput.Type;

export class SessionGoalError extends Schema.TaggedError<SessionGoalError>()("SessionGoalError", {
  reason: Schema.Literals(["unsupported", "unavailable"]),
  message: Schema.String,
}) {}

const unsupported = () =>
  new SessionGoalError({
    reason: "unsupported",
    message: "This Agent can’t control its goal this way.",
  });

export const make = Effect.gen(function* () {
  const store = yield* ProjectionStoreV2;
  const sessions = yield* ProviderSessionManagerV2;
  const policy = yield* RuntimePolicyV2;
  const commands = yield* ThreadCommandExecutor;
  const events = yield* EventSinkV2;
  const ids = yield* IdAllocatorV2;

  const control = Effect.fn("SessionGoal.control")(function* (input: SessionGoalInput) {
    const { threadId, commandId, action } = input;
    const thread = yield* store.getThread(threadId);
    if (thread.deletedAt || thread.archivedAt || (yield* readExecutionHandoff(store, threadId)))
      return yield* new SessionGoalError({
        reason: "unavailable",
        message: "This chat is unavailable.",
      });
    if (!thread.activeProviderThreadId) return { changed: false };
    const { providerThreads } = yield* store.getThreadRecords(threadId, ["providerThreads"], {
      providerThreadIds: [thread.activeProviderThreadId],
    });
    const providerThread = providerThreads[0];
    if (!providerThread) return { changed: false };
    // Refuse before starting a native process for an Agent without direct controls.
    if (providerThread.driver !== "codex") return yield* unsupported();
    if (!providerThread.nativeThreadRef?.nativeId || !providerThread.providerSessionId)
      return { changed: false };
    const { modelSelection } = thread;
    if (providerThread.providerInstanceId !== modelSelection.instanceId)
      return yield* new SessionGoalError({
        reason: "unavailable",
        message: "The chat’s Agent has changed.",
      });
    const runtimePolicy = yield* policy.resolve({ thread, modelSelection });
    const runtime = yield* sessions.open({
      threadId,
      providerSessionId: providerThread.providerSessionId,
      modelSelection,
      modelPolicyOrigin: "person",
      runtimePolicy,
      initialNativeThreadId: providerThread.nativeThreadRef.nativeId,
    });
    if (!runtime.controlGoal) return yield* unsupported();
    const { changed, goal } = yield* runtime.controlGoal({
      providerThread,
      action,
      modelSelection,
      runtimePolicy,
    });
    // A settled Run no longer consumes provider events. Commit the native reply even
    // if the Run settled while the request was in flight.
    const occurredAt = yield* DateTime.now;
    yield* events.writeProviderGoal(commandId, {
      id: yield* ids.allocate.event({ threadId, commandId }),
      type: "provider-thread.updated",
      threadId,
      driver: providerThread.driver,
      providerInstanceId: providerThread.providerInstanceId,
      occurredAt,
      payload: { ...providerThread, goal },
    });
    return { changed };
  });
  return (input: SessionGoalInput) => commands.withLock(input.threadId, control(input));
});
