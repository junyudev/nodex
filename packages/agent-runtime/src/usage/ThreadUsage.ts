import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

import {
  processedUsageTokens,
  type AgentUsage,
  type AgentUsageRead,
  type AgentUsageTokens,
  type AgentUsageTotals,
} from "../../../../src/shared/agent-usage.ts";
import { outputSpeed, type TimedOutput } from "../../../../src/shared/usage-history.ts";
import { TIMEABLE_WRITING_MS } from "./ModelRequestLog.ts";
import { priceUsage, type RateTable } from "./UsagePricing.ts";
import type { UsageSpeed, UsageTotals } from "./UsageRecord.ts";
import { partitionWorkingTime, type TimeSpan, type TurnActivity } from "./WorkingTime.ts";

interface RunRow {
  readonly run_id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly started_at: string | null;
  readonly work_started_at: string | null;
  readonly completed_at: string | null;
}

interface ProviderTurnRow {
  readonly provider_turn_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly status: string;
  readonly model: string | null;
  /** The Agent's own totals for the turn, as JSON. */
  readonly usage: string | null;
}

interface RequestRow {
  readonly provider_turn_id: string;
  readonly root_provider_turn_id: string;
  readonly thread_id: string;
  readonly kind: "request" | "remainder";
  readonly subagent: number;
  readonly model: string;
  readonly speed: UsageSpeed;
  readonly complete: number;
  readonly uncached_input_tokens: number;
  readonly cached_input_tokens: number;
  readonly cache_creation_tokens: number;
  readonly output_tokens: number;
  readonly reasoning_tokens: number;
  readonly started_ms: number | null;
  readonly first_output_ms: number | null;
  readonly completed_ms: number;
}

interface TurnTotals {
  readonly usageStatus: "complete" | "partial" | "unavailable";
  readonly hasSubagents: boolean;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
}

const ENDED = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

const requestTotals = (row: RequestRow): UsageTotals => ({
  uncachedInputTokens: row.uncached_input_tokens,
  cachedInputTokens: row.cached_input_tokens,
  cacheCreationTokens: row.cache_creation_tokens,
  outputTokens: row.output_tokens,
  reasoningTokens: row.reasoning_tokens,
});

function turnTotals(usage: TurnTotals): UsageTotals {
  const cached = usage.cachedInputTokens ?? 0;
  const creation = usage.cacheCreationTokens ?? 0;
  return {
    uncachedInputTokens: Math.max(0, (usage.inputTokens ?? 0) - cached - creation),
    cachedInputTokens: cached,
    cacheCreationTokens: creation,
    outputTokens: usage.outputTokens ?? 0,
    reasoningTokens: usage.reasoningTokens ?? 0,
  };
}

const tokensOf = (totals: UsageTotals): AgentUsageTokens => ({
  newInput: totals.uncachedInputTokens + totals.cacheCreationTokens,
  cachedInput: totals.cachedInputTokens,
  output: totals.outputTokens,
});

const mapTotals = (
  a: UsageTotals,
  b: UsageTotals,
  each: (a: number, b: number) => number,
): UsageTotals => ({
  uncachedInputTokens: each(a.uncachedInputTokens, b.uncachedInputTokens),
  cachedInputTokens: each(a.cachedInputTokens, b.cachedInputTokens),
  cacheCreationTokens: each(a.cacheCreationTokens, b.cacheCreationTokens),
  outputTokens: each(a.outputTokens, b.outputTokens),
  reasoningTokens: each(a.reasoningTokens, b.reasoningTokens),
});

/** Adds up usage as it is found, each part at its own model's price. */
class UsageSum {
  #total: AgentUsageTokens = { newInput: 0, cachedInput: 0, output: 0 };
  #subagents: AgentUsageTokens = { newInput: 0, cachedInput: 0, output: 0 };
  #costUsd = 0;
  #priced = false;
  #costComplete = true;
  #timed: TimedOutput = { requests: 0, outputTokens: 0, writingMs: 0, waitingMs: 0 };
  requests: number | null = 0;
  complete = true;
  readonly #rates: RateTable;

  constructor(rates: RateTable) {
    this.#rates = rates;
  }

  add(model: string, speed: UsageSpeed, totals: UsageTotals, subagent: boolean): void {
    const tokens = tokensOf(totals);
    if (processedUsageTokens(tokens) === 0) return;
    const into = (sum: AgentUsageTokens): AgentUsageTokens => ({
      newInput: sum.newInput + tokens.newInput,
      cachedInput: sum.cachedInput + tokens.cachedInput,
      output: sum.output + tokens.output,
    });
    this.#total = into(this.#total);
    if (subagent) this.#subagents = into(this.#subagents);
    const priced = priceUsage(this.#rates, model, speed, totals);
    this.#costUsd += priced.costUsd;
    if (priced.priced) this.#priced = true;
    else this.#costComplete = false;
  }

  /** Counts a request toward the speed if it says anything about it. */
  time(row: RequestRow): void {
    if (row.complete === 0 || row.started_ms === null || row.first_output_ms === null) return;
    const writingMs = row.completed_ms - row.first_output_ms;
    if (writingMs < TIMEABLE_WRITING_MS) return;
    this.#timed = {
      requests: this.#timed.requests + 1,
      outputTokens: this.#timed.outputTokens + row.output_tokens,
      writingMs: this.#timed.writingMs + writingMs,
      waitingMs: this.#timed.waitingMs + row.first_output_ms - row.started_ms,
    };
  }

  result(): AgentUsageTotals | null {
    if (processedUsageTokens(this.#total) === 0) return null;
    return {
      ...this.#total,
      subagents: this.#subagents,
      requests: this.requests,
      speed: outputSpeed(this.#timed),
      complete: this.complete,
      costUsd: this.#priced ? this.#costUsd : null,
      costComplete: this.#costComplete,
    };
  }
}

function sumUsage(input: {
  readonly threadId: string;
  readonly turns: readonly ProviderTurnRow[];
  readonly requests: readonly RequestRow[];
  readonly rates: RateTable;
}): AgentUsageTotals | null {
  const sum = new UsageSum(input.rates);
  for (const row of input.requests) {
    const bySubagent = row.subagent === 1 || row.thread_id !== input.threadId;
    sum.add(row.model, row.speed, requestTotals(row), bySubagent);
    if (row.kind === "request" && !bySubagent) {
      if (sum.requests !== null) sum.requests += 1;
      sum.time(row);
    }
    if (row.complete === 0) sum.complete = false;
  }

  const requestsByTurn = Map.groupBy(input.requests, (row) => row.provider_turn_id);
  const turnsWithSubagentRequests = new Set(
    input.requests.flatMap((row) =>
      row.subagent === 1 || row.provider_turn_id !== row.root_provider_turn_id
        ? [row.root_provider_turn_id]
        : [],
    ),
  );
  for (const turn of input.turns) {
    const requestsUntold = () => {
      if (turn.thread_id === input.threadId) sum.requests = null;
    };
    const rows = requestsByTurn.get(turn.provider_turn_id) ?? [];
    const own = rows.filter((row) => row.kind === "request" && row.subagent === 0);
    // A remainder settles the turn: together with it, the requests are all there was.
    if (rows.some((row) => row.kind === "remainder")) {
      if (own.length === 0) requestsUntold();
      continue;
    }
    const reported = turn.usage === null ? null : (JSON.parse(turn.usage) as TurnTotals);
    if (reported === null || reported.usageStatus === "unavailable") {
      if (own.length === 0 && ENDED.has(turn.status)) sum.complete = false;
      continue;
    }
    // What a subagent's own subagents used is recorded under the turn they all work for.
    const isRoot = own.every((row) => row.root_provider_turn_id === turn.provider_turn_id);
    if (
      reported.usageStatus !== "complete" ||
      (reported.hasSubagents && isRoot && !turnsWithSubagentRequests.has(turn.provider_turn_id))
    )
      sum.complete = false;
    // Recording can begin in the middle of a turn. The turn's own total covers the rest.
    const rest = own.reduce(
      (left, row) =>
        mapTotals(left, requestTotals(row), (total, counted) => Math.max(0, total - counted)),
      turnTotals(reported),
    );
    if (own.length === 0 && processedUsageTokens(tokensOf(rest)) > 0) requestsUntold();
    sum.add(turn.model ?? "", "standard", rest, turn.thread_id !== input.threadId);
  }
  return sum.result();
}

/** Everything a conversation used and did, or one Turn of it, read only when someone asks. */
export const readThreadUsage = Effect.fn("ThreadUsage.read")(function* (
  input: AgentUsageRead & { readonly rates: RateTable },
) {
  const sql = yield* SqlClient.SqlClient;
  const nowMs = yield* Clock.currentTimeMillis;
  const { threadId } = input;
  const among = (values: readonly string[]) =>
    sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;

  const allRuns = yield* sql<RunRow>`
    SELECT run_id, ordinal, status, completed_at,
      json_extract(payload_json, '$.startedAt') AS started_at,
      json_extract(payload_json, '$.workStartedAt') AS work_started_at
    FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} ORDER BY ordinal`;
  const started = allRuns.filter((run) => run.started_at !== null);
  const runs = input.runId === undefined ? started : runsOfTurn(started, input.runId);

  const providerTurns = (where: Fragment) => sql<ProviderTurnRow>`
    SELECT turn.provider_turn_id, turn.thread_id, attempt.run_id, turn.status,
      COALESCE(json_extract(run.payload_json, '$.modelSelection.model'),
        json_extract(thread.payload_json, '$.modelSelection.model')) AS model,
      json_extract(turn.payload_json, '$.turnTokenUsage') AS usage
    FROM orchestration_v2_projection_provider_turns turn
    LEFT JOIN orchestration_v2_projection_run_attempts attempt
      ON attempt.attempt_id = turn.run_attempt_id
    LEFT JOIN orchestration_v2_projection_runs run ON run.run_id = attempt.run_id
    LEFT JOIN orchestration_v2_projection_threads thread ON thread.thread_id = turn.thread_id
    WHERE ${where}`;
  const requestRows = (where: Fragment) => sql<RequestRow>`
    SELECT provider_turn_id, root_provider_turn_id, thread_id, kind, subagent, model, speed,
      complete, uncached_input_tokens, cached_input_tokens, cache_creation_tokens,
      output_tokens, reasoning_tokens, started_ms, first_output_ms, completed_ms
    FROM orchestration_v2_model_requests WHERE ${where}`;

  let turns: readonly ProviderTurnRow[];
  let requests: readonly RequestRow[];
  if (input.runId === undefined) {
    const family = among(yield* subagentFamily(threadId));
    turns = yield* providerTurns(sql`turn.thread_id IN ${family}`);
    requests = yield* requestRows(sql`thread_id IN ${family}`);
  } else {
    const work = yield* withDelegatedRuns(runs.map((run) => ({ threadId, runId: run.run_id })));
    turns = yield* providerTurns(sql`turn.thread_id IN ${among(work.map((run) => run.threadId))}
      AND attempt.run_id IN ${among(work.map((run) => run.runId))}`);
    requests = yield* requestRows(
      sql`root_provider_turn_id IN ${among(turns.map((turn) => turn.provider_turn_id))}`,
    );
  }

  const runByTurn = new Map(
    turns
      .filter((turn) => turn.thread_id === threadId)
      .map((turn) => [turn.provider_turn_id, turn.run_id]),
  );
  const runIds = among(runs.map((run) => run.run_id));
  const nodes = yield* sql<{
    readonly run_id: string;
    readonly kind: string;
    readonly status: string;
    readonly started_at: string;
    readonly completed_at: string | null;
  }>`SELECT run_id, kind, status, started_at, completed_at
    FROM orchestration_v2_projection_nodes
    WHERE thread_id = ${threadId} AND run_id IN ${runIds}
      AND kind IN ('tool_call', 'hook', 'subagent') AND started_at IS NOT NULL`;
  const questions = yield* sql<{
    readonly provider_turn_id: string;
    readonly status: string;
    readonly created_at: string;
    readonly resolved_at: string | null;
  }>`SELECT provider_turn_id, status, created_at, resolved_at
    FROM orchestration_v2_projection_runtime_requests
    WHERE thread_id = ${threadId} AND provider_turn_id IS NOT NULL`;

  const activities = new Map<string, MutableActivity>();
  for (const run of runs) {
    const ended = run.completed_at === null ? null : Date.parse(run.completed_at);
    if (ended === null && ENDED.has(run.status)) continue;
    activities.set(run.run_id, {
      turn: { startMs: Date.parse(run.started_at!), endMs: ended ?? nowMs },
      waiting: [],
      model: [],
      tools: [],
      subagents: [],
    });
  }
  const spanOf = (start: string, end: string | null, settled: boolean): TimeSpan | null => {
    if (end === null && settled) return null;
    return { startMs: Date.parse(start), endMs: end === null ? nowMs : Date.parse(end) };
  };
  for (const node of nodes) {
    const span = spanOf(node.started_at, node.completed_at, ENDED.has(node.status));
    const activity = activities.get(node.run_id);
    if (span !== null) activity?.[node.kind === "subagent" ? "subagents" : "tools"].push(span);
  }
  for (const question of questions) {
    const span = spanOf(question.created_at, question.resolved_at, question.status !== "pending");
    if (span !== null)
      activities.get(runByTurn.get(question.provider_turn_id) ?? "")?.waiting.push(span);
  }
  for (const request of requests) {
    if (request.started_ms === null || request.subagent === 1 || request.thread_id !== threadId)
      continue;
    activities
      .get(runByTurn.get(request.root_provider_turn_id) ?? "")
      ?.model.push({ startMs: request.started_ms, endMs: request.completed_ms });
  }

  return {
    turns: runs.length,
    running: runs.some((run) => !ENDED.has(run.status)),
    tokens: sumUsage({ threadId, turns, requests, rates: input.rates }),
    time: partitionWorkingTime([...activities.values()]),
  } satisfies AgentUsage;
});

type MutableActivity = { readonly turn: TurnActivity["turn"] } & {
  readonly [K in Exclude<keyof TurnActivity, "turn">]: TimeSpan[];
};

/**
 * A Turn that a wake continued counts from the prompt that began its work, as its working time
 * does, so it covers the Turns in between.
 */
function runsOfTurn(runs: readonly RunRow[], runId: string): readonly RunRow[] {
  const last = runs.find((run) => run.run_id === runId);
  if (last === undefined) return [];
  const since = Date.parse(last.work_started_at ?? last.started_at!);
  return runs.filter(
    (run) => run === last || (run.ordinal < last.ordinal && Date.parse(run.started_at!) >= since),
  );
}

/** The conversation and every subagent's under it. A fork is a conversation of its own. */
const subagentFamily = Effect.fnUntraced(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string; readonly parent_id: string | null }>`
    SELECT thread_id, json_extract(payload_json, '$.lineage.parentThreadId') AS parent_id
    FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.lineage.rootThreadId') = (
        SELECT json_extract(payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId})
      AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'`;
  const children = Map.groupBy(rows, (row) => row.parent_id);
  const family = [threadId];
  for (const member of family)
    for (const child of children.get(member) ?? []) family.push(child.thread_id);
  return family;
});

/** The Turns themselves and, through every level, the ones answering tasks they delegated. */
const withDelegatedRuns = Effect.fnUntraced(function* (
  runs: readonly { readonly threadId: string; readonly runId: string }[],
) {
  const sql = yield* SqlClient.SqlClient;
  const found = new Map(runs.map((run) => [run.runId, run]));
  let frontier = runs;
  while (frontier.length > 0) {
    const rows = yield* sql<{ readonly threadId: string; readonly runId: string }>`
      SELECT run.thread_id AS threadId, run.run_id AS runId
      FROM orchestration_v2_projection_subagents task
      JOIN orchestration_v2_projection_runs run ON run.thread_id = task.child_thread_id
        AND json_extract(run.payload_json, '$.delegatedTaskId') = task.subagent_id
      WHERE task.thread_id IN (SELECT value FROM json_each(${JSON.stringify(
        frontier.map((run) => run.threadId),
      )}))
        AND task.run_id IN (SELECT value FROM json_each(${JSON.stringify(
          frontier.map((run) => run.runId),
        )}))`;
    frontier = rows.filter((row) => !found.has(row.runId));
    for (const run of frontier) found.set(run.runId, run);
  }
  return [...found.values()];
});
