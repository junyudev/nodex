import { describe, expect, it } from "vitest";

import { ccusageInsightsData } from "./adapter";
import dailyByAgent from "./fixtures/daily-by-agent.json";
import noCost from "./fixtures/no-cost.json";
import { CcusageError, parseCcusageReport } from "./run";

describe("ccusage Insights data", () => {
  it("keeps every day and maps model token buckets and source display names", () => {
    const report = parseCcusageReport(JSON.stringify(dailyByAgent));
    const data = ccusageInsightsData({ ...report, daily: report.daily.toReversed() }, "UTC");

    expect([...new Set(data.models.map(({ day }) => day))]).toEqual([
      "1970-01-21",
      "2025-12-27",
      "2025-12-30",
      "2025-12-31",
      "2026-04-21",
    ]);
    expect(data.models).toContainEqual({
      day: "2025-12-27",
      model: "pi-mystery-1",
      uncachedInputTokens: 2802,
      cachedInputTokens: 353,
      cacheCreationTokens: 127,
      outputTokens: 281,
      requests: null,
      costUsd: 3.25,
      cacheSavingsUsd: null,
      priced: true,
    });
    expect(data.models).toContainEqual(
      expect.objectContaining({ model: "pi-mystery-2", costUsd: 0, priced: true }),
    );
    expect(data.sources).toEqual(
      expect.arrayContaining([
        { day: "2025-12-27", source: "pi-agent", tokens: 7531 },
        { day: "2025-12-27", source: "Codex", tokens: 150 },
        // Goose's totalTokens includes 30 extra tokens outside the four buckets.
        { day: "2025-12-27", source: "Goose", tokens: 150 },
        expect.objectContaining({ source: "GitHub Copilot CLI" }),
      ]),
    );
    expect(data).toMatchObject({ messages: null, hours: null, agents: null, library: null });
  });

  it("counts dated sessions on their last-active day in the report time zone", () => {
    const report = parseCcusageReport(JSON.stringify(dailyByAgent));

    expect(ccusageInsightsData(report, "UTC").conversations).toEqual([
      ["2025-12-27", 1],
      ["2025-12-30", 1],
    ]);
    expect(ccusageInsightsData(report, "Asia/Singapore").conversations).toEqual([
      ["2025-12-27", 1],
      ["2025-12-31", 1],
    ]);
  });

  it("distinguishes absent prices and leaves undated sessions unknown", () => {
    const report = parseCcusageReport(JSON.stringify(noCost));

    expect(ccusageInsightsData(report, "UTC")).toEqual({
      models: [
        {
          day: "2026-04-21",
          model: "kimi-for-coding",
          uncachedInputTokens: 1000,
          cachedInputTokens: 2000,
          cacheCreationTokens: 0,
          outputTokens: 500,
          requests: null,
          costUsd: 0,
          cacheSavingsUsd: null,
          priced: false,
        },
      ],
      speeds: null,
      sources: [{ day: "2026-04-21", source: "Kimi", tokens: 3500 }],
      conversations: null,
      messages: null,
      hours: null,
      agents: null,
      library: null,
    });
  });
});

describe("ccusage JSON boundary", () => {
  it.each([
    ["broken JSON", "{"],
    [
      "a daily row without its agent breakdown",
      JSON.stringify({
        ...dailyByAgent,
        daily: [{ ...dailyByAgent.daily[0], agents: undefined }],
      }),
    ],
    ["a session row without its identifier", '{"daily":[],"session":[{"agent":"codex"}]}'],
    [
      "a token count encoded as a string",
      JSON.stringify({
        ...dailyByAgent,
        daily: [{ ...dailyByAgent.daily[0], inputTokens: "11" }],
      }),
    ],
  ])("reports %s as a typed error with stderr", (_, stdout) => {
    const parse = () => parseCcusageReport(stdout, "ccusage diagnostic\n");

    expect(parse).toThrow(CcusageError);
    expect(parse).toThrow(
      expect.objectContaining({ kind: "invalid-report", stderr: "ccusage diagnostic\n" }),
    );
  });
});
