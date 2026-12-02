import { defineMessage, useIntl, type MessageDescriptor } from "../i18n";
import { useState, type ReactNode } from "react";

import { compactNumber, shortDay, wholeNumber } from "@nodex/insights-cards";
import { axisMaximum, heatStep, insightHour, monthName } from "../format";
import type { InsightsCalendar, InsightsDay, InsightsMetric, InsightsSeriesPoint } from "../model";

/** Validated as one set on both light and dark surfaces. */
export const FAMILY_COLORS = {
  claude: "#d95926",
  gpt: "#199e70",
  other: "#3987e5",
} as const;

const HEAT_ACCENT = "#5b78ea";
const HEAT_STEPS = [28, 46, 64, 82, 100];
const QUIET_FILL = "color-mix(in srgb, var(--text) 6%, transparent)";
const GRID_STROKE = "color-mix(in srgb, var(--text) 9%, transparent)";
const AXIS_FILL = "color-mix(in srgb, var(--text) 45%, transparent)";

const METRIC_UNITS: Readonly<Record<InsightsMetric, MessageDescriptor>> = {
  tokens: defineMessage({ id: "insights.insightsCharts.tokensUnit", defaultMessage: "tokens" }),
  messages: defineMessage({
    id: "insights.insightsCharts.messagesUnit",
    defaultMessage: "messages",
  }),
  tasks: defineMessage({ id: "insights.insightsCharts.taskUnit", defaultMessage: "tasks done" }),
  pages: defineMessage({ id: "insights.insightsCharts.pagesUnit", defaultMessage: "pages" }),
};

const metricValue = (day: InsightsDay, metric: InsightsMetric) => day[metric];

const LABEL_ROOM = 26;

/** Month names that would touch the next one give way, so a sliver of a month goes unlabelled. */
function spacedLabels<Label>(labels: readonly Label[], x: (label: Label) => number): Label[] {
  return labels.filter((label, index) => {
    const next = labels[index + 1];
    return next === undefined || x(next) - x(label) >= LABEL_ROOM;
  });
}

interface Hover {
  readonly xPercent: number;
  readonly yPercent: number;
  readonly content: ReactNode;
}

function ChartTooltip({ hover }: { readonly hover: Hover | null }) {
  if (hover === null) return null;
  return (
    <div
      role="status"
      className="chart-tooltip"
      style={{ left: `${hover.xPercent}%`, top: `calc(${hover.yPercent}% - 6px)` }}
    >
      {hover.content}
    </div>
  );
}

export function ActivityHeatmap({
  calendar,
  metric,
}: {
  readonly calendar: InsightsCalendar;
  readonly metric: InsightsMetric;
}) {
  const intl = useIntl();
  const [hover, setHover] = useState<Hover | null>(null);
  const pitch = 16;
  const size = 13.5;
  const top = 18;
  const width = Math.max(calendar.weeks.length, 1) * pitch;
  const height = top + 7 * pitch;
  let max = 0;
  for (const week of calendar.weeks) {
    for (const cell of week) if (cell) max = Math.max(max, metricValue(cell, metric));
  }
  const starts: { readonly at: number; readonly month: string }[] = [];
  let lastMonth = "";
  calendar.weeks.forEach((week, column) => {
    const first = week.find((cell) => cell !== null);
    if (!first) return;
    const month = monthName(first.day, intl);
    // The last weeks have no room for a label inside the chart.
    if (month !== lastMonth && column * pitch + 24 <= width) starts.push({ at: column, month });
    lastMonth = month;
  });
  const monthLabels = new Map(
    spacedLabels(starts, (start) => start.at * pitch).map((start) => [start.at, start.month]),
  );
  return (
    <div className="chart" onPointerLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="chart-svg heatmap"
        role="img"
        aria-label={intl.formatMessage(
          {
            id: "insights.insightsCharts.dailyMetric",
            defaultMessage:
              "Daily {metric, select, tokens {tokens} messages {messages} tasks {tasks done} other {pages}}",
          },
          { metric },
        )}
      >
        {calendar.weeks.map((week, column) => (
          <g key={week.find((cell) => cell !== null)?.day ?? column}>
            {monthLabels.has(column) ? (
              <text x={column * pitch} y={10} fontSize={10} fill={AXIS_FILL}>
                {monthLabels.get(column)}
              </text>
            ) : null}
            {week.map((cell, row) => {
              if (cell === null) return null;
              const value = metricValue(cell, metric);
              const step = heatStep(value, max, HEAT_STEPS.length);
              return (
                <rect
                  key={cell.day}
                  data-day={cell.day}
                  x={column * pitch}
                  y={top + row * pitch}
                  width={size}
                  height={size}
                  rx={3}
                  fill={
                    step < 0
                      ? QUIET_FILL
                      : `color-mix(in srgb, ${HEAT_ACCENT} ${HEAT_STEPS[step]}%, transparent)`
                  }
                  onPointerEnter={() =>
                    setHover({
                      xPercent: ((column * pitch + size / 2) / width) * 100,
                      yPercent: ((top + row * pitch) / height) * 100,
                      content: intl.formatMessage(
                        {
                          id: "insights.insightsCharts.activityAmount",
                          defaultMessage: "{day} · {value} {unit}",
                        },
                        {
                          day: shortDay(cell.day, intl),
                          value:
                            metric === "tokens"
                              ? compactNumber(value, intl)
                              : wholeNumber(value, intl),
                          unit: intl.formatMessage(METRIC_UNITS[metric]),
                        },
                      ),
                    })
                  }
                />
              );
            })}
          </g>
        ))}
      </svg>
      <ChartTooltip hover={hover} />
    </div>
  );
}

export function TokenTimeline({ series }: { readonly series: readonly InsightsSeriesPoint[] }) {
  const intl = useIntl();
  const [hover, setHover] = useState<Hover | null>(null);
  const width = 440;
  const height = 176;
  const left = 30;
  const top = 8;
  const bottom = 18;
  const plotHeight = height - top - bottom;
  const axisTop = axisMaximum(
    series.reduce((largest, point) => Math.max(largest, point.tokens), 0),
  );
  const pitch = (width - left) / Math.max(series.length, 1);
  const barWidth = Math.max(Math.min(pitch - 1.5, 24), 1);
  const starts: { readonly at: number; readonly day: string }[] = [];
  let lastMonth = "";
  series.forEach((point, index) => {
    const month = monthName(point.day, intl);
    const fits = left + index * pitch + 24 <= width;
    // A long period labels every other month so the names never touch.
    const room = series.length <= 60 || new Date(`${point.day}T00:00:00Z`).getUTCMonth() % 2 === 0;
    if (month !== lastMonth && fits && room) starts.push({ at: index, day: point.day });
    lastMonth = month;
  });
  const monthLabels = new Set(
    spacedLabels(starts, (start) => left + start.at * pitch).map((start) => start.day),
  );
  return (
    <div className="chart" onPointerLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="chart-svg"
        role="img"
        aria-label={intl.formatMessage({
          id: "insights.insightsCharts.timelineLabel",
          defaultMessage: "Tokens over time by model family",
        })}
      >
        {[0, axisTop / 2, axisTop].map((tick) => {
          const y = top + plotHeight - (tick / axisTop) * plotHeight;
          return (
            <g key={tick}>
              <line x1={left} x2={width} y1={y} y2={y} stroke={GRID_STROKE} />
              <text x={0} y={y + 3.5} fontSize={10} fill={AXIS_FILL}>
                {tick === 0 ? "0" : compactNumber(tick, intl)}
              </text>
            </g>
          );
        })}
        {series.map((point, index) => {
          const x = left + index * pitch;
          let y = top + plotHeight;
          return (
            <g
              key={point.day}
              onPointerEnter={() =>
                setHover({
                  xPercent: ((x + barWidth / 2) / width) * 100,
                  yPercent:
                    ((top + plotHeight - (point.tokens / axisTop) * plotHeight) / height) * 100,
                  content: intl.formatMessage(
                    {
                      id: "insights.insightsCharts.timelinePoint",
                      defaultMessage: "{label} · {tokens} tokens",
                    },
                    { label: point.label, tokens: compactNumber(point.tokens, intl) },
                  ),
                })
              }
            >
              <rect x={x} y={top} width={pitch} height={plotHeight} fill="transparent" />
              {(["claude", "gpt", "other"] as const).map((family) => {
                const value = point[family];
                if (value <= 0) return null;
                const segment = (value / axisTop) * plotHeight;
                y -= segment;
                return (
                  <rect
                    key={family}
                    x={x}
                    y={y}
                    width={barWidth}
                    height={Math.max(segment - 0.75, 0.5)}
                    rx={1}
                    fill={FAMILY_COLORS[family]}
                  />
                );
              })}
              {monthLabels.has(point.day) ? (
                <text x={x} y={height - 4} fontSize={10} fill={AXIS_FILL}>
                  {monthName(point.day, intl)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <ChartTooltip hover={hover} />
    </div>
  );
}

export function HourRhythm({ hours }: { readonly hours: readonly number[] }) {
  const intl = useIntl();
  const [hover, setHover] = useState<Hover | null>(null);
  const width = 360;
  const height = 104;
  const bottom = 16;
  const plotHeight = height - bottom;
  const max = Math.max(...hours, 1);
  const pitch = width / 24;
  return (
    <div className="chart" onPointerLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="chart-svg"
        role="img"
        aria-label={intl.formatMessage({
          id: "insights.insightsCharts.hourlyLabel",
          defaultMessage: "Tokens by hour of day",
        })}
      >
        {hours.map((value, hour) => {
          const barHeight = (value / max) * plotHeight;
          return (
            <g
              key={intl.formatNumber(hour)}
              onPointerEnter={() =>
                setHover({
                  xPercent: ((hour + 0.5) / 24) * 100,
                  yPercent: ((plotHeight - barHeight) / height) * 100,
                  content: intl.formatMessage(
                    {
                      id: "insights.insightsCharts.hourlyPoint",
                      defaultMessage: "{time} · {tokens} tokens",
                    },
                    { time: insightHour(hour, intl), tokens: compactNumber(value, intl) },
                  ),
                })
              }
            >
              <rect x={hour * pitch} y={0} width={pitch} height={plotHeight} fill="transparent" />
              <rect
                x={hour * pitch + 1}
                y={plotHeight - barHeight}
                width={pitch - 2}
                height={Math.max(barHeight, value > 0 ? 1.5 : 0)}
                rx={2}
                fill={HEAT_ACCENT}
              />
              {hour % 6 === 0 ? (
                <text x={hour * pitch + 1} y={height - 3} fontSize={10} fill={AXIS_FILL}>
                  {hour}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <ChartTooltip hover={hover} />
    </div>
  );
}
