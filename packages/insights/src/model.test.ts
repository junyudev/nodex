import { describe, expect, it } from "vitest";

import {
  fromUsageHistory,
  type InsightsData,
  type InsightsLibrary,
  type UsageHistory,
} from "./data";
import { axisMaximum, heatStep, modelFamily, shareLabel } from "./format";
import { projectInsights, tokenSeries, type InsightsPeriod } from "./model";

type InsightsModelDay = UsageHistory["models"][number];

const modelDay = (
  day: string,
  model: string,
  overrides: Partial<InsightsModelDay> = {},
): InsightsModelDay => ({
  day,
  provider: model.startsWith("claude") ? "claude" : "codex",
  model,
  uncachedInputTokens: 100,
  cachedInputTokens: 900,
  cacheCreationTokens: 0,
  outputTokens: 0,
  requests: 1,
  costUsd: 2,
  cacheSavingsUsd: 5,
  priced: true,
  ...overrides,
});

const usage = (overrides: Partial<UsageHistory> = {}): UsageHistory => ({
  access: "granted",
  revision: 1,
  scan: { state: "idle", filesDone: 0, filesTotal: 0, failedFiles: 0, finishedAtMs: 1 },
  pricing: "fresh",
  models: [],
  speeds: [],
  messages: [],
  conversations: [],
  hours: [],
  agents: [],
  library: null,
  ...overrides,
});

const content: InsightsLibrary = {
  pageTotal: 40,
  blockTotal: 900,
  taskTotal: 30,
  tasksDoneTotal: 12,
  pagesCreated: [["2026-11-01", 3]],
  tasksDone: [
    ["2026-01-01", 9],
    ["2026-11-01", 2],
  ],
};

const project = (snapshot: UsageHistory, period: InsightsPeriod = "30d", today = "2026-11-07") =>
  projectInsights({ data: fromUsageHistory({ ...snapshot, library: content }), period, today });

describe("projectInsights", () => {
  it("counts only what falls inside the period", () => {
    const view = project(
      usage({
        models: [modelDay("2026-11-01", "claude-opus-5-5"), modelDay("2026-01-01", "gpt-6.1-sol")],
        messages: [
          ["2026-11-01", 4],
          ["2026-01-01", 50],
        ],
      }),
    );
    expect(view.tokens).toBe(1000);
    expect(view.costUsd).toBe(2);
    expect(view.messages).toBe(4);
    expect(view.tasksDone).toBe(2);
    expect(view.pagesCreated).toBe(3);
    expect(view.models.map((model) => model.model)).toEqual(["claude-opus-5-5"]);
    // Library totals describe the Library as it is now, whatever the period.
    expect(view.tasksDoneTotal).toBe(12);
    expect(view.blockTotal).toBe(900);
  });

  it("includes the first and last day of a period and has one entry per day", () => {
    const view = project(
      usage({
        models: [modelDay("2026-11-01", "gpt-6.1-sol"), modelDay("2026-11-07", "gpt-6.1-sol")],
      }),
      "7d",
    );
    expect(view.days).toHaveLength(7);
    expect(view.firstDay).toBe("2026-11-01");
    expect(view.tokens).toBe(2000);
  });

  it("starts all time at the earliest thing it knows about", () => {
    const view = project(usage({ models: [modelDay("2026-03-02", "gpt-6.1-sol")] }), "all");
    expect(view.firstDay).toBe("2026-01-01");
  });

  it("ranks models and gives each a share of the total", () => {
    const view = project(
      usage({
        models: [
          modelDay("2026-11-01", "gpt-6.1-sol", { uncachedInputTokens: 750, cachedInputTokens: 0 }),
          modelDay("2026-11-02", "claude-opus-5-5", {
            uncachedInputTokens: 250,
            cachedInputTokens: 0,
          }),
        ],
      }),
    );
    expect(view.models.map((model) => [model.model, model.share])).toEqual([
      ["gpt-6.1-sol", 0.75],
      ["claude-opus-5-5", 0.25],
    ]);
    expect(view.days.find((day) => day.day === "2026-11-01")?.gpt).toBe(750);
  });

  it("weighs each model's speed by how long it wrote, one tier at a time", () => {
    const speed = { day: "2026-11-01", model: "claude-opus-5-5", tier: "standard" } as const;
    const view = project(
      usage({
        models: [modelDay("2026-11-01", "claude-opus-5-5"), modelDay("2026-11-01", "gpt-6.1-sol")],
        speeds: [
          { ...speed, requests: 1, outputTokens: 100, writingMs: 1_000, waitingMs: 3_000 },
          {
            ...speed,
            day: "2026-11-02",
            requests: 3,
            outputTokens: 500,
            writingMs: 9_000,
            waitingMs: 1_000,
          },
          {
            ...speed,
            tier: "fast",
            requests: 2,
            outputTokens: 400,
            writingMs: 2_000,
            waitingMs: 800,
          },
          {
            ...speed,
            day: "2026-01-01",
            requests: 9,
            outputTokens: 9_000,
            writingMs: 1_000,
            waitingMs: 0,
          },
        ],
      }),
    );
    expect(view.models.map((model) => [model.model, model.speeds])).toEqual([
      [
        "claude-opus-5-5",
        [
          { tier: "standard", requests: 4, tokensPerSecond: 60, firstOutputMs: 1_000 },
          { tier: "fast", requests: 2, tokensPerSecond: 200, firstOutputMs: 400 },
        ],
      ],
      ["gpt-6.1-sol", []],
    ]);
  });

  it("reports the cache share and models without a price", () => {
    const view = project(
      usage({
        models: [
          modelDay("2026-11-01", "gpt-6.1-sol"),
          modelDay("2026-11-01", "mystery", { priced: false, costUsd: 0 }),
        ],
      }),
    );
    expect(view.cachedShare).toBe(0.9);
    expect(view.unpricedModels).toBe(1);
  });

  it("measures the longest unbroken run of active days and finds the biggest day", () => {
    const view = project(
      usage({
        models: [
          modelDay("2026-11-01", "gpt-6.1-sol"),
          modelDay("2026-11-02", "gpt-6.1-sol", { uncachedInputTokens: 5000 }),
          modelDay("2026-11-03", "gpt-6.1-sol"),
          modelDay("2026-11-05", "gpt-6.1-sol"),
        ],
      }),
    );
    expect(view.longestStreak).toBe(3);
    expect(view.activeDays).toBe(4);
    expect(view.biggestDay?.day).toBe("2026-11-02");
  });

  it("takes the period's busiest moment and adds up agent time", () => {
    const view = project(
      usage({
        agents: [
          { day: "2026-11-01", turns: 3, activeSeconds: 3600, peakAgents: 4 },
          { day: "2026-11-02", turns: 5, activeSeconds: 7200, peakAgents: 19 },
          { day: "2026-01-02", turns: 5, activeSeconds: 7200, peakAgents: 40 },
        ],
      }),
    );
    expect(view.peakAgents).toBe(19);
    expect(view.peakAgentsDay).toBe("2026-11-02");
    expect(view.agentTurns).toBe(8);
    expect(view.agentHours).toBe(3);
  });

  it("keeps the last seven days by the hour for a week's card", () => {
    const view = project(
      usage({
        hours: [
          ["2026-11-07", 23, 80],
          ["2026-11-01", 0, 20],
          ["2026-10-31", 5, 999],
        ],
      }),
    );
    expect(view.recentHours.map((row) => row.day)[0]).toBe("2026-11-01");
    expect(view.recentHours[0]?.hours[0]).toBe(20);
    expect(view.recentHours[6]?.hours[23]).toBe(80);
    expect(view.hours[5]).toBe(999);
  });

  it("lays days out in Sunday-first weeks", () => {
    const view = project(usage(), "7d");
    // 2026-11-01 is a Sunday, so the period is exactly one week.
    expect(view.calendar.weeks).toHaveLength(1);
    expect(view.calendar.weeks[0]?.[0]?.day).toBe("2026-11-01");
    expect(view.calendar.weeks[0]?.[6]?.day).toBe("2026-11-07");
  });

  it("works with no Core content available", () => {
    const view = projectInsights({
      data: fromUsageHistory(usage({ models: [modelDay("2026-11-01", "gpt-6.1-sol")] })),
      period: "30d",
      today: "2026-11-07",
    });
    expect(view.pageTotal).toBeNull();
    expect(view.tasksDone).toBe(0);
    expect(view.tokens).toBe(1000);
  });

  it("says nothing clever about an empty period", () => {
    expect(project(usage()).highlights).toEqual([]);
  });

  it("describes the biggest day, the night share and what a message sets off", () => {
    const view = project(
      usage({
        models: [
          modelDay("2026-11-01", "gpt-6.1-sol"),
          modelDay("2026-11-02", "gpt-6.1-sol", { uncachedInputTokens: 9100 }),
        ],
        messages: [["2026-11-01", 10]],
        hours: [
          ["2026-11-01", 23, 300],
          ["2026-11-01", 12, 700],
        ],
      }),
    );
    expect(view.highlights.map((highlight) => highlight.lead)).toEqual([
      "Nov 2 was your biggest day.",
      "30% of your tokens burn after 10pm.",
      "Every message you send sets off 1.1K tokens.",
    ]);
  });
});

describe("tokenSeries", () => {
  it("draws days while bars stay readable and weeks beyond that", () => {
    const models = [modelDay("2026-11-01", "gpt-6.1-sol")];
    expect(tokenSeries(project(usage({ models }), "90d"))).toHaveLength(90);
    const weekly = tokenSeries(project(usage({ models }), "12m"));
    expect(weekly).toHaveLength(53);
    expect(weekly.reduce((sum, point) => sum + point.tokens, 0)).toBe(1000);
  });
});

describe("insights formatting", () => {
  it("groups a model into its maker's color", () => {
    expect(modelFamily("claude-opus-5-5")).toBe("claude");
    expect(modelFamily("gpt-6.1-sol")).toBe("gpt");
    expect(modelFamily("o3-mini")).toBe("gpt");
    expect(modelFamily("deepseek-v4")).toBe("other");
  });

  it("keeps empty days apart from quiet ones and the largest in the top shade", () => {
    expect(heatStep(0, 100, 5)).toBe(-1);
    expect(heatStep(5, 0, 5)).toBe(-1);
    expect(heatStep(1, 100, 5)).toBe(0);
    expect(heatStep(100, 100, 5)).toBe(4);
  });

  it.each([
    [0, 1],
    [3, 5],
    [4.9e9, 5e9],
    [5.1e9, 1e10],
    [1.2e9, 2e9],
    [2.2e6, 2.5e6],
  ])("rounds an axis holding %d up to %d", (value, top) => {
    expect(axisMaximum(value)).toBeCloseTo(top, 3);
  });

  it("never rounds a real share down to nothing", () => {
    expect(shareLabel(0)).toBe("0%");
    expect(shareLabel(0.004)).toBe("<1%");
    expect(shareLabel(0.746)).toBe("75%");
  });
});

describe("a source that cannot tell", () => {
  const ccusageLike: InsightsData = {
    models: [
      {
        day: "2026-11-01",
        model: "claude-sonnet-4-5",
        uncachedInputTokens: 100,
        cachedInputTokens: 900,
        cacheCreationTokens: 0,
        outputTokens: 0,
        requests: null,
        costUsd: 1,
        cacheSavingsUsd: null,
        priced: true,
      },
    ],
    sources: [{ day: "2026-11-01", source: "OpenCode", tokens: 1000 }],
    speeds: null,
    messages: null,
    conversations: null,
    hours: null,
    agents: null,
    library: null,
  };

  it("leaves out what depends on it instead of reading zero", () => {
    const view = projectInsights({ data: ccusageLike, period: "30d", today: "2026-11-07" });
    expect(view.known).toEqual({
      messages: false,
      conversations: false,
      requests: false,
      hours: false,
      agents: false,
      cacheSavings: false,
      library: false,
    });
    expect(view.cacheSavingsUsd).toBeNull();
    expect(view.sources).toEqual(["OpenCode"]);
    expect(view.tokens).toBe(1000);
  });

  it("opens on a fixed span such as one calendar year", () => {
    const view = projectInsights({
      data: ccusageLike,
      period: "all",
      today: "2026-11-07",
      span: { period: "year", firstDay: "2026-01-01", lastDay: "2026-12-31" },
    });
    expect(view.period).toBe("year");
    expect(view.firstDay).toBe("2026-01-01");
    expect(view.lastDay).toBe("2026-12-31");
    expect(view.days).toHaveLength(365);
  });
});

describe("fromUsageHistory", () => {
  it("names the agents whose history it counted", () => {
    const data = fromUsageHistory(
      usage({
        models: [modelDay("2026-11-01", "claude-opus-5-5"), modelDay("2026-11-01", "gpt-6.1-sol")],
      }),
    );
    expect(data.sources.map(({ source }) => source).sort()).toEqual(["Claude Code", "Codex"]);
    expect(data.models[0]).not.toHaveProperty("provider");
  });
});
