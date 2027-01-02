import type { DayCount, InsightsData } from "@nodex/insights/data";

import { isIsoDay, type CcusageReport, type CcusageTokens } from "./run";

// Display names from ccusage's supported-sources guide.
export const ccusageSourceNames = {
  amp: "Amp",
  antigravity: "Antigravity",
  claude: "Claude Code",
  cline: "Cline",
  codebuff: "Codebuff",
  codex: "Codex",
  copilot: "GitHub Copilot CLI",
  droid: "Droid",
  dsh: "DeepSeek Harness",
  gemini: "Gemini CLI",
  goose: "Goose",
  grok: "Grok Build CLI",
  hermes: "Hermes Agent",
  kilo: "Kilo",
  kimi: "Kimi",
  openclaw: "OpenClaw",
  opencode: "OpenCode",
  pi: "pi-agent",
  qwen: "Qwen",
  zcode: "ZCode",
} as const;

function sourceName(id: string): string {
  if (Object.hasOwn(ccusageSourceNames, id)) {
    return ccusageSourceNames[id as keyof typeof ccusageSourceNames];
  }
  return id.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function processedTokens({
  inputTokens,
  cacheReadTokens,
  cacheCreationTokens,
  outputTokens,
}: CcusageTokens): number {
  // Unified input already excludes both cache buckets. totalTokens can include other usage.
  return inputTokens + cacheReadTokens + cacheCreationTokens + outputTokens;
}

/** A session belongs to the local day of its reported last activity, when known. */
function conversationDays(
  sessions: CcusageReport["session"],
  timeZone: string,
): readonly DayCount[] | null {
  const dayFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const lastActivity = session.metadata?.lastActivity;
    if (typeof lastActivity !== "string") continue;
    const date = lastActivity.slice(0, 10);
    if (!isIsoDay(date)) continue;
    const time = Date.parse(lastActivity);
    if (!Number.isFinite(time)) continue;
    const day = lastActivity === date ? date : dayFormat.format(time);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts.size === 0 ? null : [...counts].sort(([a], [b]) => a.localeCompare(b));
}

export function ccusageInsightsData(report: CcusageReport, timeZone: string): InsightsData {
  // Insights uses the first model and source dates to find the start of All time.
  const days = report.daily.toSorted((a, b) => a.period.localeCompare(b.period));
  return {
    models: days.flatMap(({ period: day, modelBreakdowns }) =>
      modelBreakdowns.map((model) => ({
        day,
        model: model.modelName.replace(/^\[[^\]]+\]\s+/, ""),
        uncachedInputTokens: model.inputTokens,
        cachedInputTokens: model.cacheReadTokens,
        cacheCreationTokens: model.cacheCreationTokens,
        outputTokens: model.outputTokens,
        requests: null,
        costUsd: model.cost ?? 0,
        cacheSavingsUsd: null,
        priced: model.cost !== undefined,
      })),
    ),
    speeds: null,
    sources: days.flatMap(({ period: day, agents }) =>
      agents.map((agent) => ({
        day,
        source: sourceName(agent.agent),
        tokens: processedTokens(agent),
      })),
    ),
    messages: null,
    conversations: conversationDays(report.session, timeZone),
    hours: null,
    agents: null,
    library: null,
  };
}
