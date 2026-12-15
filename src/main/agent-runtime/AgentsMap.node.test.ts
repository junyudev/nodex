import { assert, it } from "@effect/vitest";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import {
  AGENTS_MAP_ENDED_SUBAGENT_LIMIT,
  AGENTS_MAP_RECENT_WINDOW_MS,
  AGENTS_MAP_SUBAGENT_BUDGET,
} from "../../shared/agents-map";
import { AgentsMapReadInputSchema } from "../../shared/schemas/agents-map";
import type { SessionSidebarPlacement } from "../../shared/sidebar-sections";
import type { AgentRuntimeProcessConnection } from "../platform/node/AgentRuntimeProcess";
import { make } from "./AgentsMap";

const at = (hour: number) => new Date(hour * 3_600_000).toISOString();

const selection = {
  driver: "codex",
  providerInstanceId: "codex",
  model: "gpt",
  options: [{ id: "reasoningEffort", value: "high" }],
} as const;

const active = (
  id: string,
  status: AgentRuntimeSessionActivity["status"],
  patch: Partial<AgentRuntimeSessionActivity> = {},
): AgentRuntimeSessionActivity => ({
  sessionId: id,
  threadId: `thread:${id}`,
  status,
  activeRunId: null,
  pendingRequestCount: 0,
  backgroundTasks: [],
  providerInstanceId: "codex",
  model: "gpt",
  updatedAt: at(24),
  startedAt: at(22),
  agentSelection: selection,
  ...patch,
});

const placement = (
  sessionId: string,
  patch: Partial<SessionSidebarPlacement> = {},
): SessionSidebarPlacement => ({
  sessionId,
  projectId: "project",
  sectionId: null,
  unread: false,
  snoozedUntil: null,
  ...patch,
});

const recent = (id: string, hour: number, status: "completed" | "failed" | "interrupted") => ({
  rootThreadId: `thread:${id}`,
  runId: `run:${id}`,
  completedAt: at(hour),
  status,
  agentSelection: selection,
});

const fixture = ({
  activities = [],
  placements = [],
  runs = [],
  counts = () => [2, 5],
}: {
  activities?: readonly AgentRuntimeSessionActivity[];
  placements?: readonly SessionSidebarPlacement[];
  runs?: readonly ReturnType<typeof recent>[];
  counts?: (threadId: string) => readonly [number, number];
} = {}) =>
  Effect.gen(function* () {
    const core = yield* PubSub.unbounded<void>();
    const runtime = yield* PubSub.unbounded<void>();
    const overviewReads: AgentRuntimeOperations["tasks.overviews"]["input"][] = [];
    const request = ((method: string, input: never) =>
      Effect.sync(() => {
        if (method === "execution.recent-runs") {
          const { since, before } =
            input as AgentRuntimeOperations["execution.recent-runs"]["input"];
          const items = runs.filter(
            (run) => run.completedAt >= since && (!before || run.completedAt < before.completedAt),
          );
          const [first, second] = items;
          return {
            items: first ? [first] : [],
            nextCursor:
              first && second ? { completedAt: first.completedAt, runId: first.runId } : null,
          };
        }
        assert.equal(method, "tasks.overviews");
        const read = input as AgentRuntimeOperations["tasks.overviews"]["input"];
        overviewReads.push(read);
        return [
          ...read.threadIds.map((threadId) => {
            const [activeCount, terminalCount] = counts(threadId);
            const page = (totalCount: number, limit: number, stable: boolean) => ({
              items: Array.from({ length: Math.min(totalCount, limit) }, (_, rank) => ({
                id: threadId + "/" + rank,
                updatedAt: at((Number(threadId.slice("thread:".length)) || 0) - rank),
              })),
              totalCount,
              hasMore: totalCount > limit,
              nextCursor: !stable && limit > 0 && totalCount > limit ? "next" : null,
            });
            return {
              threadId,
              activeCount,
              terminalCount,
              overview: {
                active: page(
                  activeCount,
                  read.limits?.active ?? 4,
                  read.activeOrder === "delegated",
                ),
                terminal: page(terminalCount, read.limits?.terminal ?? 10, false),
              },
            };
          }),
          ...(read.countsOnlyThreadIds ?? []).map((threadId) => {
            const [activeCount, terminalCount] = counts(threadId);
            return { threadId, activeCount, terminalCount, overview: null };
          }),
        ];
      })) as unknown as AgentRuntimeProcessConnection["request"];
    const map = yield* make({
      activity: Effect.succeed(new Map(activities.map((item) => [item.sessionId, item]))),
      waits: Effect.succeed([]),
      connect: Effect.succeed({
        identity: {
          runtimeId: "runtime",
          runtimeGeneration: "generation",
          schemaVersion: 1,
          databasePath: "",
          mcpEndpoint: "",
          lastSequence: 0,
        },
        request,
      }),
      resolveSessions: (_runtimeId, roots) =>
        Effect.succeed(
          new Map(
            roots.map((threadId) => [
              threadId,
              { sessionId: threadId.slice("thread:".length), sideChatSourceSessionId: null },
            ]),
          ),
        ),
      placements: (ids) => Effect.succeed(placements.filter((row) => ids.includes(row.sessionId))),
      changes: [Stream.fromPubSub(core), Stream.fromPubSub(runtime)],
    });
    return { map, core, runtime, overviewReads };
  });

it.effect("joins scope and visible placement before selecting and reading work trees", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(26 * 3_600_000);
    const { map, overviewReads } = yield* fixture({
      activities: [
        active("waiting", "waiting", { questionPrompt: "  Where\n   should I ship?  " }),
        active("approval", "waiting", {
          approvalPrompt: "Allow this command?",
          activeFlags: ["waitingOnApproval"],
        }),
        active("queued", "queued", { startedAt: at(20), queuePosition: 3 }),
        active("side", "waiting", { sideChatSourceSessionId: "waiting" }),
        active("coordinator", "running"),
        active("projectless", "background"),
        active("archived", "running"),
      ],
      placements: [
        placement("waiting", {
          unread: true,
          managed: true,
          activePage: { id: "page", key: "DOC-1" },
        }),
        placement("approval"),
        placement("queued"),
        placement("side"),
        placement("coordinator", { hidden: true }),
        placement("projectless", { projectId: null }),
        placement("failed"),
        placement("stopped"),
        placement("completed"),
        placement("expired"),
      ],
      counts: (id) => (id === "thread:failed" || id === "thread:stopped" ? [0, 5] : [2, 5]),
      runs: [
        recent("waiting", 26, "completed"),
        recent("unplaced", 25.5, "completed"),
        recent("failed", 25, "failed"),
        recent("stopped", 24, "interrupted"),
        recent("completed", 23, "completed"),
        recent("expired", 1, "completed"),
      ],
    });
    const scoped = yield* map.read({ scope: { projectId: "project" }, recentLimit: 2 });
    assert.deepEqual(
      scoped.active.map(({ sessionId, state, startedAt }) => [sessionId, state, startedAt]),
      [
        ["queued", "queued", at(20)],
        ["approval", "waiting", at(22)],
        ["waiting", "waiting", at(22)],
      ],
    );
    assert.equal(scoped.active[0]?.queuePosition, 3);
    assert.include(scoped.active[1], { attention: "approval", line: "Allow this command?" });
    assert.include(scoped.active[2], {
      attention: "question",
      line: "Where should I ship?",
      unread: true,
      managed: true,
    });
    assert.deepEqual(scoped.active[2]?.page, { id: "page", key: "DOC-1" });
    assert.deepEqual(scoped.active[2]?.agent, {
      kind: "codex",
      providerInstanceId: "codex",
      model: "gpt",
      effort: "high",
    });
    assert.deepEqual(scoped.active[2]?.subagentCount, { total: 7, live: 2 });
    assert.isNotNull(scoped.active[2]?.subagents);
    assert.deepEqual(
      scoped.recent.map(({ sessionId, settledAt, outcome, subagents, subagentCount }) => [
        sessionId,
        settledAt,
        outcome,
        subagents,
        subagentCount.total,
      ]),
      [
        ["failed", at(25), "failed", null, 5],
        ["stopped", at(24), "stopped", null, 5],
      ],
    );
    assert.isTrue(scoped.recent.every(({ subagentCount }) => subagentCount.live === 0));
    assert.isTrue(scoped.hasMoreRecent);
    assert.deepEqual(overviewReads, [
      {
        threadIds: [],
        countsOnlyThreadIds: [
          "thread:queued",
          "thread:approval",
          "thread:waiting",
          "thread:failed",
          "thread:stopped",
        ],
      },
      {
        threadIds: ["thread:queued", "thread:approval", "thread:waiting"],
        limits: { active: 2, terminal: 5 },
        activeOrder: "delegated",
      },
    ]);
    const all = yield* map.read({ scope: { projectId: null }, recentLimit: 10 });
    assert.isTrue(all.active.some(({ sessionId }) => sessionId === "projectless"));
    assert.deepEqual(
      all.recent.map(({ outcome }) => outcome),
      ["failed", "stopped", "completed"],
    );
    assert.isFalse(all.hasMoreRecent);
    yield* TestClock.adjust(AGENTS_MAP_RECENT_WINDOW_MS);
    assert.isEmpty((yield* map.read({ scope: { projectId: null }, recentLimit: 10 })).recent);
  }).pipe(Effect.scoped),
);

it.effect("bounds the live overview request and reports incomplete coverage", () =>
  Effect.gen(function* () {
    const ids = Array.from({ length: 101 }, (_, index) => String(index).padStart(3, "0"));
    const { map, overviewReads } = yield* fixture({
      activities: ids.map((id) => active(id, "running")),
      placements: ids.map((id) => placement(id)),
      counts: () => [80, 80],
    });
    const snapshot = yield* map.read({ scope: { projectId: null }, recentLimit: 0 });
    assert.isFalse(snapshot.complete);
    assert.equal(overviewReads[0]?.countsOnlyThreadIds?.length, 100);
    const requested = overviewReads.reduce(
      (sum, { threadIds, limits }) =>
        sum + threadIds.length * ((limits?.active ?? 0) + (limits?.terminal ?? 0)),
      0,
    );
    assert.equal(requested, AGENTS_MAP_SUBAGENT_BUDGET);
    assert.isTrue(
      overviewReads
        .filter((read) => read.threadIds.length > 0)
        .every((read) => read.limits?.terminal === 0),
    );
    assert.deepEqual(
      snapshot.active.map(({ sessionId }) => sessionId),
      ids.slice(0, 100),
    );
    assert.deepEqual(
      overviewReads.flatMap((read) => read.threadIds),
      ids.slice(0, 100).map((id) => `thread:${id}`),
    );
  }).pipe(Effect.scoped),
);

it.effect("reads all live work but only the latest ended work when the board has room", () =>
  Effect.gen(function* () {
    const { map } = yield* fixture({
      activities: [active("busy", "running")],
      placements: [placement("busy")],
      counts: () => [70, 80],
    });
    const { active: chats } = yield* map.read({ scope: { projectId: null }, recentLimit: 0 });
    const tree = chats[0]!.subagents!;
    assert.equal(tree.active.items.length, 64);
    assert.equal(tree.terminal.items.length, AGENTS_MAP_ENDED_SUBAGENT_LIMIT);
    assert.include(tree.active, { totalCount: 70, hasMore: true, nextCursor: null });
    assert.include(tree.terminal, { totalCount: 80, hasMore: true });
  }).pipe(Effect.scoped),
);

it.effect("shares live slots in start order before admitting any settled work", () =>
  Effect.gen(function* () {
    const ids = Array.from({ length: 11 }, (_, index) => String(index));
    const { map } = yield* fixture({
      activities: ids.map((id) => active(id, "running", { startedAt: at(Number(id)) })).reverse(),
      placements: ids.map((id) => placement(id)),
      counts: () => [80, 5],
    });
    const { active: chats } = yield* map.read({ scope: { projectId: null }, recentLimit: 0 });
    for (const [index, chat] of chats.entries()) {
      const expected =
        Math.floor(AGENTS_MAP_SUBAGENT_BUDGET / ids.length) +
        Number(index < AGENTS_MAP_SUBAGENT_BUDGET % ids.length);
      assert.equal(chat.sessionId, ids[index]);
      assert.deepEqual(chat.subagentCount, { live: 80, total: 85 });
      assert.equal(chat.subagents?.active.items.length, expected);
      assert.include(chat.subagents?.active, { totalCount: 80, hasMore: true, nextCursor: null });
      assert.deepEqual(chat.subagents?.terminal, {
        items: [],
        totalCount: 5,
        hasMore: true,
        nextCursor: null,
      });
    }
  }).pipe(Effect.scoped),
);

it.effect("shares remaining slots among chats with finished work in start order", () =>
  Effect.gen(function* () {
    const ids = Array.from({ length: 10 }, (_, index) => String(index));
    const { map } = yield* fixture({
      activities: ids.map((id) => active(id, "running")),
      placements: ids.map((id) => placement(id)),
      counts: (id) => (id === "thread:0" ? [45, 1] : [58, 20]),
    });
    const { active: chats } = yield* map.read({ scope: { projectId: null }, recentLimit: 0 });
    const pages = chats.map((chat) => chat.subagents!.terminal);
    assert.deepEqual(
      pages.map((page) => page.items.length),
      [1, 4, 4, 4, 4, 4, 3, 3, 3, 3],
    );
    assert.isFalse(pages[0]?.hasMore);
    assert.include(pages[1], { totalCount: 20, hasMore: true });
    assert.equal(pages[1]?.items.at(-1)?.id, "thread:1/3");
    assert.equal(
      chats.reduce(
        (sum, chat) =>
          sum + chat.subagents!.active.items.length + chat.subagents!.terminal.items.length,
        0,
      ),
      AGENTS_MAP_SUBAGENT_BUDGET,
    );
  }).pipe(Effect.scoped),
);

it.effect("keeps totals for a chat with no slots without requesting any of its rows", () =>
  Effect.gen(function* () {
    const ids = [...Array.from({ length: 10 }, (_, index) => String(index)), "empty"];
    const { map, overviewReads } = yield* fixture({
      activities: ids.map((id) => active(id, "running")),
      placements: ids.map((id) => placement(id)),
      counts: (id) => (id === "thread:empty" ? [0, 7] : [60, 0]),
    });
    const { active: chats } = yield* map.read({ scope: { projectId: null }, recentLimit: 0 });
    const last = chats.at(-1)!;
    assert.deepEqual(last.subagentCount, { live: 0, total: 7 });
    assert.deepEqual(last.subagents?.terminal, {
      items: [],
      totalCount: 7,
      hasMore: true,
      nextCursor: null,
    });
    assert.isFalse(overviewReads.some((read) => read.threadIds.includes(last.rootThreadId)));
  }).pipe(Effect.scoped),
);

it.effect("coalesces Core and Runtime changes into one revision per burst", () =>
  Effect.gen(function* () {
    const { map, core, runtime } = yield* fixture();
    const pushes: number[] = [];
    const read = map.read({ scope: { projectId: null }, recentLimit: 0 });
    yield* map.changes.pipe(
      Stream.runForEach((revision) => Effect.sync(() => pushes.push(revision))),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* PubSub.publish(core, undefined);
    yield* PubSub.publish(runtime, undefined);
    yield* TestClock.adjust("249 millis");
    assert.deepEqual(pushes, []);
    yield* TestClock.adjust("1 millis");
    assert.deepEqual(pushes, [1]);
    assert.equal((yield* read).revision, 1);
    yield* PubSub.publish(runtime, undefined);
    yield* TestClock.adjust("250 millis");
    assert.deepEqual(pushes, [1, 2]);
  }).pipe(Effect.scoped),
);

it.effect("invalidates when the last recent result ages out without work changing", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(AGENTS_MAP_RECENT_WINDOW_MS);
    const { map } = yield* fixture({
      runs: [recent("last", 0, "completed")],
      placements: [placement("last")],
    });
    const read = map.read({ scope: { projectId: null }, recentLimit: 1 });
    const before = yield* read;
    assert.equal(before.recent.length, 1);
    yield* TestClock.adjust("251 millis");
    const after = yield* read;
    assert.isEmpty(after.recent);
    assert.isAbove(after.revision, before.revision);
  }).pipe(Effect.scoped),
);

it("accepts only a bounded recent limit and an exact Project scope", () => {
  assert.isTrue(
    AgentsMapReadInputSchema.safeParse({ scope: { projectId: null }, recentLimit: 0 }).success,
  );
  assert.isTrue(
    AgentsMapReadInputSchema.safeParse({ scope: { projectId: "project:active" }, recentLimit: 500 })
      .success,
  );
  for (const input of [
    { scope: {}, recentLimit: 10 },
    { scope: { projectId: "" }, recentLimit: 10 },
    { scope: { projectId: " padded " }, recentLimit: 10 },
    { scope: { projectId: null, all: true }, recentLimit: 10 },
    { scope: { projectId: null }, recentLimit: 501 },
    { scope: { projectId: null }, recentLimit: -1 },
    { scope: { projectId: null }, recentLimit: 1.5 },
  ])
    assert.isFalse(AgentsMapReadInputSchema.safeParse(input).success);
});
