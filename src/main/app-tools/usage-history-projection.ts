import { modelSpeeds, type UsageHistoryResult } from "../../shared/usage-history";

interface DayRange {
  readonly since?: string;
  readonly until?: string;
}

export function usageHistoryInRange(
  snapshot: UsageHistoryResult,
  { since, until }: DayRange,
): UsageHistoryResult {
  if (since === undefined && until === undefined) return snapshot;
  const includes = (day: string) =>
    (since === undefined || day >= since) && (until === undefined || day <= until);
  const { library } = snapshot;
  return {
    ...snapshot,
    models: snapshot.models.filter(({ day }) => includes(day)),
    speeds: snapshot.speeds.filter(({ day }) => includes(day)),
    messages: snapshot.messages.filter(([day]) => includes(day)),
    conversations: snapshot.conversations.filter(([day]) => includes(day)),
    hours: snapshot.hours.filter(([day]) => includes(day)),
    agents: snapshot.agents.filter(({ day }) => includes(day)),
    library: library && {
      ...library,
      pagesCreated: library.pagesCreated.filter(([day]) => includes(day)),
      tasksDone: library.tasksDone.filter(([day]) => includes(day)),
    },
  };
}

const count = new Intl.NumberFormat("en-US").format;
const percent = new Intl.NumberFormat("en-US", { style: "percent" }).format;
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
}).format;
const sumCounts = (rows: UsageHistoryResult["messages"]) =>
  rows.reduce((total, [, value]) => total + value, 0);

export function summarizeUsageHistory(
  { access, models, speeds, messages, agents, library, scan }: UsageHistoryResult,
  { since, until }: DayRange,
): string {
  if (access !== "granted")
    return "The person has not allowed Nodex to read Claude Code and Codex history. They can allow it in Settings or in Insights.";

  let tokens = 0;
  let cacheReads = 0;
  let cost = 0;
  let priced = false;
  const modelTokens = new Map<string, number>();
  const unpricedModels = new Set<string>();
  for (const row of models) {
    const processed =
      row.uncachedInputTokens + row.cachedInputTokens + row.cacheCreationTokens + row.outputTokens;
    tokens += processed;
    cacheReads += row.cachedInputTokens;
    if (row.priced) {
      cost += row.costUsd;
      priced = true;
    } else {
      unpricedModels.add(row.model);
    }
    modelTokens.set(row.model, (modelTokens.get(row.model) ?? 0) + processed);
  }
  const topModels = [...modelTokens]
    .sort(
      ([modelA, tokensA], [modelB, tokensB]) => tokensB - tokensA || modelA.localeCompare(modelB),
    )
    .slice(0, 3)
    .map(([model]) => model);
  const peak = agents.reduce((highest, { peakAgents }) => Math.max(highest, peakAgents), 0);

  const period = [since && `from ${since}`, until && `through ${until}`].filter(Boolean).join(" ");
  const lines = [
    `${count(tokens)} tokens processed (${percent(tokens ? cacheReads / tokens : 0)} cache reads), ${count(sumCounts(messages))} messages, ${count(peak)} peak concurrent agents ${period || "across all recorded history"}.`,
  ];
  if (priced) lines.push(`${usd(cost)} at API list price.`);
  if (unpricedModels.size > 0)
    lines.push(
      `Pricing unavailable for ${count(unpricedModels.size)} ${unpricedModels.size === 1 ? "model" : "models"}.`,
    );
  if (topModels.length > 0) lines.push(`${topModels.join(", ")} led by tokens processed.`);
  const speedOf = modelSpeeds(speeds);
  const measured = topModels.flatMap((model) => {
    const usual = speedOf.get(model)?.[0];
    if (usual === undefined) return [];
    const tier = usual.tier === "standard" ? "" : ` on the ${usual.tier} tier`;
    return [`${model} ${count(Math.round(usual.tokensPerSecond))} tokens/s${tier}`];
  });
  if (measured.length > 0) lines.push(`Output speed in Nodex: ${measured.join(", ")}.`);
  lines.push(
    library
      ? `${count(sumCounts(library.tasksDone))} tasks done, ${count(sumCounts(library.pagesCreated))} Pages created.`
      : "Library activity is unavailable.",
  );
  if (scan.state === "scanning") lines.push("History is still being read.");
  return lines.join(" ");
}
