import { describe, expect, test } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { usageHistorySchema } from "../../shared/nodex-app-tools/usage-history-schema";
import type { UsageHistoryResult, UsageModelDay } from "../../shared/usage-history";
import { UsageHistory } from "../usage-history/UsageHistory";
import { make } from "./UsageHistoryAppTools";
import { usageHistoryInRange } from "./usage-history-projection";

const days = ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02"];
const dailyCounts = days.map((day, index) => [day, index + 1] as const);
const model = (day: string): UsageModelDay => ({
  day,
  provider: "claude",
  model: "example-model",
  uncachedInputTokens: 10,
  cachedInputTokens: 75,
  cacheCreationTokens: 5,
  outputTokens: 10,
  requests: 1,
  costUsd: 0.25,
  cacheSavingsUsd: 0.1,
  priced: true,
});
const snapshot: UsageHistoryResult = {
  access: "granted",
  revision: 1,
  scan: { state: "idle", filesDone: 1, filesTotal: 1, failedFiles: 0, finishedAtMs: 1 },
  pricing: "fresh",
  models: days.map(model),
  speeds: days.map((day) => ({
    day,
    model: "example-model",
    tier: "standard",
    requests: 1,
    outputTokens: 10,
    writingMs: 1_000,
    waitingMs: 500,
  })),
  messages: dailyCounts,
  conversations: dailyCounts,
  hours: days.map((day) => [day, 5, 100]),
  agents: days.map((day, index) => ({
    day,
    turns: 1,
    activeSeconds: 10,
    peakAgents: index + 1,
  })),
  library: {
    pageTotal: 99,
    blockTotal: 200,
    taskTotal: 50,
    tasksDoneTotal: 20,
    pagesCreated: dailyCounts,
    tasksDone: dailyCounts,
  },
};

const loadTool = (history: UsageHistoryResult) =>
  make.pipe(
    Effect.provideService(UsageHistory, {
      read: () => Effect.succeed(history),
      readAccess: Effect.succeed({ access: history.access }),
      setAccess: () => Effect.succeed({ access: history.access }),
    }),
  );

describe("get_usage_history", () => {
  test("accepts real zones and calendar days, and defaults to all origins", () => {
    expect(usageHistorySchema.parse({})).toEqual({ origin: "all" });
    expect(
      usageHistorySchema.parse({
        timeZone: "Asia/Kathmandu",
        origin: "nodex",
        since: "2024-02-29",
        until: "2024-02-29",
      }),
    ).toMatchObject({ timeZone: "Asia/Kathmandu", origin: "nodex" });
    for (const input of [
      { timeZone: "Fictional/Zone" },
      { timeZone: "+05:45" },
      { origin: "external" },
      { since: "2023-02-29" },
      { until: "2024-2-29" },
      { since: "2024-03-01", until: "2024-02-29" },
      { granted: true },
    ])
      expect(usageHistorySchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
  });

  it.effect(
    "filters each day series inclusively and summarizes the range while retaining Library totals",
    () =>
      Effect.gen(function* () {
        const execute = yield* loadTool(snapshot);
        const result = yield* execute({ since: "2024-02-29", until: "2024-03-01" });
        expect(result.structuredContent).toEqual({
          ...snapshot,
          models: snapshot.models.slice(1, 3),
          speeds: snapshot.speeds.slice(1, 3),
          messages: dailyCounts.slice(1, 3),
          conversations: dailyCounts.slice(1, 3),
          hours: snapshot.hours.slice(1, 3),
          agents: snapshot.agents.slice(1, 3),
          library: {
            ...snapshot.library,
            pagesCreated: dailyCounts.slice(1, 3),
            tasksDone: dailyCounts.slice(1, 3),
          },
        });
        expect(result.content).toEqual([
          {
            type: "text",
            text: expect.stringMatching(
              /200 tokens processed \(75% cache reads\), 5 messages, 3 peak concurrent agents.*\$0\.50 at API list price.*example-model.*Output speed in Nodex: example-model 10 tokens\/s.*5 tasks done, 5 Pages created/,
            ),
          },
        ]);
      }),
  );

  test("supports open-ended ranges and preserves unavailable Library data", () => {
    expect(usageHistoryInRange(snapshot, { until: "2024-02-28" }).models).toEqual(
      snapshot.models.slice(0, 1),
    );
    const history = { ...snapshot, library: null };
    expect(usageHistoryInRange(history, { since: "2024-03-02" })).toMatchObject({
      models: snapshot.models.slice(-1),
      library: null,
    });
  });

  it.effect("tells the Agent where the person can give access", () =>
    Effect.gen(function* () {
      const execute = yield* loadTool({ ...snapshot, access: "unset", models: [] });
      const result = yield* execute({});
      expect(result.structuredContent?.access).toBe("unset");
      expect(result.content).toEqual([
        {
          type: "text",
          text: "The person has not allowed Nodex to read Claude Code and Codex history. They can allow it in Settings or in Insights.",
        },
      ]);
    }),
  );
});
