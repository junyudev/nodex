import { readRecentRootRuns } from "./RecentRootRuns.ts";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { capReadback, READBACK_ACTION_TYPES } from "./RunReadback.ts";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import {
  derivePendingBackgroundWork,
  liveBackgroundWork,
} from "@nodex/runtime-shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { readSessionDetails } from "./SessionReadDetails.ts";
import { readTreeSessionAttention } from "./SessionAttention.ts";
import { readActivityRootIds, readRootActivity } from "./ExecutionActivity.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  explainExecutedSql,
  fullHistoryScans,
  HISTORICAL_RUN_COUNT,
  historyWideReads,
  seedUndecodableHistory,
} from "./testkit/HistoryPressure.ts";

const layer = ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

const fixture = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  let event = 0;
  const apply = (input: Record<string, unknown>) =>
    store.apply({
      id: EventId.make(`event:activity:${(event += 1)}`),
      occurredAt: now,
      ...input,
    } as never);
  const advanceThread = Effect.fnUntraced(function* (
    threadId: ThreadId,
    owner?: OrchestrationV2Run,
  ) {
    const occurredAt = DateTime.add(now, { minutes: 1 });
    yield* apply({
      type: "message.updated",
      threadId,
      occurredAt,
      payload: {
        id: MessageId.make(`progress:${threadId}`),
        threadId,
        runId: owner?.id ?? null,
        nodeId: owner?.rootNodeId ?? null,
        role: "assistant",
        text: "Still working.",
        attachments: [],
        streaming: true,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: occurredAt,
        updatedAt: occurredAt,
      },
    });
    return DateTime.formatIso(occurredAt);
  });
  const thread = Effect.fnUntraced(function* (
    id: string,
    parent?: ThreadId,
    overrides: Partial<OrchestrationV2AppThread> = {},
  ) {
    const threadId = ThreadId.make(id);
    const root = parent === undefined ? threadId : ThreadId.make(`root:${parent.split(":")[1]}`);
    const payload: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project:activity"),
      title: id,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage:
        parent === undefined
          ? { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId }
          : { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: root },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...overrides,
    };
    yield* apply({ type: "thread.created", threadId, payload });
    return threadId;
  });
  const run = Effect.fnUntraced(function* (
    threadId: ThreadId,
    status: OrchestrationV2Run["status"],
    overrides: Partial<OrchestrationV2Run> = {},
  ) {
    const ordinal = overrides.ordinal ?? 1;
    const runId = RunId.make(`run:${threadId}:${ordinal}`);
    const payload: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: NodeId.make(`node:${runId}`),
      activeAttemptId: null,
      status,
      requestedAt: now,
      startedAt: now,
      completedAt: status === "running" ? null : now,
      checkpointId: null,
      contextHandoffId: null,
      ...overrides,
    };
    yield* apply({ type: "run.updated", threadId, runId, payload });
    return payload;
  });
  const task = Effect.fnUntraced(function* (
    parent: OrchestrationV2Run,
    id: string,
    overrides: Partial<OrchestrationV2Subagent> = {},
  ) {
    const payload: OrchestrationV2Subagent = {
      id: NodeId.make(id),
      threadId: parent.threadId,
      runId: parent.id,
      parentNodeId: parent.rootNodeId!,
      origin: "app_owned",
      createdBy: "agent",
      driver,
      providerInstanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "Check the build.",
      title: null,
      model: null,
      status: "running",
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      ...overrides,
    };
    yield* apply({
      type: "subagent.updated",
      threadId: parent.threadId,
      runId: parent.id,
      nodeId: payload.id,
      payload,
    });
    return payload;
  });
  const attempt = (owner: OrchestrationV2Run, status: OrchestrationV2RunAttempt["status"]) =>
    apply({
      type: "run-attempt.updated",
      threadId: owner.threadId,
      runId: owner.id,
      payload: {
        id: owner.activeAttemptId!,
        runId: owner.id,
        attemptOrdinal: 1,
        rootNodeId: owner.rootNodeId!,
        providerInstanceId,
        providerThreadId: ProviderThreadId.make(`provider-thread:${owner.threadId}`),
        providerTurnId: null,
        reason: "initial",
        status,
        startedAt: now,
        completedAt: status === "running" ? null : now,
      } satisfies OrchestrationV2RunAttempt,
    });
  const request = (
    threadId: ThreadId,
    id: string,
    status: "pending" | "resolved",
    responseCapability: OrchestrationV2RuntimeRequest["responseCapability"] = { type: "message" },
    kind: OrchestrationV2RuntimeRequest["kind"] = "user_input",
  ) =>
    apply({
      type: "runtime-request.updated",
      threadId,
      payload: {
        id: RuntimeRequestId.make(id),
        nodeId: NodeId.make(`node:${id}`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind,
        status,
        responseCapability,
        createdAt: now,
        resolvedAt: status === "pending" ? null : now,
      },
    });
  const roster = (
    threadId: ThreadId,
    tasks: number | ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
    providerSuffix = "",
  ) =>
    apply({
      type: "provider-thread.updated",
      threadId,
      driver,
      providerInstanceId,
      payload: {
        id: ProviderThreadId.make(`provider-thread:${threadId}${providerSuffix}`),
        appThreadId: threadId,
        ownerNodeId: null,
        driver,
        providerInstanceId,
        providerSessionId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        pendingBackgroundTasks:
          typeof tasks === "number"
            ? Array.from({ length: tasks }, (_, index) => ({
                taskId: `background-${index}`,
                description: "Still running",
                kind: "command" as const,
              }))
            : tasks,
      },
    });
  const secret = (threadId: ThreadId, owner: OrchestrationV2Run | null, pending = true) =>
    apply({
      type: "turn-item.updated",
      threadId,
      payload: {
        id: TurnItemId.make(`secret:${threadId}`),
        threadId,
        runId: owner?.id ?? null,
        nodeId: owner?.rootNodeId ?? null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        type: "secret_request",
        status: pending ? "waiting" : "completed",
        title: "API key",
        label: "API key",
        reason: "Connect the service",
        secretStatus: pending ? "pending" : "saved",
        startedAt: now,
        completedAt: pending ? null : now,
        updatedAt: now,
      },
    });
  const toolItem = (
    threadId: ThreadId,
    owner: OrchestrationV2Run | null,
    type: "command_execution" | "dynamic_tool" | "subagent" = "command_execution",
    status: OrchestrationV2TurnItem["status"] = "running",
  ) => {
    const tool = {
      command_execution: { type: "command_execution", input: "vp run test" },
      dynamic_tool: { type: "dynamic_tool", toolName: "task_wait", input: {} },
      subagent: {
        type: "subagent",
        subagentId: NodeId.make(`task:${threadId}`),
        origin: "provider_native",
        driver,
        providerInstanceId,
        childThreadId: null,
        prompt: "Check the build.",
        result: null,
      },
    } as const;
    return apply({
      type: "turn-item.updated",
      threadId,
      payload: {
        id: TurnItemId.make(`${type}:${owner?.id ?? threadId}`),
        threadId,
        runId: owner?.id ?? null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status,
        title: null,
        startedAt: now,
        completedAt: status === "completed" ? now : null,
        updatedAt: now,
        ...tool[type],
      } satisfies OrchestrationV2TurnItem,
    });
  };
  return {
    thread,
    run,
    attempt,
    task,
    request,
    roster,
    secret,
    toolItem,
    now,
    apply,
    advanceThread,
  };
});

const activity = (rootThreadIds?: ReadonlyArray<string>) =>
  readRootActivity(rootThreadIds === undefined ? {} : { rootThreadIds }).pipe(
    Effect.map((page) =>
      Object.fromEntries(
        page.items.map((item) => [
          item.rootThreadId,
          {
            status: item.status,
            activeRunId: item.activeRunId,
            pendingRequestCount: item.pendingRequestCount,
            ...(item.ownStatus === undefined ? {} : { ownStatus: item.ownStatus }),
          },
        ]),
      ),
    ),
  );

it.effect("reports running, waiting and background roots and rolls descendants up", () =>
  Effect.gen(function* () {
    const { thread, run, task, request, roster, now, advanceThread, toolItem } = yield* fixture;
    const running = yield* thread("root:running");
    const runningRun = yield* run(running, "running");
    // A blocking wait leaves the root Run live while its delegated Thread produces output.
    const worker = yield* thread("child:running", running);
    yield* task(runningRun, "task:running", {
      childThreadId: worker,
      completionWake: "settled_only",
    });
    const workerRun = yield* run(worker, "running");
    const waiting = yield* thread("root:waiting");
    yield* run(waiting, "waiting");
    yield* request(waiting, "request:question", "pending");
    yield* request(waiting, "request:answered", "resolved");
    // The parent turn ended while its delegated child keeps working in its own Thread.
    const parent = yield* thread("root:background");
    const parentRun = yield* run(parent, "completed");
    const child = yield* thread("child:background", parent);
    yield* task(parentRun, "task:background", { childThreadId: child, completionWake: "always" });
    yield* run(child, "running");
    const nativeRoster = yield* thread("root:roster");
    yield* run(nativeRoster, "completed");
    yield* roster(nativeRoster, 2);
    const idle = yield* thread("root:idle");
    yield* run(idle, "completed");

    assert.deepEqual(yield* activity(), {
      "root:background": {
        // The child's active Run counts as running work in the root's tree.
        status: "running",
        activeRunId: null,
        pendingRequestCount: 0,
      },
      "root:roster": {
        status: "background",
        activeRunId: null,
        pendingRequestCount: 0,
      },
      "root:running": {
        status: "running",
        activeRunId: runningRun.id,
        pendingRequestCount: 0,
      },
      "root:waiting": {
        status: "waiting",
        activeRunId: RunId.make("run:root:waiting:1"),
        pendingRequestCount: 1,
      },
    });

    const read = readRootActivity({ rootThreadIds: [running] });
    assert.equal((yield* read).items[0]?.updatedAt, DateTime.formatIso(now));
    yield* toolItem(worker, workerRun);
    assert.isFalse((yield* read).items[0]?.quietExpected);
    yield* toolItem(running, runningRun, "dynamic_tool", "waiting");
    assert.isTrue((yield* read).items[0]?.quietExpected);
    const progressAt = yield* advanceThread(worker, workerRun);
    assert.equal((yield* read).items[0]?.updatedAt, progressAt);
    yield* toolItem(running, runningRun, "dynamic_tool", "completed");
    assert.isFalse((yield* read).items[0]?.quietExpected);
    yield* toolItem(running, runningRun, "subagent", "pending");
    assert.isTrue((yield* read).items[0]?.quietExpected);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "expects quiet while a delegated task waits out a usage limit and nothing else acts",
  () =>
    Effect.gen(function* () {
      const { thread, run, task, toolItem, attempt, now } = yield* fixture;
      const root = yield* thread("root:limited");
      const rootRun = yield* run(root, "running");
      const child = yield* thread("child:limited", root);
      const delegated = yield* task(rootRun, "task:limited", { childThreadId: child });
      const waiting = {
        delegatedTaskId: delegated.id,
        activeAttemptId: RunAttemptId.make("attempt:limited"),
        recovery: {
          kind: "usage_limit" as const,
          failure: {
            class: "usage_limit" as const,
            message: "Codex usage limit reached.",
            code: "usageLimitExceeded",
            retryable: false,
          },
          streakStartedAt: now,
          attempt: 1,
          maxAttempts: 3,
          nextAttemptAt: DateTime.add(now, { hours: 3 }),
        },
      };
      const childRun = yield* run(child, "running", waiting);
      yield* attempt(childRun, "failed");
      const quiet = Effect.gen(function* () {
        const activity = (yield* readRootActivity({ rootThreadIds: [root] })).items[0];
        const details = yield* readSessionDetails(root, 1, undefined, rootRun.id, true);
        assert.equal(details.scopedActivity?.quietExpected, activity?.quietExpected);
        return activity?.quietExpected;
      });
      // The parent still owes its own next step, so its silence can be a stall.
      assert.isFalse(yield* quiet);
      yield* toolItem(root, rootRun, "dynamic_tool", "waiting");
      assert.isTrue(yield* quiet);
      yield* toolItem(root, rootRun, "dynamic_tool", "completed");
      yield* run(root, "completed");
      assert.isTrue(yield* quiet);
      // The continued attempt keeps its recovery until the first output, but it owes progress again.
      yield* attempt(childRun, "running");
      assert.isFalse(yield* quiet);
    }).pipe(Effect.provide(layer)),
);

it.effect("only counts in-flight commands that belong to a live Run", () =>
  Effect.gen(function* () {
    const { thread, run, toolItem } = yield* fixture;
    const root = yield* thread("root:foreground-command");
    const retired = yield* run(root, "completed");
    yield* toolItem(root, retired);
    // Seen on its own, the finished Run still has its background command to wait for.
    const own = yield* readSessionDetails(root, 1, undefined, retired.id, true);
    assert.isTrue(own.scopedActivity?.quietExpected);
    const current = yield* run(root, "running", { ordinal: 2 });
    const read = readRootActivity({ rootThreadIds: [root] });
    assert.isFalse((yield* read).items[0]?.quietExpected);
    yield* toolItem(root, current, "command_execution", "pending");
    assert.isTrue((yield* read).items[0]?.quietExpected);
    yield* run(root, "waiting", { ordinal: current.ordinal });
    yield* toolItem(root, current, "command_execution", "waiting");
    assert.isTrue((yield* read).items[0]?.quietExpected);
    yield* toolItem(root, current, "command_execution", "completed");
    assert.isFalse((yield* read).items[0]?.quietExpected);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "lists only native background roster tasks across the root tree during foreground work",
  () =>
    Effect.gen(function* () {
      const { thread, run, roster, secret, advanceThread } = yield* fixture;
      const root = yield* thread("root:tasks");
      const rootRun = yield* run(root, "running");
      // The turn item that started a task ties it to that item's Run.
      yield* secret(root, rootRun, false);
      const child = yield* thread("child:tasks", root);
      const earlier = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
      const later = DateTime.makeUnsafe("2026-10-02T00:00:00.000Z");
      yield* roster(root, [
        {
          taskId: "shell",
          kind: "command",
          description: "Dev server",
          command: "vp run dev",
          stoppable: false,
          startedAt: later,
          turnItemId: TurnItemId.make(`secret:${root}`),
        },
        { taskId: "native-agent", kind: "subagent" },
      ]);
      // A prior provider thread's roster stays live even after a different thread owns the Run.
      yield* roster(root, [{ taskId: "old-provider", kind: "background_task" }], ":earlier");
      yield* roster(child, [
        { taskId: "monitor", kind: "monitor", command: "watch deploy", startedAt: earlier },
      ]);
      const result = yield* readRootActivity({ rootThreadIds: [root] });
      assert.equal(result.items[0]?.status, "running");
      assert.isFalse(result.items[0]?.quietExpected);
      assert.deepEqual(result.items[0]?.backgroundTasks, [
        {
          threadId: root,
          threadTitle: null,
          taskId: "old-provider",
          kind: "background_task",
          description: null,
          command: null,
          startedAt: null,
          runId: null,
        },
        {
          threadId: child,
          threadTitle: "child:tasks",
          taskId: "monitor",
          kind: "monitor",
          description: null,
          command: "watch deploy",
          startedAt: DateTime.formatIso(earlier),
          runId: null,
        },
        {
          threadId: root,
          threadTitle: null,
          taskId: "shell",
          kind: "command",
          description: "Dev server",
          command: "vp run dev",
          stoppable: false,
          startedAt: DateTime.formatIso(later),
          runId: rootRun.id,
        },
      ]);
      // A Thread can contribute through its provider roster alone.
      const progressAt = yield* advanceThread(child);
      assert.equal(
        (yield* readRootActivity({ rootThreadIds: [root] })).items[0]?.updatedAt,
        progressAt,
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("bounds each root to its oldest 25 tasks with a stable native-id tie break", () =>
  Effect.gen(function* () {
    const { thread, roster } = yield* fixture;
    const root = yield* thread("root:bounded");
    const child = yield* thread("child:bounded", root);
    const startedAt = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
    const tasks = Array.from({ length: 30 }, (_, index) => ({
      taskId: `task:${String(index).padStart(2, "0")}`,
      kind: "command" as const,
      startedAt,
    }));
    yield* roster(root, tasks.slice(15).reverse());
    yield* roster(child, tasks.slice(0, 15).reverse());
    const other = yield* thread("root:other");
    yield* roster(other, [
      ...Array.from({ length: 26 }, (_, index) => ({
        taskId: `agent:${index}`,
        kind: "subagent" as const,
      })),
      ...tasks.slice(0, 2),
    ]);
    const page = yield* readRootActivity({});
    const point = yield* readRootActivity({ rootThreadIds: [root] });
    const listed = page.items.find((item) => item.rootThreadId === root)!.backgroundTasks;
    assert.deepEqual(
      listed.map((task) => task.taskId),
      tasks.slice(0, 25).map((task) => task.taskId),
    );
    assert.deepEqual(point.items[0]?.backgroundTasks, listed);
    const otherActivity = page.items.find((item) => item.rootThreadId === other);
    assert.equal(otherActivity?.backgroundTasks.length, 2);
    assert.isTrue(otherActivity?.quietExpected);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "deduplicates task ids within a thread before bounding a root, while retaining the same id in a child",
  () =>
    Effect.gen(function* () {
      const { thread, roster } = yield* fixture;
      const root = yield* thread("root:dedupe");
      const child = yield* thread("child:dedupe", root);
      const task = { taskId: "shared", kind: "command" as const, command: "sleep 60" };
      yield* roster(root, [task]);
      yield* roster(root, [task], ":duplicate");
      yield* roster(child, [task]);
      const page = yield* readRootActivity({ rootThreadIds: [root] });
      assert.deepEqual(
        page.items[0]!.backgroundTasks.map(({ threadId, taskId }) => ({ threadId, taskId })),
        [
          { threadId: child, taskId: "shared" },
          { threadId: root, taskId: "shared" },
        ],
      );
    }).pipe(Effect.provide(layer)),
);

const liveCapability = {
  type: "live" as const,
  providerSessionId: ProviderSessionId.make("provider-session:activity"),
};

it.effect("waits on root input between working Runs and only live delegated approvals", () =>
  Effect.gen(function* () {
    const { thread, run, request } = yield* fixture;
    const root = yield* thread("root:asking");
    const ownRun = yield* run(root, "running");
    yield* request(root, "request:root", "pending");
    assert.deepEqual((yield* activity([root]))[root], {
      status: "running",
      activeRunId: ownRun.id,
      pendingRequestCount: 0,
    });
    // A waiting Run has ended its provider turn even while effects are draining.
    yield* run(root, "waiting");
    assert.deepEqual((yield* activity([root]))[root], {
      status: "waiting",
      activeRunId: ownRun.id,
      pendingRequestCount: 1,
    });
    yield* run(root, "completed");
    assert.deepEqual((yield* activity([root]))[root], {
      status: "waiting",
      activeRunId: null,
      pendingRequestCount: 1,
    });
    const child = yield* thread("child:asking", root);
    yield* run(child, "running");
    // A child's work does not hide its root's own unanswered question.
    assert.equal((yield* activity([root]))[root]?.status, "waiting");
    yield* request(root, "request:root", "resolved");
    yield* request(child, "request:child-async", "pending");
    yield* request(child, "request:child-live", "pending", liveCapability);
    assert.deepEqual((yield* activity([root]))[root], {
      status: "running",
      activeRunId: null,
      pendingRequestCount: 0,
    });
    yield* request(child, "request:approval", "pending", liveCapability, "command");
    assert.deepEqual((yield* activity([root]))[root], {
      status: "waiting",
      activeRunId: null,
      pendingRequestCount: 1,
    });
    yield* run(child, "waiting");
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 1);
    yield* run(child, "completed");
    assert.deepEqual(yield* activity([root]), {});
    // Root live questions and approvals remain attention even without a working Run.
    yield* request(root, "request:live", "pending", liveCapability);
    yield* request(root, "request:approval", "pending", liveCapability, "permission");
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 2);
    yield* run(root, "running", { ordinal: 2 });
    assert.equal((yield* activity([root]))[root]?.status, "waiting");
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["preparing", "starting", "running"] as const)(
  "keeps asynchronous root questions out of attention while %s",
  (status) =>
    Effect.gen(function* () {
      const { thread, run, request } = yield* fixture;
      const root = yield* thread("root:working");
      yield* run(root, status);
      yield* request(root, "request:async", "pending");
      assert.equal((yield* activity([root]))[root]?.status, "running");
      assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 0);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "excludes provider-native requests and internal requests but includes delegated elicitation",
  () =>
    Effect.gen(function* () {
      const { thread, run, request } = yield* fixture;
      const root = yield* thread("root:provider");
      const child = yield* thread("child:provider", root, { creationSource: "provider" });
      yield* run(child, "running");
      for (const kind of ["command", "mcp-elicitation", "user_input"] as const)
        yield* request(child, `request:native:${kind}`, "pending", liveCapability, kind);
      for (const kind of ["auth_refresh", "dynamic_tool_call"] as const)
        yield* request(root, `request:internal:${kind}`, "pending", liveCapability, kind);
      assert.deepEqual((yield* activity([root]))[root], {
        status: "running",
        activeRunId: null,
        pendingRequestCount: 0,
      });
      const delegated = yield* thread("child:delegated", root);
      yield* run(delegated, "running");
      yield* request(
        delegated,
        "request:elicitation",
        "pending",
        liveCapability,
        "mcp-elicitation",
      );
      assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 1);
    }).pipe(Effect.provide(layer)),
);

it.effect("counts root secret cards only while their owning Run is live", () =>
  Effect.gen(function* () {
    const { thread, run, secret } = yield* fixture;
    const root = yield* thread("root:secret");
    const owner = yield* run(root, "running");
    yield* secret(root, owner);
    assert.equal((yield* activity([root]))[root]?.status, "waiting");
    yield* secret(root, owner, false);
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 0);
    yield* secret(root, owner);
    yield* run(root, "completed");
    assert.deepEqual(yield* activity([root]), {});
    // A card from a finished Run does not attach to a newer Run.
    yield* run(root, "running", { ordinal: 2 });
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 0);
    const child = yield* thread("child:secret", root);
    yield* secret(child, yield* run(child, "running"));
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 0);
    const unbound = yield* thread("root:unbound-secret");
    yield* secret(unbound, null);
    assert.deepEqual(yield* activity([unbound]), {});
  }).pipe(Effect.provide(layer)),
);

it.effect("rolls hidden side-chat attention to its source when its own Thread waits", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { thread, run, request, secret } = yield* fixture;
    const root = yield* thread("root:source");
    const sideChat = { sourceThreadId: root, sourceRunId: null, nativeFork: false };
    const side = yield* thread("side:source", undefined, { sideChat });
    assert.deepEqual(
      (yield* store.getHostToolAuthorityContext(side, null)).thread.sideChat,
      sideChat,
    );
    assert.isUndefined((yield* store.getHostToolAuthorityContext(root, null)).thread.sideChat);
    // The Host decides what a turn is told from this read, so it must know what the chat leaves out.
    const ownPrompt = yield* thread("root:own-prompt", undefined, {
      systemPrompt: { name: "Mine", text: "Mine", nodex: false, mods: true, instructions: true },
    });
    assert.deepEqual(
      (yield* store.getHostToolAuthorityContext(ownPrompt, null)).thread.systemPrompt,
      {
        nodex: false,
        instructions: true,
      },
    );
    assert.isNull((yield* store.getHostToolAuthorityContext(root, null)).thread.systemPrompt);
    yield* run(root, "running");
    yield* run(side, "running");
    yield* request(side, "request:side", "pending");
    assert.equal((yield* activity([root]))[root]?.status, "running");
    yield* run(side, "waiting");
    for (const id of [root, side])
      assert.equal((yield* activity([id]))[id]?.pendingRequestCount, 1);
    yield* run(side, "completed");
    assert.include((yield* activity([root]))[root], {
      status: "waiting",
      ownStatus: "running",
      pendingRequestCount: 1,
    });
    assert.isUndefined((yield* activity([side]))[side]?.ownStatus);
    yield* request(side, "request:side", "resolved");
    assert.equal((yield* activity([root]))[root]?.status, "running");
    assert.isUndefined((yield* activity([root]))[root]?.ownStatus);
    yield* request(side, "request:side-live", "pending", liveCapability);
    yield* request(side, "request:side-approval", "pending", liveCapability, "permission");
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 2);
    yield* run(side, "running");
    yield* secret(side, yield* run(side, "running"));
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 3);
    assert.sameMembers(yield* readActivityRootIds(side), [side, root]);
    const own = (yield* readRootActivity({ rootThreadIds: [side] })).items[0];
    assert.equal(own?.sideChatSourceThreadId, root);
  }).pipe(Effect.provide(layer)),
);

it.effect("follows nested side-chat sources through a delegated conversation's root", () =>
  Effect.gen(function* () {
    const { thread, run, request } = yield* fixture;
    const root = yield* thread("root:nested");
    const child = yield* thread("child:nested", root);
    const side = yield* thread("side:nested", undefined, {
      sideChat: { sourceThreadId: child, sourceRunId: null, nativeFork: false },
    });
    const nested = yield* thread("side:inner", undefined, {
      sideChat: { sourceThreadId: side, sourceRunId: null, nativeFork: false },
    });
    yield* request(nested, "request:nested", "pending");
    yield* request(nested, "request:nested-second", "pending");
    for (const id of [root, side, nested])
      assert.equal((yield* activity([id]))[id]?.pendingRequestCount, 2);
    assert.equal((yield* activity([root]))[root]?.ownStatus, "idle");
    assert.sameMembers(yield* readActivityRootIds(nested), [root, side, nested]);
    const delegated = yield* thread("child:side", side, {
      lineage: { parentThreadId: side, relationshipToParent: "subagent", rootThreadId: side },
    });
    yield* run(delegated, "running");
    yield* request(delegated, "request:delegated", "pending", liveCapability, "command");
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 3);
    // The side chat's own delegated work asks through the side chat itself.
    assert.equal((yield* activity([side]))[side]?.ownStatus, "waiting");
    yield* run(delegated, "completed");
    assert.equal((yield* activity([root]))[root]?.pendingRequestCount, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("held delegated follow-ups stop contributing work and wake activity until resumed", () =>
  Effect.gen(function* () {
    const { thread, run, task, apply, now } = yield* fixture;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const parent = yield* thread("root:held");
    const parentRun = yield* run(parent, "completed");
    const child = yield* thread("child:held", parent);
    yield* run(child, "interrupted");
    const followup = yield* task(parentRun, "task:held", {
      childThreadId: child,
      status: "pending",
      completionWake: "always",
    });
    yield* apply({
      type: "turn-item.updated",
      threadId: parent,
      runId: parentRun.id,
      payload: {
        id: TurnItemId.make("item:held"),
        type: "subagent",
        threadId: parent,
        runId: parentRun.id,
        nodeId: followup.id,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "pending",
        title: "Follow up",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        subagentId: followup.id,
        origin: "app_owned",
        driver,
        providerInstanceId,
        childThreadId: child,
        prompt: followup.prompt,
        result: null,
      },
    });
    const queued = yield* run(child, "queued", {
      ordinal: 2,
      delegatedTaskId: followup.id,
      queueHeld: true,
    });
    const read = readRootActivity({ rootThreadIds: [parent] });
    assert.deepEqual((yield* read).items, []);
    assert.deepEqual((yield* store.getThreadShell(parent))?.pendingBackgroundTasks, []);
    yield* run(child, "queued", { ...queued, queueHeld: false });
    assert.include((yield* read).items[0], { rootThreadId: parent, hasWork: true });
    assert.include((yield* store.getThreadShell(parent))?.pendingBackgroundTasks?.[0], {
      kind: "subagent",
      childThreadId: child,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a finished parent in the background until its delegated result wakes it", () =>
  Effect.gen(function* () {
    const { thread, run, task, now, advanceThread } = yield* fixture;
    const parent = yield* thread("root:wake");
    const parentRun = yield* run(parent, "completed");
    const child = yield* thread("child:wake", parent);
    // A wait-mode child returns through its blocking call and never wakes the parent.
    const waited = yield* task(parentRun, "task:waited", {
      childThreadId: yield* thread("child:waited", parent),
      completionWake: "settled_only",
    });
    // The waited child is live work, so the root is in the background while it runs.
    assert.equal((yield* activity(["root:wake"]))["root:wake"]?.status, "background");
    yield* task(parentRun, "task:waited", { ...waited, status: "completed", result: "done" });

    const live = yield* task(parentRun, "task:wake", {
      childThreadId: child,
      completionWake: "always",
    });
    assert.deepEqual((yield* activity(["root:wake"]))["root:wake"], {
      status: "background",
      activeRunId: null,
      pendingRequestCount: 0,
    });
    const read = readRootActivity({ rootThreadIds: [parent] });
    assert.equal((yield* read).items[0]?.updatedAt, DateTime.formatIso(now));
    const progressAt = yield* advanceThread(child);
    assert.equal((yield* read).items[0]?.updatedAt, progressAt);

    // The finished child's result is claimed for an open delivery: the root still resumes.
    yield* task(parentRun, "task:wake", {
      ...live,
      status: "completed",
      completionDelivery: { state: "claimed", observedByRunId: null },
    });
    yield* run(parent, "completed", {
      ...parentRun,
      delegatedCompletion: {
        disposition: "open",
        nextGeneration: 2,
        delivery: { generation: 1, messageId: MessageId.make("message:wake"), taskIds: [live.id] },
      },
    });
    assert.equal((yield* activity(["root:wake"]))["root:wake"]?.status, "background");

    // Once delivered and the cohort settles, the root is idle and absent.
    yield* task(parentRun, "task:wake", {
      ...live,
      status: "completed",
      completionDelivery: { state: "delivered", observedByRunId: null },
    });
    yield* run(parent, "completed", {
      ...parentRun,
      delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: null },
    });
    assert.deepEqual(yield* activity(["root:wake"]), {});
  }).pipe(Effect.provide(layer)),
);

it.effect("includes progress from a provider-native subagent with no Runtime Run", () =>
  Effect.gen(function* () {
    const { thread, run, task, now, advanceThread, roster, toolItem } = yield* fixture;
    const parent = yield* thread("root:native");
    const parentRun = yield* run(parent, "running");
    const child = yield* thread("child:native", parent, {
      createdBy: "agent",
      creationSource: "provider",
    });
    yield* task(parentRun, "task:native", { childThreadId: child, origin: "provider_native" });
    yield* toolItem(parent, parentRun, "subagent");
    yield* toolItem(child, null);
    yield* roster(parent, [{ taskId: "native-agent", kind: "subagent" }]);

    const read = readRootActivity({ rootThreadIds: [parent] });
    assert.equal((yield* read).items[0]?.updatedAt, DateTime.formatIso(now));
    assert.isFalse((yield* read).items[0]?.quietExpected);
    const progressAt = yield* advanceThread(child);
    assert.equal((yield* read).items[0]?.updatedAt, progressAt);
    yield* roster(child, [{ taskId: "monitor", kind: "monitor" }]);
    assert.isTrue((yield* read).items[0]?.quietExpected);
    yield* roster(child, [{ taskId: "background", kind: "background_task" }]);
    assert.isTrue((yield* read).items[0]?.quietExpected);
  }).pipe(Effect.provide(layer)),
);

it.effect("pages non-idle roots by cursor", () =>
  Effect.gen(function* () {
    const { thread, run } = yield* fixture;
    for (const name of ["a", "b", "c"]) yield* run(yield* thread(`root:${name}`), "running");
    const first = yield* readRootActivity({ limit: 2 });
    assert.deepEqual(
      first.items.map((item) => item.rootThreadId),
      ["root:a", "root:b"],
    );
    const second = yield* readRootActivity({ limit: 2, cursor: first.nextCursor! });
    assert.deepEqual(
      second.items.map((item) => item.rootThreadId),
      ["root:c"],
    );
    assert.isNull(second.nextCursor);
  }).pipe(Effect.provide(layer)),
);

it.effect("reads only the latest terminal Run of each root within the window", () =>
  Effect.gen(function* () {
    const { thread, run, now } = yield* fixture;
    const at = (minutes: number) =>
      minutes < 0 ? DateTime.subtract(now, { minutes: -minutes }) : DateTime.add(now, { minutes });
    const root = yield* thread("root:recent");
    const newer = yield* thread("root:newer");
    const stillRunning = yield* thread("root:running");
    const expired = yield* thread("root:expired");
    const child = yield* thread("child:recent", root);
    yield* run(root, "completed");
    yield* run(root, "failed", { ordinal: 2, completedAt: at(1) });
    yield* run(root, "rolled_back", { ordinal: 3, completedAt: at(3) });
    yield* run(newer, "interrupted", { completedAt: at(2) });
    yield* run(stillRunning, "completed");
    yield* run(stillRunning, "running", { ordinal: 2 });
    yield* run(expired, "completed", { completedAt: at(-1) });
    yield* run(child, "completed", { completedAt: at(3) });
    const since = DateTime.formatIso(now);
    const page = yield* readRecentRootRuns({ since });
    assert.deepEqual(
      page.items.map(({ rootThreadId, status }) => [rootThreadId, status]),
      [
        [newer, "interrupted"],
        [root, "failed"],
      ],
    );
    const { completedAt, runId } = page.items[0]!;
    const older = yield* readRecentRootRuns({ since, before: { completedAt, runId } });
    assert.deepEqual(
      older.items.map((item) => item.rootThreadId),
      [root],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("reads activity from live-state indexes only at 10,000 historical Runs", () =>
  Effect.gen(function* () {
    const { thread, run, roster, request, secret, now, toolItem } = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    const live = yield* thread("root:live");
    yield* seedUndecodableHistory({ threadId: live, at: DateTime.formatIso(now) });
    // Orphaned in-flight items on this same Thread must stay outside the live Run's index range.
    yield* sql`UPDATE orchestration_v2_projection_turn_items
      SET type = 'command_execution', status = 'running' WHERE thread_id = ${live}`;
    const owner = yield* run(live, "running", { ordinal: HISTORICAL_RUN_COUNT + 1 });
    yield* toolItem(live, owner);
    yield* roster(live, 1);
    yield* request(live, "request:pressure", "pending");
    yield* secret(live, owner);
    const side = yield* thread("side:pressure", undefined, {
      sideChat: { sourceThreadId: live, sourceRunId: null, nativeFork: false },
    });
    yield* request(side, "request:pressure-side", "pending");
    const ancestry = yield* explainExecutedSql(readActivityRootIds(side));
    const page = yield* explainExecutedSql(readRootActivity({}));
    const point = yield* explainExecutedSql(readRootActivity({ rootThreadIds: ["root:live"] }));
    assert.deepEqual(
      page.result.items.map((item) => item.rootThreadId),
      ["root:live", "side:pressure"],
    );
    assert.deepEqual(
      point.result.items.map((item) => item.rootThreadId),
      ["root:live"],
    );
    assert.equal(page.result.items[0]?.backgroundTasks[0]?.taskId, "background-0");
    for (const read of [page, point]) {
      assert.lengthOf(
        read.plans.flatMap(({ plan }) =>
          plan.filter(({ detail }) =>
            /^SEARCH tool_item USING (?:COVERING )?INDEX orchestration_v2_execution_live_items_idx \(thread_id=\? AND run_id=\?\)$/.test(
              detail,
            ),
          ),
        ),
        2,
        "both tool lookups seek by Thread and Run in the live-item index",
      );
      assert.isTrue(
        read.plans.some(({ plan }) =>
          plan.some(({ detail }) =>
            /^SEARCH child USING (?:COVERING )?INDEX \S+ \(thread_id=\?\)/.test(detail),
          ),
        ),
        "child Thread progress uses an indexed lookup by Thread ID",
      );
    }
    for (const { plan } of [...page.plans, ...point.plans, ...ancestry.plans]) {
      // Window/aggregate subqueries consume only the indexed live facts above. With the page's
      // row limit in the statement, the planner may join the per-root task aggregate by scan; it
      // holds at most one row per root on the page.
      const boundedSubqueries = plan.flatMap(({ detail }) =>
        /^SCAN \(subquery-\d+\)$/.test(detail) ? [detail.slice(5)] : [],
      );
      assert.deepEqual(
        fullHistoryScans(plan, [
          "facts",
          "rooted",
          "task",
          "activity",
          "attention",
          "activity_facts",
          "roots",
          "roster_tasks",
          "ranked_tasks",
          "background_tasks",
          ...boundedSubqueries,
        ]),
        [],
      );
    }
    assert.deepEqual(historyWideReads([...page.plans, ...point.plans, ...ancestry.plans]), []);
  }).pipe(Effect.provide(layer)),
);

it("deduplicates a terminal roster and active command by their projected item identity", () => {
  const threadId = ThreadId.make("thread:codex-dedupe");
  const turnItemId = TurnItemId.make("item:codex-terminal");
  const task = { taskId: "process-42", kind: "command" as const, turnItemId, command: "sleep 60" };
  const providerThreads = [
    {
      id: ProviderThreadId.make("provider:codex-one"),
      appThreadId: threadId,
      pendingBackgroundTasks: [task],
    },
    {
      id: ProviderThreadId.make("provider:codex-two"),
      appThreadId: threadId,
      pendingBackgroundTasks: [{ ...task, taskId: "duplicate" }],
    },
  ];
  assert.deepEqual(liveBackgroundWork({ thread: { id: threadId }, providerThreads }), [task]);
  assert.deepEqual(
    derivePendingBackgroundWork({
      latestRun: { id: RunId.make("run:codex-terminal"), ordinal: 1, status: "completed" },
      providerThreads,
      turnItems: [
        {
          id: turnItemId,
          type: "command_execution",
          status: "running",
          title: null,
          nativeItemRef: { nativeId: "native-command-item" },
        },
      ],
    }),
    [task],
  );
});

it.effect("lists a settled Codex terminal as Session background activity using its command", () =>
  Effect.gen(function* () {
    const { thread, run, roster } = yield* fixture;
    const root = yield* thread("root:codex-terminal");
    yield* run(root, "completed");
    const startedAt = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
    yield* roster(root, [
      {
        taskId: "native-command-item",
        kind: "command",
        command: "npm run dev",
        startedAt,
        turnItemId: TurnItemId.make("item:codex-terminal"),
      },
    ]);
    const result = yield* readRootActivity({ rootThreadIds: [root] });
    assert.equal(result.items[0]?.status, "background");
    assert.isTrue(result.items[0]?.quietExpected);
    assert.deepEqual(result.items[0]?.backgroundTasks, [
      {
        threadId: root,
        threadTitle: null,
        taskId: "native-command-item",
        kind: "command",
        description: null,
        command: "npm run dev",
        startedAt: DateTime.formatIso(startedAt),
        // Its turn item is not projected, so the task names no Run.
        runId: null,
      },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("rolls approval flags and action prompts through delegated tasks and side chats", () =>
  Effect.gen(function* () {
    const { thread, run, request, apply, now, roster } = yield* fixture;
    const root = yield* thread("root:approval-notifications");
    const child = yield* thread("child:approval-notifications", root);
    yield* run(child, "waiting");
    const side = yield* thread("side:approval-notifications", undefined, {
      sideChat: { sourceThreadId: root, sourceRunId: null, nativeFork: false },
    });
    yield* roster(side, 1);
    for (const [owner, id, prompt] of [
      [child, "approval:child", "git push origin main"],
      [side, "approval:side", "Write /outside/config.json"],
    ] as const) {
      yield* request(owner, id, "pending", liveCapability, "command");
      yield* apply({
        type: "turn-item.updated",
        threadId: owner,
        payload: {
          id: TurnItemId.make(`item:${id}`),
          threadId: owner,
          runId: null,
          nodeId: NodeId.make(`node:${id}`),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "approval_request",
          requestId: RuntimeRequestId.make(id),
          requestKind: "command",
          prompt,
        },
      });
    }
    const read = () =>
      readRootActivity({ rootThreadIds: [root] }).pipe(Effect.map((page) => page.items[0]));
    const combined = yield* read();
    assert.isFalse(combined?.quietExpected);
    const sideActivity = yield* readRootActivity({ rootThreadIds: [side] });
    assert.isTrue(sideActivity.items[0]?.quietExpected);
    assert.deepEqual(combined?.activeFlags, ["waitingOnApproval"]);
    assert.equal(combined?.pendingRequestCount, 2);
    assert.equal(combined?.approvalPrompt, "git push origin main");
    yield* request(child, "approval:child", "resolved", liveCapability, "command");
    assert.equal((yield* read())?.approvalPrompt, "Write /outside/config.json");
    yield* request(side, "approval:side", "resolved", liveCapability, "command");
    yield* request(root, "question:root", "pending", liveCapability);
    assert.deepEqual((yield* read())?.activeFlags, ["waitingOnUserInput"]);
    assert.isNull((yield* read())?.approvalPrompt);
  }).pipe(Effect.provide(layer)),
);

/** Committed provider items, with a distinct message node sharing the current execution root. */
const readbackFixture = Effect.gen(function* () {
  const f = yield* fixture;
  const threadId = yield* f.thread("root:readback");
  const run = yield* f.run(threadId, "running", {
    startedByPerson: true,
    modelPolicyOrigin: "person",
  });
  const node = (id: string, root = run.rootNodeId, owner = threadId) =>
    f.apply({
      type: "node.updated",
      threadId: owner,
      payload: {
        id: NodeId.make(id),
        threadId: owner,
        runId: run.id,
        rootNodeId: root,
        parentNodeId: root,
        kind: "assistant_message",
        status: "completed",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        ordinalWithinParent: 1,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: f.now,
        completedAt: f.now,
      },
    });
  const item = Effect.fnUntraced(function* (
    id: string,
    ordinal: number,
    fields: Record<string, unknown> = {},
    root = run.rootNodeId,
    owner = threadId,
  ) {
    yield* node(`node:${id}`, root, owner);
    yield* f.apply({
      type: "turn-item.updated",
      threadId: owner,
      payload: {
        id: TurnItemId.make(id),
        threadId: owner,
        runId: run.id,
        nodeId: NodeId.make(`node:${id}`),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: f.now,
        completedAt: f.now,
        updatedAt: f.now,
        type: "assistant_message",
        messageId: MessageId.make(`message:${id}`),
        text: "I'll inspect the failing boundary first.",
        streaming: false,
        ...fields,
      },
    });
  });
  const read = readRootActivity({ rootThreadIds: [threadId] }).pipe(
    Effect.map((page) => page.items[0]?.readback ?? null),
  );
  return { ...f, threadId, ownerRun: run, item, read };
});

it.effect(
  "readback accepts completed commentary, preserves the first statement and clears with the active Run",
  () =>
    Effect.gen(function* () {
      const f = yield* readbackFixture;
      yield* f.item("opening", 1, {
        responseKind: "commentary",
        streaming: true,
        status: "running",
      });
      assert.isNull(yield* f.read);
      yield* f.item("opening", 1, { responseKind: "commentary" });
      const first = yield* f.read;
      assert.deepEqual(first, {
        runId: f.ownerRun.id,
        itemId: "opening",
        text: "I'll inspect the failing boundary first.",
        startedByPerson: true,
      });
      yield* f.item("second", 2, { responseKind: "commentary", text: "A different statement." });
      yield* f.item("opening", 1, { responseKind: "commentary", text: "Revised provider text" });
      assert.deepEqual(yield* f.read, first);
      // Lifecycle snapshots planned before the item committed cannot erase its readback.
      yield* f.run(f.threadId, "waiting", { startedByPerson: true });
      assert.deepEqual(yield* f.read, first);
      yield* f.run(f.threadId, "completed");
      assert.isNull(yield* f.read);
      yield* f.run(f.threadId, "running", { ordinal: 2 });
      assert.isNull(yield* f.read);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "unknown messages need later root action evidence; reasoning and proposed plans do not qualify",
  () =>
    Effect.gen(function* () {
      const f = yield* readbackFixture;
      yield* f.item("unknown", 1);
      yield* f.item("reasoning", 2, { type: "reasoning", text: "Think carefully." });
      yield* f.item("plan", 3, { type: "proposed_plan", planId: "plan", markdown: "Inspect it." });
      assert.isNull(yield* f.read);
      yield* f.item("action", 6, { type: "command_execution", status: "running", input: "pwd" });
      assert.equal((yield* f.read)?.itemId, "unknown");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "readback excludes final answers, structured questions, whitespace and late terminal messages",
  () =>
    Effect.gen(function* () {
      const f = yield* readbackFixture;
      yield* f.item("final", 1, { responseKind: "final" });
      yield* f.item("blank", 2, { responseKind: "commentary", text: " \n\t" });
      yield* f.item("structured-question", 4, {
        type: "user_input_request",
        requestId: "question",
        questions: [],
      });
      yield* f.item("action", 5, { type: "command_execution", input: "pwd" });
      assert.isNull(yield* f.read);
      yield* f.run(f.threadId, "completed");
      yield* f.item("late", 6, { responseKind: "commentary" });
      yield* f.run(f.threadId, "running");
      assert.isNull(yield* f.read);
    }).pipe(Effect.provide(layer)),
);

it.effect("an answer-only Run has no readback", () =>
  Effect.gen(function* () {
    const f = yield* readbackFixture;
    yield* f.item("answer", 1);
    yield* f.run(f.threadId, "completed");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    assert.equal(
      (yield* store.getThreadRecords(f.threadId, ["runs"])).runs[0]?.readback,
      undefined,
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "child, provider-native child and superseded execution items cannot speak for the Run",
  () =>
    Effect.gen(function* () {
      const f = yield* readbackFixture;
      const child = yield* f.thread("child:readback", f.threadId);
      yield* f.item("delegated", 1, { responseKind: "commentary" }, f.ownerRun.rootNodeId, child);
      yield* f.item(
        "native-child",
        2,
        { responseKind: "commentary" },
        NodeId.make("native-child-root"),
      );
      yield* f.item(
        "superseded",
        3,
        { responseKind: "commentary" },
        NodeId.make("old-attempt-root"),
      );
      yield* f.item("root-opening", 4);
      yield* f.item(
        "child-action",
        5,
        { type: "command_execution", input: "pwd" },
        NodeId.make("native-child-root"),
      );
      assert.isNull(yield* f.read);
      yield* f.item("root-action", 6, {
        type: "dynamic_tool",
        toolName: "delegate_task",
        input: {},
      });
      assert.equal((yield* f.read)?.itemId, "root-opening");
    }).pipe(Effect.provide(layer)),
);

it.effect("readback caps Markdown at a word boundary and never splits a surrogate pair", () =>
  Effect.gen(function* () {
    const f = yield* readbackFixture;
    yield* f.item("long", 1, { responseKind: "commentary", text: "First inspect. ".repeat(400) });
    const text = (yield* f.read)!.text;
    assert.isAtMost(text.length, 4_000);
    assert.isTrue(text.endsWith("…"));
    assert.isTrue("First inspect. ".repeat(400).startsWith(text.slice(0, -1)));
    assert.equal(capReadback("a".repeat(3_998) + "😀" + "b".repeat(20)), "a".repeat(3_998) + "…");
  }).pipe(Effect.provide(layer)),
);

it.effect("readback survives closing and reopening the execution database mid-Run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-readback-" });
      const onDatabase = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.scoped(
          effect.pipe(
            Effect.provide(
              Layer.fresh(
                ProjectionStore.layer.pipe(
                  Layer.provideMerge(SqlitePersistence.layerFromPath(`${home}/runtime.sqlite`)),
                ),
              ),
            ),
          ),
        );
      const expected = yield* onDatabase(
        Effect.gen(function* () {
          const f = yield* readbackFixture;
          yield* f.item("durable-opening", 1);
          yield* f.item("durable-action", 2, { type: "command_execution", input: "pwd" });
          return yield* f.read;
        }),
      );
      const page = yield* onDatabase(readRootActivity({ rootThreadIds: ["root:readback"] }));
      assert.deepEqual(page.items[0]?.readback, expected);
      assert.equal(expected?.itemId, "durable-opening");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(READBACK_ACTION_TYPES)(
  "%s is action evidence for an unknown opening statement",
  (type) =>
    Effect.gen(function* () {
      const f = yield* readbackFixture;
      yield* f.item("unknown", 1);
      yield* f.item("action", 2, {
        type,
        input: type === "command_execution" ? "pwd" : {},
        fileName: "file.ts",
        subagentId: "task",
        origin: "app_owned",
        driver: "codex",
        providerInstanceId: "codex",
        childThreadId: null,
        prompt: "Review",
        result: null,
        targetThreadId: "other",
        targetRunId: null,
        targetProviderInstanceId: "codex",
        targetModel: "gpt",
        toolName: "tool",
        planId: "plan",
        steps: [],
      });
      assert.equal((yield* f.read)?.itemId, "unknown");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rolls a grandchild handoff and live child approval into root activity and Page attention with bounded reads",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const root = yield* f.thread("root:question-tree");
      const child = yield* f.thread("child:question-tree", root);
      const grandchild = yield* f.thread("grandchild:question-tree", child, {
        lineage: { parentThreadId: child, relationshipToParent: "subagent", rootThreadId: root },
      });
      yield* f.run(root, "running", { ordinal: 10_001 });
      yield* f.run(child, "running");
      yield* f.request(grandchild, "tree:question", "pending");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      {
        const activity = (yield* readRootActivity({ rootThreadIds: [root] })).items[0]!;
        assert.equal(activity.pendingRequestCount, 0);
        assert.deepEqual((yield* readSessionDetails(root, 1)).pendingRequests, []);
      }
      const request = (yield* store.getRuntimeRequest(
        grandchild,
        RuntimeRequestId.make("tree:question"),
      ))!;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,ordinal,type,status,updated_at,payload_json)
        VALUES('tree:item',${grandchild},${request.nodeId},1,'user_input_request','waiting',${DateTime.formatIso(f.now)},
          ${JSON.stringify({ requestId: request.id, questions: [{ id: "choice", header: "Scope", question: "Which sources?", options: [] }] })})`;
      yield* f.apply({
        type: "runtime-request.updated",
        threadId: grandchild,
        payload: {
          ...request,
          questionHandoff: { at: DateTime.formatIso(f.now), reason: "unresolved" },
        },
      });
      yield* f.request(
        child,
        "tree:approval",
        "pending",
        { type: "live", providerSessionId: ProviderSessionId.make("session:child") },
        "command",
      );
      const activity = (yield* readRootActivity({ rootThreadIds: [root] })).items[0]!;
      assert.equal(activity.pendingRequestCount, 2);
      assert.equal(activity.questionPrompt, "Which sources?");
      assert.deepEqual(activity.activeFlags, ["waitingOnApproval", "waitingOnUserInput"]);
      const details = yield* readSessionDetails(root, 1);
      assert.equal(details.pendingRequestCount, 2);
      assert.deepEqual(
        activity.pendingRequestIds,
        details.pendingRequests.map(({ id }) => id).sort(),
      );
      assert.equal(
        details.pendingRequests.find((request) => request.id === "tree:question")?.questions[0]
          ?.question,
        "Which sources?",
      );
      assert.deepEqual(
        details.pendingRequests.map(({ id, kind }) => ({ id, kind })),
        [
          { id: "tree:approval", kind: "approval" },
          { id: "tree:question", kind: "question" },
        ],
      );
      yield* seedUndecodableHistory({ threadId: root, at: DateTime.formatIso(f.now) });
      const traced = yield* explainExecutedSql(readTreeSessionAttention(root));
      assert.equal(traced.result.length, 2);
      for (const { plan } of traced.plans)
        assert.deepEqual(fullHistoryScans(plan, ["facts", "rooted"]), []);
      assert.deepEqual(historyWideReads(traced.plans), []);
    }).pipe(Effect.provide(layer)),
);
