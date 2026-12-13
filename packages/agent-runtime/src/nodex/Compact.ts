import { CommandId, MessageId, RunId, ThreadId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import { contextRecoveryMessageId } from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

/** Compaction is an ordinary, durable maintenance Run with fresh Turn authority. */
export const compactThread = Effect.fn("AgentRuntime.compactThread")(function* (input: {
  readonly threadId: ThreadId;
  readonly requestId: CommandId;
  readonly failedRunId?: RunId | undefined;
}) {
  const threads = yield* ThreadManagementService;
  const commandId = CommandId.make(
    input.failedRunId === undefined
      ? `host:thread.compact:${input.requestId}`
      : `context-recovery:${input.threadId}:${input.failedRunId}:compact`,
  );
  const messageId = MessageId.make(`message:thread.compact:${input.requestId}`);
  const receipt = yield* threads.dispatch(
    input.failedRunId === undefined
      ? {
          type: "message.dispatch",
          commandId,
          threadId: input.threadId,
          messageId,
          text: "/compact",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        }
      : {
          type: "run.context-recover",
          commandId,
          threadId: input.threadId,
          failedRunId: input.failedRunId,
        },
  );
  // Read from the projection, so a retry finds the Run after the command's events are pruned.
  const compactMessageId =
    input.failedRunId === undefined
      ? messageId
      : contextRecoveryMessageId(input.failedRunId, "compact");
  const { messages } = yield* threads.getThreadRecords(input.threadId, ["messages"], {
    messageIds: [compactMessageId],
  });
  const runId = messages[0]?.runId;
  if (runId == null)
    return yield* Effect.fail(new Error("Compaction was accepted without a durable Run."));
  return { commandId, messageId: compactMessageId, runId, sequence: receipt.sequence };
});
