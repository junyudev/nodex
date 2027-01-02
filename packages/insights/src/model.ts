import { modelSpeeds, type ModelSpeed } from "../../../src/shared/usage-history";
import type { Day, InsightsData } from "./data";
import { defineMessage, getIntl, type IntlShape, type MessageDescriptor } from "./i18n";
import {
  compactNumber,
  identifyModel,
  shareCardCalendar,
  shortDay,
  type ShareCardView,
} from "@nodex/insights-cards";
import { insightHour, modelFamily, type ModelFamily } from "./format";

/** The rolling periods the page offers. */
export type InsightsPeriod = "7d" | "30d" | "90d" | "12m" | "all";

/** A fixed span someone asked for, such as one calendar year from nodex-card. */
export interface InsightsSpan {
  readonly period: "year" | "range";
  readonly firstDay: Day;
  readonly lastDay: Day;
}

export const INSIGHTS_PERIODS: readonly {
  readonly id: InsightsPeriod;
  readonly label: MessageDescriptor;
}[] = [
  {
    id: "7d",
    label: defineMessage({ id: "insights.insightsModel.periodWeek", defaultMessage: "7 days" }),
  },
  {
    id: "30d",
    label: defineMessage({ id: "insights.insightsModel.periodMonth", defaultMessage: "30 days" }),
  },
  {
    id: "90d",
    label: defineMessage({ id: "insights.insightsModel.periodQuarter", defaultMessage: "90 days" }),
  },
  {
    id: "12m",
    label: defineMessage({ id: "insights.insightsModel.periodYear", defaultMessage: "12 months" }),
  },
  {
    id: "all",
    label: defineMessage({ id: "insights.insightsModel.periodAll", defaultMessage: "All time" }),
  },
];

export type InsightsMetric = "tokens" | "messages" | "tasks" | "pages";

export interface InsightsDay {
  readonly day: string;
  readonly tokens: number;
  readonly messages: number;
  readonly tasks: number;
  readonly pages: number;
  readonly claude: number;
  readonly gpt: number;
  readonly other: number;
}

export interface InsightsModelRow {
  readonly model: string;
  readonly label: string;
  readonly family: ModelFamily;
  readonly tokens: number;
  readonly share: number;
  readonly costUsd: number;
  readonly priced: boolean;
  /** Most used tier first; empty when Nodex timed nothing on this model. */
  readonly speeds: readonly ModelSpeed[];
}

export interface InsightsSeriesPoint {
  readonly day: string;
  readonly label: string;
  readonly tokens: number;
  readonly claude: number;
  readonly gpt: number;
  readonly other: number;
}

export interface InsightsCalendar {
  /** Sunday-first weeks; a null cell lies outside the period. */
  readonly weeks: readonly (readonly (InsightsDay | null)[])[];
}

export interface InsightsHighlight {
  readonly lead: string;
  readonly detail: string;
}

/** Which parts of the page the source could fill; the rest stay out rather than read as zero. */
export interface InsightsKnown {
  readonly messages: boolean;
  readonly conversations: boolean;
  readonly requests: boolean;
  readonly hours: boolean;
  readonly agents: boolean;
  readonly cacheSavings: boolean;
  readonly library: boolean;
}

export interface InsightsView extends ShareCardView {
  readonly days: readonly InsightsDay[];
  readonly calendar: InsightsCalendar;
  readonly known: InsightsKnown;
  readonly cachedTokens: number;
  readonly unpricedModels: number;
  readonly requests: number;
  readonly biggestDay: InsightsDay | null;
  readonly models: readonly InsightsModelRow[];
  readonly peakAgentsDay: string | null;
  readonly agentTurns: number;
  readonly agentHours: number;
  readonly pageTotal: number | null;
  readonly blockTotal: number | null;
  readonly taskTotal: number | null;
  readonly tasksDoneTotal: number | null;
  readonly highlights: readonly InsightsHighlight[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const dayToUtcMs = (day: string) => Date.parse(`${day}T00:00:00.000Z`);
const utcMsToDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, delta: number) => utcMsToDay(dayToUtcMs(day) + delta * DAY_MS);

export function localToday(timeZone: string, nowMs: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowMs));
}

function earliestDay(data: InsightsData) {
  const candidates = [
    data.models[0]?.day,
    data.sources[0]?.day,
    data.messages?.[0]?.[0],
    data.agents?.[0]?.day,
    data.library?.pagesCreated[0]?.[0],
    data.library?.tasksDone[0]?.[0],
  ].filter((day): day is string => day !== undefined);
  return candidates.reduce<string | null>(
    (earliest, day) => (earliest === null || day < earliest ? day : earliest),
    null,
  );
}

function firstDayOf(period: InsightsPeriod, today: string, earliest: string | null): string {
  switch (period) {
    case "7d":
      return addDays(today, -6);
    case "30d":
      return addDays(today, -29);
    case "90d":
      return addDays(today, -89);
    case "12m":
      return addDays(today, -364);
    case "all":
      return earliest !== null && earliest < today ? earliest : today;
  }
}

function buildHighlights(
  input: {
    readonly biggestDay: InsightsDay | null;
    readonly activeDays: number;
    readonly tokens: number;
    readonly hours: readonly number[];
    readonly messages: number;
    readonly cachedShare: number;
    readonly peakAgents: number;
    readonly peakAgentsDay: string | null;
  },
  intl: IntlShape,
): readonly InsightsHighlight[] {
  const highlights: InsightsHighlight[] = [];
  const { biggestDay, activeDays, tokens, hours, messages, cachedShare } = input;
  if (biggestDay !== null && activeDays > 1) {
    const multiple = Math.round(biggestDay.tokens / (tokens / activeDays));
    highlights.push({
      lead: intl.formatMessage(
        { id: "insights.insightsModel.biggestDay", defaultMessage: "{day} was your biggest day." },
        { day: shortDay(biggestDay.day, intl) },
      ),
      detail: intl.formatMessage(
        {
          id: "insights.insightsModel.biggestDayAmount",
          defaultMessage:
            "{tokens} tokens{multiple, plural, =0 {} =1 {} other {, about #× a usual day}}.",
        },
        { tokens: compactNumber(biggestDay.tokens, intl), multiple },
      ),
    });
  }
  const total = hours.reduce((sum, value) => sum + value, 0);
  if (total > 0) {
    const night = hours.reduce((sum, value, hour) => sum + (hour >= 22 || hour < 5 ? value : 0), 0);
    const peakHour = hours.indexOf(Math.max(...hours));
    const nightShare = Math.round((night / total) * 100);
    const peakClock = insightHour(peakHour, intl);
    highlights.push(
      nightShare >= 10
        ? {
            lead: intl.formatMessage(
              {
                id: "insights.insightsModel.nightShare",
                defaultMessage: "{share} of your tokens burn after 10pm.",
              },
              { share: intl.formatNumber(nightShare / 100, { style: "percent" }) },
            ),
            detail: intl.formatMessage(
              {
                id: "insights.insightsModel.busiestHour",
                defaultMessage: "Your agents are busiest around {time}.",
              },
              { time: peakClock },
            ),
          }
        : {
            lead: intl.formatMessage(
              {
                id: "insights.insightsModel.busiestHour",
                defaultMessage: "Your agents are busiest around {time}.",
              },
              { time: peakClock },
            ),
            detail: intl.formatMessage({
              id: "insights.insightsModel.quietHours",
              defaultMessage: "They mostly sleep when you do.",
            }),
          },
    );
  }
  if (messages > 0 && tokens > 0) {
    highlights.push({
      lead: intl.formatMessage(
        {
          id: "insights.insightsModel.tokensPerMessage",
          defaultMessage: "Every message you send sets off {tokens} tokens.",
        },
        { tokens: compactNumber(tokens / messages, intl) },
      ),
      detail: intl.formatMessage(
        {
          id: "insights.insightsModel.cacheReads",
          defaultMessage: "{share} of them are cache reads.",
        },
        { share: intl.formatNumber(cachedShare, { style: "percent" }) },
      ),
    });
  }
  return highlights;
}

/** One period's numbers. Everything on the page and on a card reads from this. */
export function projectInsights(
  input: {
    readonly data: InsightsData;
    readonly period: InsightsPeriod;
    readonly today: Day;
    /** Overrides the period with a fixed span. */
    readonly span?: InsightsSpan | null;
  },
  intl = getIntl(),
): InsightsView {
  const { data, today } = input;
  const span = input.span ?? null;
  const lastDay = span?.lastDay ?? today;
  const firstDay = span?.firstDay ?? firstDayOf(input.period, today, earliestDay(data));
  const inPeriod = (day: string) => day >= firstDay && day <= lastDay;

  const blank = (day: string): Mutable<InsightsDay> => ({
    day,
    tokens: 0,
    messages: 0,
    tasks: 0,
    pages: 0,
    claude: 0,
    gpt: 0,
    other: 0,
  });
  const byDay = new Map<string, Mutable<InsightsDay>>();
  for (let day = firstDay; day <= lastDay; day = addDays(day, 1)) byDay.set(day, blank(day));

  const speeds = modelSpeeds((data.speeds ?? []).filter((row) => inPeriod(row.day)));
  const models = new Map<string, Mutable<InsightsModelRow>>();
  let tokens = 0;
  let cachedTokens = 0;
  let costUsd = 0;
  let cacheSavingsUsd: number | null = null;
  let requests: number | null = null;
  for (const row of data.models) {
    if (!inPeriod(row.day)) continue;
    const rowTokens =
      row.uncachedInputTokens + row.cachedInputTokens + row.cacheCreationTokens + row.outputTokens;
    tokens += rowTokens;
    cachedTokens += row.cachedInputTokens;
    costUsd += row.costUsd;
    if (row.cacheSavingsUsd !== null)
      cacheSavingsUsd = (cacheSavingsUsd ?? 0) + row.cacheSavingsUsd;
    if (row.requests !== null) requests = (requests ?? 0) + row.requests;
    const family = modelFamily(row.model);
    const entry = byDay.get(row.day);
    if (entry) {
      entry.tokens += rowTokens;
      entry[family] += rowTokens;
    }
    let model = models.get(row.model);
    if (model === undefined) {
      model = {
        model: row.model,
        label: identifyModel(row.model).name,
        family,
        tokens: 0,
        share: 0,
        costUsd: 0,
        priced: row.priced,
        speeds: speeds.get(row.model) ?? [],
      };
      models.set(row.model, model);
    }
    model.tokens += rowTokens;
    model.costUsd += row.costUsd;
    model.priced = model.priced && row.priced;
  }
  const modelRows = [...models.values()]
    .filter((model) => model.tokens > 0)
    .map((model) => ({ ...model, share: model.tokens / tokens }))
    .sort((a, b) => b.tokens - a.tokens);

  const sourceTokens = new Map<string, number>();
  for (const row of data.sources) {
    if (inPeriod(row.day))
      sourceTokens.set(row.source, (sourceTokens.get(row.source) ?? 0) + row.tokens);
  }

  let messages = 0;
  for (const [day, count] of data.messages ?? []) {
    if (!inPeriod(day)) continue;
    messages += count;
    const entry = byDay.get(day);
    if (entry) entry.messages += count;
  }
  let conversations = 0;
  for (const [day, count] of data.conversations ?? []) if (inPeriod(day)) conversations += count;

  let pagesCreated = 0;
  let tasksDone = 0;
  for (const [day, count] of data.library?.pagesCreated ?? []) {
    if (!inPeriod(day)) continue;
    pagesCreated += count;
    const entry = byDay.get(day);
    if (entry) entry.pages += count;
  }
  for (const [day, count] of data.library?.tasksDone ?? []) {
    if (!inPeriod(day)) continue;
    tasksDone += count;
    const entry = byDay.get(day);
    if (entry) entry.tasks += count;
  }

  let peakAgents = 0;
  let peakAgentsDay: string | null = null;
  let agentTurns = 0;
  let agentSeconds = 0;
  for (const agentDay of data.agents ?? []) {
    if (!inPeriod(agentDay.day)) continue;
    agentTurns += agentDay.turns;
    agentSeconds += agentDay.activeSeconds;
    if (agentDay.peakAgents > peakAgents) {
      peakAgents = agentDay.peakAgents;
      peakAgentsDay = agentDay.day;
    }
  }

  const hours = Array.from({ length: 24 }, () => 0);
  const hourRows = new Map<string, number[]>();
  const recentFrom = addDays(lastDay, -6);
  for (const [day, hour, count] of data.hours ?? []) {
    if (inPeriod(day)) hours[hour] = (hours[hour] ?? 0) + count;
    if (day >= recentFrom && day <= lastDay) {
      let row = hourRows.get(day);
      if (row === undefined) {
        row = Array.from({ length: 24 }, () => 0);
        hourRows.set(day, row);
      }
      row[hour] = (row[hour] ?? 0) + count;
    }
  }
  const recentHours = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(recentFrom, index);
    return { day, hours: hourRows.get(day) ?? Array.from({ length: 24 }, () => 0) };
  });

  const days = [...byDay.values()];
  let longestStreak = 0;
  let streak = 0;
  let activeDays = 0;
  let biggestDay: InsightsDay | null = null;
  for (const entry of days) {
    const active = entry.tokens > 0 || entry.messages > 0;
    if (active) activeDays += 1;
    streak = active ? streak + 1 : 0;
    longestStreak = Math.max(longestStreak, streak);
    if (entry.tokens > 0 && (biggestDay === null || entry.tokens > biggestDay.tokens)) {
      biggestDay = entry;
    }
  }

  const cachedShare = tokens > 0 ? cachedTokens / tokens : 0;
  const library = data.library;
  return {
    period: span?.period ?? input.period,
    firstDay,
    lastDay,
    days,
    calendar: shareCardCalendar(days),
    known: {
      messages: data.messages !== null,
      conversations: data.conversations !== null,
      requests: requests !== null,
      hours: data.hours !== null,
      agents: data.agents !== null,
      cacheSavings: cacheSavingsUsd !== null,
      library: library !== null,
    },
    tokens,
    cachedTokens,
    cachedShare,
    costUsd,
    cacheSavingsUsd,
    unpricedModels: modelRows.filter((model) => !model.priced).length,
    requests: requests ?? 0,
    messages,
    conversations,
    activeDays,
    longestStreak,
    biggestDay,
    models: modelRows,
    sources: [...sourceTokens]
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([source]) => source),
    peakAgents,
    peakAgentsDay,
    agentTurns,
    agentHours: agentSeconds / 3600,
    hours,
    recentHours,
    pagesCreated,
    tasksDone,
    pageTotal: library?.pageTotal ?? null,
    blockTotal: library?.blockTotal ?? null,
    taskTotal: library?.taskTotal ?? null,
    tasksDoneTotal: library?.tasksDoneTotal ?? null,
    highlights: buildHighlights(
      {
        biggestDay,
        activeDays,
        tokens,
        hours,
        messages,
        cachedShare,
        peakAgents,
        peakAgentsDay,
      },
      intl,
    ),
  };
}

type Mutable<Value> = { -readonly [Key in keyof Value]: Value[Key] };

const MAX_DAILY_BARS = 92;

/** Daily bars while they stay thin enough to read; a longer period groups them by week. */
export function tokenSeries(view: InsightsView, intl = getIntl()): readonly InsightsSeriesPoint[] {
  if (view.days.length <= MAX_DAILY_BARS) {
    return view.days.map(({ day, tokens, claude, gpt, other }) => ({
      day,
      label: shortDay(day, intl),
      tokens,
      claude,
      gpt,
      other,
    }));
  }
  const weeks: Mutable<InsightsSeriesPoint>[] = [];
  view.days.forEach((entry, index) => {
    if (index % 7 === 0) {
      weeks.push({
        day: entry.day,
        label: intl.formatMessage(
          { id: "insights.insightsModel.weekOf", defaultMessage: "Week of {day}" },
          { day: shortDay(entry.day, intl) },
        ),
        tokens: 0,
        claude: 0,
        gpt: 0,
        other: 0,
      });
    }
    const week = weeks.at(-1)!;
    week.tokens += entry.tokens;
    week.claude += entry.claude;
    week.gpt += entry.gpt;
    week.other += entry.other;
  });
  return weeks;
}
