import {
  SUBAGENT_OVERVIEW_BATCH_LIMIT,
  SUBAGENT_OVERVIEW_MAX_PAGE_SIZE,
} from "@nodex/agent-runtime/contracts";
import type {
  AgentExecutionAgentSelection,
  AgentRuntimeOperations,
  AgentSubagentOverviewPage,
} from "@nodex/agent-runtime/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { readAgentRuntimeEffort } from "../../shared/agent-runtime-provider";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import {
  AGENTS_MAP_ENDED_SUBAGENT_LIMIT,
  AGENTS_MAP_RECENT_WINDOW_MS,
  AGENTS_MAP_SUBAGENT_BUDGET,
  type AgentsMapChat,
  type AgentsMapReadInput,
  type AgentsMapSnapshot,
} from "../../shared/agents-map";
import { joinWork, type AgentWorkReadInput, type AgentWorkSpan } from "../../shared/agent-work";
import type { SessionSidebarPlacement } from "../../shared/sidebar-sections";
import type { components } from "@nodex/core-protocol";

type ChatWaitRecord = components["schemas"]["ChatWait"];
import type { AgentRuntimeProcessConnection } from "../platform/node/AgentRuntimeProcess";
import type { AgentRuntimeSessionResolver } from "./AgentRuntimeSessionActivity";

const LIVE_LIMIT = 100;
const PLACEMENT_BATCH_SIZE = 500;

export class AgentsMap extends Context.Service<
  AgentsMap,
  {
    readonly read: (input: AgentsMapReadInput) => Effect.Effect<AgentsMapSnapshot, unknown>;
    /** When the chats a person can see worked in a period, live work last. */
    readonly work: (input: AgentWorkReadInput) => Effect.Effect<readonly AgentWorkSpan[], unknown>;
    readonly changes: Stream.Stream<number>;
  }
>()("nodex/main/agent-runtime/AgentsMap") {}

type MapRuntime = Pick<AgentRuntimeProcessConnection, "identity" | "request">;
type RecentPage = AgentRuntimeOperations["execution.recent-runs"]["output"];
type SubagentEntry = AgentRuntimeOperations["tasks.overviews"]["output"][number];

interface Sources {
  readonly activity: Effect.Effect<ReadonlyMap<string, AgentRuntimeSessionActivity>>;
  /** Every chat's live Waits; a chat that runs nothing but holds one is still at work. */
  readonly waits: Effect.Effect<readonly ChatWaitRecord[], unknown>;
  readonly connect: Effect.Effect<MapRuntime | null, unknown>;
  readonly resolveSessions: AgentRuntimeSessionResolver;
  readonly placements: (
    sessionIds: string[],
  ) => Effect.Effect<readonly SessionSidebarPlacement[], unknown>;
  readonly changes: readonly Stream.Stream<unknown>[];
}

function toAgent(selection: AgentExecutionAgentSelection | undefined) {
  if (!selection || !(selection.driver || selection.providerInstanceId || selection.model))
    return null;
  return {
    kind: selection.driver,
    providerInstanceId: selection.providerInstanceId,
    model: selection.model,
    effort: readAgentRuntimeEffort(selection.options),
  };
}

function shortLine(...values: readonly (string | null | undefined)[]) {
  for (const value of values) {
    const line = value?.trim().replace(/\s+/gu, " ");
    if (!line) continue;
    const chars = Array.from(line);
    return chars.length > 160 ? `${chars.slice(0, 159).join("")}…` : line;
  }
  return null;
}

function chatPlacement(placement: SessionSidebarPlacement) {
  return {
    sessionId: placement.sessionId,
    projectId: placement.projectId,
    unread: placement.unread,
    page: placement.activePage ?? null,
    managed: placement.managed ?? false,
  };
}

function subagentCount(subagents: SubagentEntry | undefined) {
  const live = subagents?.activeCount ?? 0;
  return { live, total: live + (subagents?.terminalCount ?? 0) };
}

/**
 * One slot per chat per round, in stable chat start order: live work first, then each chat's
 * latest ended work.
 */
function overviewBatches(entries: readonly SubagentEntry[]) {
  const allocations = entries.map(({ threadId, activeCount, terminalCount }) => ({
    threadId,
    total: { active: activeCount, terminal: terminalCount },
    limits: { active: 0, terminal: 0 },
  }));
  let remaining = AGENTS_MAP_SUBAGENT_BUDGET;
  const allocate = (section: "active" | "terminal", perChat: number) => {
    for (let rank = 0; rank < perChat; rank++) {
      const before = remaining;
      for (const { total, limits } of allocations) {
        if (!remaining) return;
        if (rank >= total[section]) continue;
        limits[section]++;
        remaining--;
      }
      if (remaining === before) return;
    }
  };
  allocate("active", SUBAGENT_OVERVIEW_MAX_PAGE_SIZE);
  allocate("terminal", AGENTS_MAP_ENDED_SUBAGENT_LIMIT);

  // A batch shares its limits. No payload read is needed for a counts-only formation.
  const groups = new Map<
    string,
    { threadIds: string[]; limits: (typeof allocations)[number]["limits"] }
  >();
  for (const { threadId, limits } of allocations) {
    if (!limits.active && !limits.terminal) continue;
    const key = `${limits.active}/${limits.terminal}`;
    const group = groups.get(key);
    if (group) group.threadIds.push(threadId);
    else groups.set(key, { threadIds: [threadId], limits });
  }
  return groups.values();
}

function unloadedPage(totalCount: number): AgentSubagentOverviewPage {
  return { items: [], totalCount, hasMore: totalCount > 0, nextCursor: null };
}

function activeChat(
  activity: AgentRuntimeSessionActivity,
  placement: SessionSidebarPlacement,
  tasks: SubagentEntry | undefined,
): AgentsMapChat {
  const subagents = tasks?.overview ?? {
    active: unloadedPage(tasks?.activeCount ?? 0),
    terminal: unloadedPage(tasks?.terminalCount ?? 0),
  };
  const state = activity.status === "running" ? "working" : activity.status;
  const attention =
    state !== "waiting"
      ? null
      : activity.activeFlags?.includes("waitingOnApproval")
        ? "approval"
        : "question";
  const background = activity.backgroundTasks.find((task) => task.description || task.threadTitle);
  return {
    ...chatPlacement(placement),
    rootThreadId: activity.threadId,
    agent: toAgent(activity.agentSelection),
    state,
    attention,
    line: shortLine(
      attention === "approval" ? activity.approvalPrompt : activity.questionPrompt,
      activity.readback?.text,
      background?.description,
      background?.threadTitle,
      state === "background" ? subagents.active.items[0]?.title : null,
    ),
    queuePosition: state === "queued" ? (activity.queuePosition ?? null) : null,
    startedAt: activity.startedAt ?? activity.updatedAt,
    settledAt: null,
    outcome: null,
    subagentCount: subagentCount(tasks),
    subagents,
  };
}

/** A chat whose work rests on a Wait: its band says what it waits for and how that stands. */
function awaitingChat(wait: ChatWaitRecord, placement: SessionSidebarPlacement): AgentsMapChat {
  return {
    ...chatPlacement(placement),
    rootThreadId: wait.execution_ref?.thread_id ?? wait.session_id,
    agent: null,
    state: "awaiting",
    attention: null,
    line: shortLine(wait.observation?.summary),
    queuePosition: null,
    startedAt: new Date(wait.created_at_ms).toISOString(),
    settledAt: null,
    outcome: null,
    subagentCount: { total: 0, live: 0 },
    subagents: { active: unloadedPage(0), terminal: unloadedPage(0) },
    wait: {
      waitId: wait.id,
      label: wait.label,
      condition: wait.condition.kind,
      sinceMs: wait.created_at_ms,
      deadlineAtMs: wait.deadline_at_ms,
      summary: wait.observation?.summary || null,
    },
  };
}

const batches = <A>(items: readonly A[], limit: number) =>
  Array.from({ length: Math.ceil(items.length / limit) }, (_, index) =>
    items.slice(index * limit, (index + 1) * limit),
  );

/** The per-window Agents query and invalidation stream share a single Main owner. */
export const make = Effect.fn("AgentsMap.make")(function* (sources: Sources) {
  const revision = yield* Ref.make(0);
  const changes = yield* PubSub.sliding<number>(1);
  const dirty = yield* Queue.sliding<void>(1);
  // The oldest requested recent row (including the Show more sentinel) schedules one shared wake.
  const nextExpiry = yield* SubscriptionRef.make<number | null>(null);
  const expirations = SubscriptionRef.changes(nextExpiry).pipe(
    Stream.changes,
    Stream.switchMap((at) =>
      at === null
        ? Stream.empty
        : Stream.fromEffect(
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) => Effect.sleep(Math.max(0, at - now))),
              Effect.as(at),
            ),
          ),
    ),
    Stream.filterEffect((at) =>
      SubscriptionRef.modify(nextExpiry, (current) =>
        current === at ? [true, null] : [false, current],
      ),
    ),
  );
  yield* Effect.addFinalizer(() =>
    PubSub.shutdown(changes).pipe(Effect.andThen(Queue.shutdown(dirty))),
  );
  for (const source of [...sources.changes, expirations])
    yield* source.pipe(
      Stream.runForEach(() => Queue.offer(dirty, undefined)),
      Effect.forkScoped({ startImmediately: true }),
    );
  // Use a bounded coalescing window so continuous Agent progress still reaches observers.
  yield* Stream.fromQueue(dirty).pipe(
    Stream.groupedWithin(1_024, "250 millis"),
    Stream.runForEach(() =>
      Ref.updateAndGet(revision, (value) => value + 1).pipe(
        Effect.flatMap((value) => PubSub.publish(changes, value)),
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  const visiblePlacements = (sessionIds: readonly string[], projectId: string | null) =>
    Effect.forEach(batches(sessionIds, PLACEMENT_BATCH_SIZE), sources.placements, {
      concurrency: 2,
    }).pipe(
      Effect.map(
        (results) =>
          new Map(
            results
              .flat()
              .flatMap((row) =>
                row.hidden || (projectId !== null && projectId !== row.projectId)
                  ? []
                  : [[row.sessionId, row] as const],
              ),
          ),
      ),
    );

  const read = Effect.fn("AgentsMap.read")(function* ({ scope, recentLimit }: AgentsMapReadInput) {
    const observedRevision = yield* Ref.get(revision);
    const connection = yield* sources.connect;
    if (!connection)
      return {
        scope,
        revision: observedRevision,
        active: [],
        recent: [],
        complete: true,
        hasMoreRecent: false,
      } satisfies AgentsMapSnapshot;
    const live = yield* sources.activity;
    const placed = (sessionIds: readonly string[]) =>
      visiblePlacements(sessionIds, scope.projectId);

    const since = new Date(
      (yield* Clock.currentTimeMillis) - AGENTS_MAP_RECENT_WINDOW_MS,
    ).toISOString();
    // A chat's earliest Wait speaks for it; one that runs anything shows that work instead.
    const waits = new Map<string, ChatWaitRecord>();
    for (const wait of (yield* sources.waits).toSorted((a, b) => a.created_at_ms - b.created_at_ms))
      if (!live.has(wait.session_id) && !waits.has(wait.session_id))
        waits.set(wait.session_id, wait);
    const readRecent = Effect.gen(function* () {
      const settled: { run: RecentPage["items"][number]; placement: SessionSidebarPlacement }[] =
        [];
      let before: NonNullable<RecentPage["nextCursor"]> | undefined;
      do {
        const page: RecentPage = yield* connection.request("execution.recent-runs", {
          since,
          before,
        });
        const sessions = yield* sources.resolveSessions(
          connection.identity.runtimeId,
          page.items.map((item) => item.rootThreadId),
        );
        const rows = yield* placed(
          [...sessions.values()].flatMap((binding) =>
            binding.sideChatSourceSessionId === null &&
            !live.has(binding.sessionId) &&
            !waits.has(binding.sessionId)
              ? [binding.sessionId]
              : [],
          ),
        );
        for (const run of page.items) {
          const sessionId = sessions.get(run.rootThreadId)?.sessionId;
          const row = sessionId ? rows.get(sessionId) : undefined;
          if (row) settled.push({ run, placement: row });
          if (settled.length > recentLimit) return settled;
        }
        before = page.nextCursor ?? undefined;
      } while (before);
      return settled;
    });
    const [livePlacements, settled] = yield* Effect.all(
      [placed([...live.keys(), ...waits.keys()]), readRecent],
      { concurrency: 2 },
    );
    const active = [...live.values()]
      .filter((item) => !item.sideChatSourceSessionId && livePlacements.has(item.sessionId))
      .sort(
        (left, right) =>
          (left.startedAt ?? left.updatedAt).localeCompare(right.startedAt ?? right.updatedAt) ||
          left.sessionId.localeCompare(right.sessionId),
      );
    const awaiting = [...waits.values()].filter((wait) => livePlacements.has(wait.session_id));
    const visible = active.slice(0, LIVE_LIMIT);
    const recent = settled.slice(0, recentLimit);
    const earliest = settled.at(-1)?.run.completedAt;
    if (earliest) {
      const at = Date.parse(earliest) + AGENTS_MAP_RECENT_WINDOW_MS + 1;
      yield* SubscriptionRef.update(nextExpiry, (previous) => Math.min(at, previous ?? at));
    }
    const counts = yield* Effect.forEach(
      batches(
        [...visible.map((item) => item.threadId), ...recent.map(({ run }) => run.rootThreadId)],
        SUBAGENT_OVERVIEW_BATCH_LIMIT,
      ),
      (countsOnlyThreadIds) =>
        connection.request("tasks.overviews", { threadIds: [], countsOnlyThreadIds }),
      { concurrency: 2 },
    );
    const tasks = new Map(counts.flat().map((entry) => [entry.threadId, entry]));
    const overviews = yield* Effect.forEach(
      overviewBatches(visible.map(({ threadId }) => tasks.get(threadId)!)),
      (batch) => connection.request("tasks.overviews", { ...batch, activeOrder: "delegated" }),
      { concurrency: 2 },
    );
    for (const entry of overviews.flat()) tasks.set(entry.threadId, entry);
    return {
      scope,
      revision: observedRevision,
      active: [
        ...visible.map((item) =>
          activeChat(item, livePlacements.get(item.sessionId)!, tasks.get(item.threadId)),
        ),
        ...awaiting
          .slice(0, LIVE_LIMIT - visible.length)
          .map((wait) => awaitingChat(wait, livePlacements.get(wait.session_id)!)),
      ].toSorted(
        (left, right) =>
          (left.startedAt ?? "").localeCompare(right.startedAt ?? "") ||
          left.sessionId.localeCompare(right.sessionId),
      ),
      recent: recent.map(({ run, placement }): AgentsMapChat => ({
        ...chatPlacement(placement),
        rootThreadId: run.rootThreadId,
        agent: toAgent(run.agentSelection),
        state: "settled",
        attention: null,
        line: null,
        queuePosition: null,
        startedAt: null,
        settledAt: run.completedAt,
        outcome: run.status === "completed" || run.status === "failed" ? run.status : "stopped",
        subagentCount: { total: subagentCount(tasks.get(run.rootThreadId)).total, live: 0 },
        subagents: null,
      })),
      hasMoreRecent: settled.length > recentLimit,
      complete: active.length + awaiting.length <= LIVE_LIMIT,
    } satisfies AgentsMapSnapshot;
  });

  const work = Effect.fn("AgentsMap.work")(function* ({ from, to }: AgentWorkReadInput) {
    const connection = yield* sources.connect;
    if (!connection) return [];
    const finished = yield* connection.request("execution.runs-between", { from, to });
    const sessions = yield* sources.resolveSessions(connection.identity.runtimeId, [
      ...new Set(finished.map((run) => run.rootThreadId)),
    ]);
    const now = yield* Clock.currentTimeMillis;
    const chats = new Map<
      string,
      {
        rootThreadId: string;
        runs: { start: number; end: number }[];
        live: "running" | "waiting" | null;
      }
    >();
    for (const run of finished) {
      const session = sessions.get(run.rootThreadId);
      if (!session || session.sideChatSourceSessionId !== null) continue;
      const chat = chats.get(session.sessionId) ?? {
        rootThreadId: run.rootThreadId,
        runs: [],
        live: null,
      };
      chat.runs.push({ start: Date.parse(run.startedAt), end: Date.parse(run.completedAt) });
      chats.set(session.sessionId, chat);
    }
    for (const activity of (yield* sources.activity).values()) {
      const startedAt = activity.startedAt ?? activity.updatedAt;
      if (activity.sideChatSourceSessionId || activity.status === "queued" || startedAt >= to)
        continue;
      const start = Date.parse(startedAt);
      chats.set(activity.sessionId, {
        rootThreadId: activity.threadId,
        runs: [
          ...(chats.get(activity.sessionId)?.runs ?? []),
          { start, end: Math.max(start, now) },
        ],
        live: activity.status === "waiting" ? "waiting" : "running",
      });
    }
    const placements = yield* visiblePlacements([...chats.keys()], null);
    return [...chats].flatMap(([sessionId, { rootThreadId, runs, live }]): AgentWorkSpan[] =>
      placements.has(sessionId)
        ? joinWork(runs).map(({ start, end }, index, spans) => {
            const open = live !== null && index === spans.length - 1;
            return {
              sessionId,
              rootThreadId,
              startedAt: new Date(start).toISOString(),
              endedAt: open ? null : new Date(end).toISOString(),
              state: open ? live : "finished",
            };
          })
        : [],
    );
  });
  return { read, work, changes: Stream.fromPubSub(changes) } satisfies AgentsMap["Service"];
});
