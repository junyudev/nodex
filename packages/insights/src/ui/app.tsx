import {
  compactNumber,
  nodexMark,
  sharePeriodLabel,
  shortDay,
  wholeDollars,
  wholeNumber,
} from "@nodex/insights-cards";
import { useEffect, useState, type ReactNode } from "react";

import type { ModelSpeed } from "../../../../src/shared/usage-history";
import { shareLabel } from "../format";
import type { InsightsHost, InsightsOrigin, InsightsSnapshot } from "../host";
import { defineMessage, setLocale, useIntl, type IntlShape, type MessageDescriptor } from "../i18n";
import {
  INSIGHTS_PERIODS,
  localToday,
  projectInsights,
  tokenSeries,
  type InsightsMetric,
  type InsightsPeriod,
  type InsightsView,
} from "../model";
import { ActivityHeatmap, FAMILY_COLORS, HourRhythm, TokenTimeline } from "./charts";
import { Button, Segmented, Tabs, ToastViewport } from "./controls";
import { ShareCards } from "./share-cards";

const SCANNING_REFRESH_MS = 1_500;
const SETTLED_REFRESH_MS = 60_000;

const METRICS: readonly { readonly key: InsightsMetric; readonly name: MessageDescriptor }[] = [
  {
    key: "tokens",
    name: defineMessage({ id: "insights.insightsRoute.tokens", defaultMessage: "Tokens" }),
  },
  {
    key: "messages",
    name: defineMessage({ id: "insights.insightsRoute.messages", defaultMessage: "Messages" }),
  },
  {
    key: "tasks",
    name: defineMessage({ id: "insights.insightsRoute.tasks", defaultMessage: "Tasks" }),
  },
  {
    key: "pages",
    name: defineMessage({ id: "insights.insightsRoute.pagesMetric", defaultMessage: "Pages" }),
  },
];

const ORIGINS: readonly { readonly key: InsightsOrigin; readonly name: MessageDescriptor }[] = [
  {
    key: "all",
    name: defineMessage({ id: "insights.insightsRoute.allAgents", defaultMessage: "All agents" }),
  },
  {
    key: "nodex",
    name: defineMessage({ id: "insights.insightsRoute.nodexOnly", defaultMessage: "Nodex only" }),
  },
];

const FAMILY_LEGEND = [
  ["claude", "Claude"],
  ["gpt", "GPT"],
  ["other", defineMessage({ id: "insights.insightsRoute.otherModels", defaultMessage: "Other" })],
] as const;

const SPAN_TAB = "span";
type PeriodTab = InsightsPeriod | typeof SPAN_TAB;

function Stat({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: string;
  readonly note?: string | null;
}) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {/* The line stays when empty, so every figure in a row keeps one baseline. */}
      <div className="stat-note">{note}</div>
    </div>
  );
}

function Section({
  title,
  aside,
  children,
}: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Rows({ rows }: { readonly rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="rows">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const TIER_NAMES: Readonly<Record<ModelSpeed["tier"], MessageDescriptor>> = {
  standard: defineMessage({
    id: "insights.insightsRoute.standardTier",
    defaultMessage: "Standard",
  }),
  fast: defineMessage({ id: "insights.insightsRoute.fastTier", defaultMessage: "Fast" }),
  ultrafast: defineMessage({
    id: "insights.insightsRoute.ultrafastTier",
    defaultMessage: "Ultrafast",
  }),
};

/** The tier used most. Hovering says what the number rests on and how the other tiers ran. */
function SpeedCell({ speeds }: { readonly speeds: readonly ModelSpeed[] }) {
  const intl = useIntl();
  const usual = speeds[0];
  if (usual === undefined) return "—";
  const rate = ({ tokensPerSecond }: ModelSpeed) =>
    intl.formatMessage(
      { id: "insights.insightsRoute.tokensPerSecond", defaultMessage: "{count} tok/s" },
      { count: wholeNumber(tokensPerSecond, intl) },
    );
  return (
    <>
      {rate(usual)}
      <div className="chart-tooltip">
        {speeds.map((speed) => (
          <div key={speed.tier}>
            {speeds.length > 1 || speed.tier !== "standard" ? (
              <>
                <strong>
                  {intl.formatMessage(TIER_NAMES[speed.tier])} {rate(speed)}
                </strong>
                {" · "}
              </>
            ) : null}
            {intl.formatMessage(
              {
                id: "insights.insightsRoute.speedBasis",
                defaultMessage:
                  "starts after {wait} s on average, {count, plural, one {# request} other {# requests}} in Nodex",
              },
              {
                wait: intl.formatNumber(speed.firstOutputMs / 1000, {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                }),
                count: speed.requests,
              },
            )}
          </div>
        ))}
      </div>
    </>
  );
}

const countOrDash = (value: number | null, intl: IntlShape) =>
  value === null ? "—" : wholeNumber(value, intl);

function Overview({
  host,
  view,
  initialName,
}: {
  readonly host: InsightsHost;
  readonly view: InsightsView;
  readonly initialName: string | null;
}) {
  const intl = useIntl();
  const [metric, setMetric] = useState<InsightsMetric>("tokens");
  const { known } = view;
  const topModels = view.models.slice(0, 6);
  const speedsKnown = topModels.some((model) => model.speeds.length > 0);
  const cachePart = intl.formatMessage(
    { id: "insights.insightsRoute.cacheReads", defaultMessage: "{share} cache reads" },
    { share: intl.formatNumber(view.cachedShare, { style: "percent" }) },
  );
  const costNote =
    view.costUsd > 0
      ? intl.formatMessage(
          {
            id: "insights.insightsRoute.apiCost",
            defaultMessage: "≈ {cost} at API list price · {cache}",
          },
          { cost: wholeDollars(view.costUsd, intl), cache: cachePart },
        )
      : view.tokens > 0
        ? cachePart
        : null;

  const stats: ReactNode[] = [
    <Stat
      key="tokens"
      label={intl.formatMessage({
        id: "insights.insightsRoute.tokensProcessed",
        defaultMessage: "Tokens processed",
      })}
      value={compactNumber(view.tokens, intl)}
      note={costNote}
    />,
  ];
  if (known.agents)
    stats.push(
      <Stat
        key="agents"
        label={intl.formatMessage({
          id: "insights.insightsRoute.concurrentAgents",
          defaultMessage: "Agents at once",
        })}
        value={wholeNumber(view.peakAgents, intl)}
        note={view.peakAgentsDay ? shortDay(view.peakAgentsDay, intl) : null}
      />,
    );
  if (known.library)
    stats.push(
      <Stat
        key="tasks"
        label={intl.formatMessage({
          id: "insights.insightsRoute.tasksDone",
          defaultMessage: "Tasks done",
        })}
        value={wholeNumber(view.tasksDone, intl)}
        note={
          view.pagesCreated > 0
            ? intl.formatMessage(
                {
                  id: "insights.insightsRoute.pagesWritten",
                  defaultMessage: "{count, plural, one {# page written} other {# pages written}}",
                },
                { count: view.pagesCreated },
              )
            : null
        }
      />,
    );
  if (known.messages)
    stats.push(
      <Stat
        key="messages"
        label={intl.formatMessage({
          id: "insights.insightsRoute.messagesSent",
          defaultMessage: "Messages sent",
        })}
        value={wholeNumber(view.messages, intl)}
        note={
          view.requests > 0
            ? intl.formatMessage(
                {
                  id: "insights.insightsRoute.modelRequests",
                  defaultMessage: "{count} model requests",
                },
                { count: compactNumber(view.requests, intl) },
              )
            : null
        }
      />,
    );
  stats.push(
    <Stat
      key="streak"
      label={intl.formatMessage({
        id: "insights.insightsRoute.longestStreak",
        defaultMessage: "Longest streak",
      })}
      value={intl.formatMessage(
        { id: "insights.insightsRoute.days", defaultMessage: "{days} days" },
        { days: wholeNumber(view.longestStreak, intl) },
      )}
      note={intl.formatMessage(
        { id: "insights.insightsRoute.activeDays", defaultMessage: "{days} active days" },
        { days: wholeNumber(view.activeDays, intl) },
      )}
    />,
  );

  const metrics = METRICS.filter(
    ({ key }) => key === "tokens" || (key === "messages" ? known.messages : known.library),
  );
  const agentRows: (readonly [string, string])[] = [];
  if (known.conversations)
    agentRows.push([
      intl.formatMessage({
        id: "insights.insightsRoute.conversations",
        defaultMessage: "Conversations",
      }),
      wholeNumber(view.conversations, intl),
    ]);
  if (known.agents)
    agentRows.push(
      [
        intl.formatMessage({
          id: "insights.insightsRoute.agentTurns",
          defaultMessage: "Agent turns",
        }),
        wholeNumber(view.agentTurns, intl),
      ],
      [
        intl.formatMessage({
          id: "insights.insightsRoute.agentHours",
          defaultMessage: "Agent hours",
        }),
        wholeNumber(view.agentHours, intl),
      ],
    );
  if (known.cacheSavings && view.cacheSavingsUsd !== null)
    agentRows.push([
      intl.formatMessage({
        id: "insights.insightsRoute.cacheSavings",
        defaultMessage: "Saved by cache",
      }),
      wholeDollars(view.cacheSavingsUsd, intl),
    ]);
  const closing: ReactNode[] = [];
  if (known.hours)
    closing.push(
      <Section
        key="rhythm"
        title={intl.formatMessage({
          id: "insights.insightsRoute.rhythm",
          defaultMessage: "Rhythm",
        })}
      >
        <HourRhythm hours={view.hours} />
      </Section>,
    );
  if (agentRows.length > 0)
    closing.push(
      <Section
        key="agents"
        title={intl.formatMessage({
          id: "insights.insightsRoute.agents",
          defaultMessage: "Agents",
        })}
      >
        <Rows rows={agentRows} />
      </Section>,
    );
  if (known.library)
    closing.push(
      <Section
        key="library"
        title={intl.formatMessage({
          id: "insights.insightsRoute.library",
          defaultMessage: "Library",
        })}
      >
        <Rows
          rows={[
            [
              intl.formatMessage({
                id: "insights.insightsRoute.tasksFinished",
                defaultMessage: "Tasks finished",
              }),
              countOrDash(view.tasksDoneTotal, intl),
            ],
            [
              intl.formatMessage({
                id: "insights.insightsRoute.totalTasks",
                defaultMessage: "Tasks in all",
              }),
              countOrDash(view.taskTotal, intl),
            ],
            [
              intl.formatMessage({ id: "insights.insightsRoute.pages", defaultMessage: "Pages" }),
              countOrDash(view.pageTotal, intl),
            ],
            [
              intl.formatMessage({ id: "insights.insightsRoute.blocks", defaultMessage: "Blocks" }),
              countOrDash(view.blockTotal, intl),
            ],
          ]}
        />
      </Section>,
    );

  return (
    <div className="overview">
      <ShareCards host={host} view={view} initialName={initialName} />

      <div className="stats">{stats}</div>

      {view.highlights.length > 0 ? (
        <div className="highlights">
          {view.highlights.map((highlight) => (
            <p key={highlight.lead}>
              <strong>{highlight.lead}</strong> {highlight.detail}
            </p>
          ))}
        </div>
      ) : null}

      <Section
        title={intl.formatMessage({
          id: "insights.insightsRoute.activity",
          defaultMessage: "Activity",
        })}
        aside={
          metrics.length > 1 ? (
            <Tabs
              label={intl.formatMessage({
                id: "insights.insightsRoute.activityMetric",
                defaultMessage: "Activity metric",
              })}
              tabs={metrics.map(({ key, name }) => ({ key, name: intl.formatMessage(name) }))}
              selected={metric}
              onSelect={setMetric}
            />
          ) : null
        }
      >
        <ActivityHeatmap calendar={view.calendar} metric={metric} />
      </Section>

      <div className="pair">
        <Section
          title={intl.formatMessage({
            id: "insights.insightsRoute.tokensOverTime",
            defaultMessage: "Tokens over time",
          })}
          aside={
            <div className="legend">
              {FAMILY_LEGEND.map(([family, label]) => (
                <span key={family}>
                  <i aria-hidden="true" style={{ backgroundColor: FAMILY_COLORS[family] }} />
                  {typeof label === "string" ? label : intl.formatMessage(label)}
                </span>
              ))}
            </div>
          }
        >
          <TokenTimeline series={tokenSeries(view, intl)} />
        </Section>
        <Section
          title={intl.formatMessage({
            id: "insights.insightsRoute.models",
            defaultMessage: "Models",
          })}
        >
          <table className="models">
            <tbody>
              {topModels.map((model) => (
                <tr key={model.model}>
                  <td>
                    <span className="model-name">
                      <i
                        aria-hidden="true"
                        style={{ backgroundColor: FAMILY_COLORS[model.family] }}
                      />
                      <span>{model.label}</span>
                    </span>
                  </td>
                  <td>{compactNumber(model.tokens, intl)}</td>
                  <td>{shareLabel(model.share, intl)}</td>
                  <td>{model.priced ? wholeDollars(model.costUsd, intl) : "—"}</td>
                  {speedsKnown ? (
                    <td className="model-speed">
                      <SpeedCell speeds={model.speeds} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {view.unpricedModels > 0 ? (
            <p className="footnote">
              {intl.formatMessage(
                {
                  id: "insights.insightsRoute.unpricedModels",
                  defaultMessage:
                    "{count, plural, one {# model has} other {# models have}} no known price and add nothing to the cost.",
                },
                { count: view.unpricedModels },
              )}
            </p>
          ) : null}
        </Section>
      </div>

      {closing.length > 0 ? <div className="closing">{closing}</div> : null}
    </div>
  );
}

function Empty({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="empty">
      <svg viewBox="0 0 20 20" width="28" height="28" aria-hidden="true" className="empty-icon">
        <rect x="2.75" y="2.75" width="14.5" height="14.5" rx="3.4" />
        <path d="M5.4 12.6L8.35 9.65L10.75 11.45L14.6 7.1" />
      </svg>
      <h2>{title}</h2>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}

/** What to read: a scope, and how many times the person has asked to read it again. */
interface SnapshotRequest {
  readonly origin: InsightsOrigin;
  readonly attempt: number;
}

/** Reads, then keeps reading: quickly while history is still coming in, slowly after. */
function useSnapshot(host: InsightsHost, request: SnapshotRequest) {
  const [state, setState] = useState<{
    readonly snapshot: InsightsSnapshot | null;
    readonly failed: boolean;
  }>({ snapshot: null, failed: false });
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const read = () => {
      host
        .load(request.origin)
        .then((snapshot) => {
          if (!current) return;
          setState({ snapshot, failed: false });
          if (host.kind === "page") return;
          timer = window.setTimeout(
            read,
            snapshot.scan?.state === "scanning" ? SCANNING_REFRESH_MS : SETTLED_REFRESH_MS,
          );
        })
        .catch(() => {
          if (!current) return;
          setState((previous) => ({ ...previous, failed: true }));
        });
    };
    read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [host, request]);
  // The last numbers stay while another scope loads, so the page does not flash empty.
  return state;
}

function PageBar({ host }: { readonly host: InsightsHost }) {
  const intl = useIntl();
  if (host.kind !== "page") return null;
  return (
    <header className="page-bar">
      <a className="brand" href="https://nodex.jyu.app" target="_blank" rel="noopener noreferrer">
        <svg
          viewBox="0 0 800 800"
          aria-hidden="true"
          // The mark's geometry comes from the cards, so it matches the one they carry.
          dangerouslySetInnerHTML={{ __html: nodexMark(0, 0, 800, "currentColor", "var(--bg)") }}
        />
        Nodex
      </a>
      <Segmented
        label={intl.formatMessage({ id: "insights.page.language", defaultMessage: "Language" })}
        value={intl.locale === "zh-CN" ? "zh-CN" : "en-US"}
        onChange={(locale) => {
          setLocale(locale);
          host.preferences.set("insights.locale", locale);
        }}
        options={[
          { value: "en-US", label: "English", lang: "en" },
          { value: "zh-CN", label: "中文", lang: "zh-CN" },
        ]}
      />
    </header>
  );
}

/** What your agents did, and what came of it. */
export function InsightsApp({
  host,
  initialName,
}: {
  readonly host: InsightsHost;
  readonly initialName: string | null;
}) {
  const intl = useIntl();
  const [tab, setTab] = useState<PeriodTab>(host.span ? SPAN_TAB : "12m");
  const [request, setRequest] = useState<SnapshotRequest>({ origin: "all", attempt: 0 });
  const { origin } = request;
  const setOrigin = (next: InsightsOrigin) =>
    setRequest((current) => ({ ...current, origin: next }));
  const readAgain = () => setRequest((current) => ({ ...current, attempt: current.attempt + 1 }));
  const [pending, setPending] = useState(false);
  const { snapshot, failed } = useSnapshot(host, request);

  const changeAccess = (granted: boolean) => {
    setPending(true);
    void host
      .setAccess(granted)
      .then(readAgain)
      .catch(() => undefined)
      .finally(() => setPending(false));
  };

  const today = snapshot ? localToday(host.timeZone, snapshot.readMs) : null;
  const span = tab === SPAN_TAB ? host.span : null;
  const period = tab === SPAN_TAB ? "all" : tab;
  const view =
    snapshot && today ? projectInsights({ data: snapshot.data, period, today, span }, intl) : null;
  const granted = snapshot !== null && snapshot.access !== "unset";
  const scan = snapshot?.scan ?? null;
  const scanning = scan?.state === "scanning";

  const periodTabs: { key: PeriodTab; name: string }[] = INSIGHTS_PERIODS.map(({ id, label }) => ({
    key: id,
    name: intl.formatMessage(label),
  }));
  if (host.span && view) {
    const spanView = tab === SPAN_TAB ? view : { ...view, ...host.span };
    periodTabs.unshift({ key: SPAN_TAB, name: sharePeriodLabel(spanView, intl) });
  }

  const subtitle =
    granted && scanning && scan
      ? intl.formatMessage(
          {
            id: "insights.insightsRoute.scanProgress",
            defaultMessage: "Reading history, newest first · {done} of {total} files",
          },
          { done: wholeNumber(scan.filesDone, intl), total: wholeNumber(scan.filesTotal, intl) },
        )
      : granted && scan && scan.failedFiles > 0
        ? intl.formatMessage(
            {
              id: "insights.insightsRoute.scanFailures",
              defaultMessage: "{count} files could not be read and will be tried again",
            },
            { count: wholeNumber(scan.failedFiles, intl) },
          )
        : intl.formatMessage({
            id: "insights.insightsRoute.subtitle",
            defaultMessage: "What your agents did, and what came of it",
          });

  let body: ReactNode;
  if (snapshot === null) {
    body = failed ? (
      <Empty
        title={intl.formatMessage({
          id: "insights.insightsRoute.unavailable",
          defaultMessage: "Insights is unavailable right now",
        })}
        description={intl.formatMessage({
          id: "insights.insightsRoute.unavailableDescription",
          defaultMessage: "The agent runtime could not answer. Your history is untouched.",
        })}
        action={
          <Button tone="outline" onClick={readAgain}>
            {intl.formatMessage({
              id: "insights.insightsRoute.retry",
              defaultMessage: "Try again",
            })}
          </Button>
        }
      />
    ) : (
      <div className="starting">
        {intl.formatMessage({
          id: "insights.insightsRoute.starting",
          defaultMessage: "Starting up…",
        })}
      </div>
    );
  } else if (!granted) {
    body = (
      <Empty
        title={intl.formatMessage({
          id: "insights.insightsRoute.onboardingTitle",
          defaultMessage: "See everything your agents have done",
        })}
        description={intl.formatMessage({
          id: "insights.insightsRoute.onboardingDescription",
          defaultMessage:
            "Nodex can read your Claude Code and Codex history on this device to count tokens, models and messages. It keeps only those counts, and nothing leaves this device.",
        })}
        action={
          <Button tone="primary" disabled={pending} onClick={() => changeAccess(true)}>
            {intl.formatMessage({
              id: "insights.insightsRoute.readHistory",
              defaultMessage: "Read my agent history",
            })}
          </Button>
        }
      />
    );
  } else if (view === null) {
    body = null;
  } else if (view.tokens === 0 && !scanning) {
    body = (
      <Empty
        title={intl.formatMessage({
          id: "insights.insightsRoute.empty",
          defaultMessage: "No agent activity in this period",
        })}
        description={intl.formatMessage({
          id: "insights.insightsRoute.emptyDescription",
          defaultMessage:
            "Choose a longer period, or come back after your agents have done some work.",
        })}
      />
    );
  } else {
    body = <Overview host={host} view={view} initialName={initialName} />;
  }

  return (
    <div className="page">
      <PageBar host={host} />
      <header className="page-head">
        <div className="title-row">
          <h1>
            {intl.formatMessage({ id: "insights.insightsRoute.title", defaultMessage: "Insights" })}
          </h1>
          {host.kind === "nodex" && granted ? (
            <Button disabled={pending} onClick={() => changeAccess(false)}>
              {intl.formatMessage({
                id: "insights.insightsRoute.stopReading",
                defaultMessage: "Stop reading history",
              })}
            </Button>
          ) : null}
        </div>
        <p className="subtitle">{subtitle}</p>
      </header>
      {granted && view !== null ? (
        <div className="controls">
          <Tabs
            label={intl.formatMessage({
              id: "insights.insightsRoute.period",
              defaultMessage: "Period",
            })}
            tabs={periodTabs}
            selected={tab}
            onSelect={setTab}
          />
          {host.origins ? (
            <Tabs
              label={intl.formatMessage({
                id: "insights.insightsRoute.agents",
                defaultMessage: "Agents",
              })}
              tabs={ORIGINS.map(({ key, name }) => ({ key, name: intl.formatMessage(name) }))}
              selected={origin}
              onSelect={setOrigin}
            />
          ) : null}
        </div>
      ) : null}
      <main className="content">{body}</main>
      <ToastViewport />
    </div>
  );
}
