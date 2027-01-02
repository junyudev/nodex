import { readFile, writeFile } from "node:fs/promises";

import type {
  InsightsAgentDay,
  InsightsData,
  InsightsModelDay,
  InsightsSpeedDay,
} from "../src/data";
import type { InsightsPageData } from "../src/hosts/page";

/**
 * A page with made-up history for looking at Insights without an agent history: `--full` fills
 * every part Nodex can, otherwise only what nodex-card reads.
 */
const full = process.argv.includes("--full");
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const day = (offset: number) =>
  new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const models: InsightsModelDay[] = [];
const sources: InsightsData["sources"][number][] = [];
const speeds: InsightsSpeedDay[] = [];
const messages: [string, number][] = [];
const hours: [string, number, number][] = [];
const agents: InsightsAgentDay[] = [];
const families = [
  ["claude-opus-4-5", "Claude Code", 1, 58],
  ["claude-sonnet-4-5", "Claude Code", 0.7, 79],
  ["gpt-5.1-codex", "Codex", 0.55, 66],
  ["gpt-5-mini", "Codex", 0.12, 142],
] as const;
for (let offset = 300; offset >= 0; offset -= 1) {
  const date = day(offset);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (random() < (weekday === 0 || weekday === 6 ? 0.45 : 0.12)) continue;
  const growth = 0.35 + (300 - offset) / 300;
  let dayTokens = 0;
  for (const [model, source, weight, tokensPerSecond] of families) {
    if (random() > 0.85) continue;
    const scale = weight * growth * (0.4 + random()) * 2_400_000;
    const cached = Math.round(scale * 0.86);
    const uncached = Math.round(scale * 0.08);
    const created = Math.round(scale * 0.04);
    const output = Math.round(scale * 0.02);
    const tokens = cached + uncached + created + output;
    dayTokens += tokens;
    const costUsd = (uncached * 3 + cached * 0.3 + created * 3.75 + output * 15) / 1_000_000;
    models.push({
      day: date,
      model,
      uncachedInputTokens: uncached,
      cachedInputTokens: cached,
      cacheCreationTokens: created,
      outputTokens: output,
      requests: full ? Math.round(tokens / 52_000) : null,
      costUsd,
      cacheSavingsUsd: full ? (cached * 2.7) / 1_000_000 : null,
      priced: true,
    });
    sources.push({ day: date, source, tokens });
    // Nodex ran about a third of the requests, a few of them on a faster tier.
    const timed = Math.round(tokens / 160_000);
    for (const [tier, share, pace] of [
      ["standard", 0.9, 1],
      ["fast", 0.1, 2.4],
    ] as const) {
      const requests = Math.round(timed * share);
      if (requests === 0) continue;
      const outputTokens = requests * 480;
      speeds.push({
        day: date,
        model,
        tier,
        requests,
        outputTokens,
        writingMs: Math.round((outputTokens / (tokensPerSecond * pace)) * 1_000),
        waitingMs: Math.round(requests * (1_200 + random() * 1_400)),
      });
    }
  }
  messages.push([date, Math.round(dayTokens / 1_400_000) + 2]);
  for (let hour = 8; hour < 25; hour += 1) {
    if (random() < 0.35) continue;
    hours.push([date, hour % 24, Math.round((dayTokens / 12) * random())]);
  }
  agents.push({
    day: date,
    turns: Math.round(dayTokens / 900_000),
    activeSeconds: Math.round(dayTokens / 220),
    peakAgents: 1 + Math.floor(random() * 6),
  });
}

const data: InsightsData = {
  models,
  sources,
  speeds: full ? speeds : null,
  messages: full ? messages : null,
  conversations: full
    ? messages.map(([date, count]) => [date, Math.ceil(count / 6)] as const)
    : null,
  hours: full ? hours : null,
  agents: full ? agents : null,
  library: full
    ? {
        pageTotal: 412,
        blockTotal: 18_204,
        taskTotal: 236,
        tasksDoneTotal: 171,
        pagesCreated: messages.map(([date, count]) => [date, Math.round(count / 9)] as const),
        tasksDone: messages.map(([date, count]) => [date, Math.round(count / 7)] as const),
      }
    : null,
};
const page: InsightsPageData = {
  data,
  span: full ? null : { period: "year", firstDay: `${day(0).slice(0, 4)}-01-01`, lastDay: day(0) },
  timeZone: "UTC",
  locale: null,
  name: null,
};
const html = await readFile(new URL("../dist/insights.html", import.meta.url), "utf8");
const json = JSON.stringify(page).replaceAll("<", "\\u003c");
await writeFile(
  new URL(`../dist/preview${full ? "-full" : ""}.html`, import.meta.url),
  html.replace(
    '<script id="insights-data" type="application/json"></script>',
    () => `<script id="insights-data" type="application/json">${json}</script>`,
  ),
);
