import {
  type ModelSelection,
  type ProviderInteractionMode,
  type ThreadId,
} from "@nodex/runtime-contracts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import { SIDE_CHAT_DEVELOPER_INSTRUCTIONS } from "./SideChat.ts";
import { subagentInstructions } from "./Instructions.ts";

interface SessionPrewarmInput {
  readonly threadId: ThreadId;
  readonly rootThreadId: ThreadId;
  readonly modelSelection?: ModelSelection;
  readonly interactionMode?: ProviderInteractionMode;
}

export const make = Effect.fnUntraced(function* () {
  const projections = yield* ProjectionStoreV2;
  const sessions = yield* ProviderSessionManagerV2;
  const policy = yield* RuntimePolicyV2;
  const host = yield* ExecutionHost.ExecutionHost;
  const warming = yield* FiberMap.make<ThreadId, void>();
  const startupSlots = yield* Semaphore.make(2);

  const prewarm = Effect.fnUntraced(function* (input: SessionPrewarmInput) {
    const thread = yield* projections.getThread(input.threadId);
    if (
      thread.lineage.rootThreadId !== input.rootThreadId ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      (thread.executionLocation && thread.executionLocation.hostId !== "local")
    )
      return;
    const isExecutionAllowed = Effect.gen(function* () {
      if (yield* projections.isExecutionPaused(input.rootThreadId)) return false;
      const current = yield* projections.getThread(input.threadId);
      if (current.archivedAt !== null || current.deletedAt !== null) return false;
      const root =
        current.id === input.rootThreadId
          ? current
          : yield* projections.getThread(input.rootThreadId);
      return root.archivedAt === null && root.deletedAt === null && !root.executionHandoff;
    });
    const isStillIdle = Effect.gen(function* () {
      if (!(yield* isExecutionAllowed)) return false;
      const { runs } = yield* projections.getThreadRecords(input.threadId, ["runs"], {
        runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
        runLimit: 1,
      });
      return runs.length === 0;
    });
    if (!(yield* isStillIdle) || thread.activeProviderThreadId === null) return;

    const records = yield* projections.getThreadRecords(
      thread.id,
      ["providerThreads", "providerSessions", "runs"],
      { providerThreadIds: [thread.activeProviderThreadId], runLimit: 1, runOrder: "desc" },
    );
    const providerThread = records.providerThreads[0];
    const providerSessionId = providerThread?.providerSessionId;
    const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
    const modelSelection = input.modelSelection ?? thread.modelSelection;
    const latest = records.runs[0];
    // A new native identity is allocated by ordinary send, after the planner has
    // resolved provider switches, transfers and any history that needs a handoff.
    if (
      !providerThread ||
      !providerSessionId ||
      !nativeThreadId ||
      providerThread.status === "closed" ||
      providerThread.providerInstanceId !== modelSelection.instanceId ||
      (providerThread.driver !== "claudeAgent" && providerThread.driver !== "codex") ||
      (thread.worktreePath === null && latest?.workspacePreparation?.type === "worktree") ||
      (latest && latest.ordinal > (providerThread.lastRunOrdinal ?? 0))
    )
      return;

    const appThread = {
      ...thread,
      interactionMode: input.interactionMode ?? thread.interactionMode,
    };
    const runtimePolicy = yield* policy.resolve({ thread: appThread, modelSelection });
    const resumeFromSession = records.providerSessions.find(({ id }) => id === providerSessionId);
    const loadHostPreparation = Effect.gen(function* () {
      const prepared = yield* (
        host.prepareThread?.({
          threadId: thread.id,
          providerInstanceId: modelSelection.instanceId,
          nativeDriver: providerThread.driver,
          cwd: runtimePolicy.cwd,
          prewarmRootThreadId: input.rootThreadId,
        }) ?? Effect.succeed(undefined)
      );
      const launch = prepared?.launch ?? {};
      if (!thread.sideChat) return launch;
      return {
        ...launch,
        instructions: [launch.instructions, SIDE_CHAT_DEVELOPER_INSTRUCTIONS]
          .filter(Boolean)
          .join("\n\n"),
      };
    });
    const nativeThreadHasTurns = yield* projections.hasNativeTurns({
      threadId: thread.id,
      providerThreadId: providerThread.id,
      nativeThreadId,
      sameNativeThread: true,
    });
    if (!(yield* isStillIdle)) return;
    yield* sessions.open({
      threadId: thread.id,
      providerSessionId,
      modelSelection,
      modelPolicyOrigin: "person",
      runtimePolicy,
      ...(resumeFromSession ? { resumeFromSession } : {}),
      initialNativeThreadId: nativeThreadId,
      ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
        ? {}
        : {
            initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
          }),
      prewarm: {
        appThread,
        threadId: thread.id,
        providerThread,
        modelSelection,
        runtimePolicy,
        nativeThreadHasTurns,
        loadHostPreparation,
        isStillIdle,
        isExecutionAllowed,
        ...(!thread.sideChat && host.orchestrationInstructions !== undefined
          ? {
              hostOrchestrationInstructions:
                thread.lineage.relationshipToParent === "subagent"
                  ? `${host.orchestrationInstructions}\n\n${subagentInstructions(thread.mayDelegate === false)}`
                  : host.orchestrationInstructions,
            }
          : {}),
      },
    });
  });

  return (input: SessionPrewarmInput) =>
    Effect.gen(function* () {
      const existing = FiberMap.getUnsafe(warming, input.threadId);
      if (Option.isSome(existing)) return yield* Fiber.join(existing.value);
      const attempt = yield* FiberMap.run(
        warming,
        input.threadId,
        startupSlots
          .withPermitsIfAvailable(1)(prewarm(input))
          .pipe(
            Effect.asVoid,
            Effect.timeout("20 seconds"),
            Effect.catchCause((cause) =>
              Effect.logDebug("Could not prewarm provider session", {
                threadId: input.threadId,
                cause,
              }),
            ),
          ),
        { startImmediately: false },
      );
      yield* Fiber.join(attempt);
    });
});
