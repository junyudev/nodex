import { canStopSubagent } from "@nodex/agent-runtime/subagent-turns";
import { FormattedMessage, defineMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronRightIcon, RetryIcon, StopIcon, WorkflowRunIcon } from "@/components/shared/icons";
import { ReadonlyCodeBlock } from "@/components/shared/readonly-code-block";
import { NodexTooltip } from "@/components/ui/tooltip";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { useRunStopCapabilities } from "@/lib/use-chat-capabilities";
import { cn } from "@/lib/utils";
import { workflowRunDisplayName } from "@/lib/workflow-run-name";
import type { AgentRuntimeWorkflowRun } from "../../../../../shared/agent-runtime-api";
import {
  agentRuntimeDelegatedTasks,
  isAgentRuntimeTaskStopping,
  requestAgentRuntimeTaskStop,
} from "../../agent-runtime-delegated-tasks";
import { readAgentRuntimeEffort } from "../../../../../shared/agent-runtime-provider";
import { useWorkflowRun } from "../../use-workflow-run";
import {
  defaultOpenWorkflowPhases,
  formatWorkflowDuration,
  formatWorkflowTokens,
  formatWorkflowToolCalls,
  summarizeWorkflowRunPhases,
  visibleWorkflowAgents,
  workflowAgentElapsedMs,
  workflowAgentPreview,
  workflowPhaseElapsedMs,
  workflowPhaseState,
  workflowRunDescription,
  workflowRunState,
  workflowRunTotals,
  workflowReturnedValue,
  type WorkflowRunAgent,
  type WorkflowRunPhase,
} from "../../workflow-run-presentation";
import { BudgetedMarkdownRenderer } from "../shared/markdown/budgeted-markdown-renderer";
import { WorkflowStateGlyph } from "../shared/workflow-run-glyphs";
import {
  WorkflowAgentTally,
  useWorkflowClock,
  workflowRunStateLabel,
} from "../shared/workflow-run-activity";
import { SubagentsPanelDetailHeader } from "./subagents-panel";

/** A member a reader opens from the run, with the run it belongs to so Back returns there. */
export interface WorkflowRunMemberSelection {
  readonly threadId: string;
  readonly label: string;
  readonly model: string | null;
  readonly live: boolean;
  readonly run: { readonly threadId: string; readonly displayName: string };
}

const ROW =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2";
const INTERACTIVE_ROW = "cursor-interaction hover:bg-token-foreground/5";

/**
 * A workflow run as a run: its plan of phases, each with the agents that worked it, then how it
 * ended and the script it ran. Nothing here is a message; the run takes none.
 */
export function WorkflowRunView({
  sessionId,
  rootThreadId,
  threadId,
  displayName,
  onBack,
  onOpenAgent,
}: {
  readonly sessionId: string;
  readonly rootThreadId: string;
  readonly threadId: string;
  /** The name the route already knows, until the run's own read arrives. */
  readonly displayName: string;
  readonly onBack: () => void;
  readonly onOpenAgent: (member: WorkflowRunMemberSelection) => void;
}) {
  const intl = useIntl();
  const query = useWorkflowRun({ sessionId, rootThreadId, threadId });
  const run = query.data ?? null;
  const name = run ? workflowRunDisplayName(run, displayName) : displayName;
  const header = (actions?: ReactNode) => (
    <SubagentsPanelDetailHeader
      threadId={threadId}
      displayName={name}
      leading={<WorkflowRunIcon className="size-4.5 shrink-0 text-token-text-tertiary" />}
      agent={
        run
          ? {
              kind: run.driver,
              providerInstanceId: run.providerInstanceId,
              model: run.modelSelection?.model ?? run.model,
              effort: readAgentRuntimeEffort(run.modelSelection?.options),
            }
          : null
      }
      actions={actions}
      onBack={onBack}
    />
  );
  if (!run)
    return (
      <div className="flex h-full min-h-0 flex-col" data-workflow-run={threadId}>
        {header()}
        <div className="px-4 py-3 text-sm text-token-text-tertiary" role="status">
          {query.isPending ? (
            <FormattedMessage
              id="conversation.workflowRun.loading"
              defaultMessage="Loading workflow…"
            />
          ) : query.isError ? (
            <span className="flex flex-wrap items-baseline gap-x-2 text-token-text-secondary">
              <FormattedMessage
                id="conversation.workflowRun.loadFailed"
                defaultMessage="Couldn’t load this workflow."
              />
              <button
                type="button"
                className="cursor-interaction text-token-foreground underline"
                onClick={() => void query.refetch()}
              >
                <FormattedMessage id="conversation.workflowRun.retry" defaultMessage="Retry" />
              </button>
            </span>
          ) : (
            <FormattedMessage
              id="conversation.workflowRun.unavailable"
              defaultMessage="This workflow is no longer available."
            />
          )}
        </div>
      </div>
    );
  return (
    <WorkflowRunBody
      sessionId={sessionId}
      run={run}
      name={name}
      header={header}
      intl={intl}
      onOpenAgent={onOpenAgent}
    />
  );
}

function WorkflowRunBody({
  sessionId,
  run,
  name,
  header,
  intl,
  onOpenAgent,
}: {
  readonly sessionId: string;
  readonly run: AgentRuntimeWorkflowRun;
  readonly name: string;
  readonly header: (actions?: ReactNode) => ReactNode;
  readonly intl: IntlShape;
  readonly onOpenAgent: (member: WorkflowRunMemberSelection) => void;
}) {
  const state = workflowRunState(run.status);
  const live = state === "running";
  const now = useWorkflowClock(live);
  const summary = summarizeWorkflowRunPhases(run.phases);
  const totals = workflowRunTotals(summary);
  const description = workflowRunDescription(run, name);
  // Live, the run ticks from its start; finished, it keeps the duration its owner reported.
  const elapsedMs =
    live && run.startedAt !== null
      ? Math.max(0, now - run.startedAt)
      : (run.durationMs ??
        (run.startedAt === null || run.completedAt === null
          ? null
          : Math.max(0, run.completedAt - run.startedAt)));
  const canStopRun = useRunStopCapabilities(sessionId, [run.runId]);
  const stopping = useSyncExternalStore(agentRuntimeDelegatedTasks.subscribe, () =>
    isAgentRuntimeTaskStopping(agentRuntimeDelegatedTasks.readStopping(), sessionId, run.taskId),
  );
  // A run that ended answers its Stop request, however it ended.
  useEffect(() => {
    if (!live) agentRuntimeDelegatedTasks.settle(sessionId, run.taskId);
  }, [live, sessionId, run.taskId]);
  const [stopError, setStopError] = useState<string | null>(null);
  const stop =
    live &&
    canStopSubagent({
      origin: "provider_native",
      runId: run.runId,
      childThreadId: run.threadId,
      stoppable: run.stoppable,
    }) &&
    canStopRun(run.runId) ? (
      stopping ? (
        <span role="status" className="shrink-0 px-1 text-xs text-token-text-tertiary">
          <FormattedMessage id="conversation.workflowRun.stopping" defaultMessage="Stopping…" />
        </span>
      ) : (
        <button
          type="button"
          className="inline-flex shrink-0 cursor-interaction items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-token-text-secondary hover:bg-token-foreground/5 hover:text-token-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={() => {
            setStopError(null);
            void requestAgentRuntimeTaskStop(
              sessionId,
              {
                taskId: run.taskId,
                parentThreadId: run.parentThreadId,
                ownerRunId: run.runId,
                // Claude Code owns a workflow; it stops through the Run that launched it.
                origin: "provider_native",
              },
              agentRuntimeRuntime,
            ).catch((cause: unknown) =>
              setStopError(
                cause instanceof Error
                  ? cause.message
                  : intl.formatMessage({
                      id: "conversation.workflowRun.stopFailed",
                      defaultMessage: "Couldn’t stop this workflow",
                    }),
              ),
            );
          }}
        >
          <StopIcon className="icon-xxs" />
          <FormattedMessage id="conversation.workflowRun.stop" defaultMessage="Stop" />
        </button>
      )
    ) : null;
  // A phase that opened stays open until the reader folds it: a phase finishing never takes its
  // agents out from under the pointer. Phases are known by title, which keeps their place.
  const phaseKeys = workflowPhaseKeys(run.phases);
  const defaults = new Set(
    [...defaultOpenWorkflowPhases(summary, live)].flatMap((index) => phaseKeys[index] ?? []),
  );
  const [opened, setOpened] = useState<ReadonlySet<string>>(defaults);
  if ([...defaults].some((key) => !opened.has(key))) setOpened(new Set([...opened, ...defaults]));
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isOpen = (key: string) => chosen.get(key) ?? (opened.has(key) || defaults.has(key));
  const toggle = (key: string) => setChosen((current) => new Map(current).set(key, !isOpen(key)));
  const openAgent = (agent: WorkflowRunAgent) =>
    agent.childThreadId
      ? () =>
          onOpenAgent({
            threadId: agent.childThreadId!,
            label: agent.label,
            model: agent.model ?? null,
            live: agent.state === "running" || agent.state === "queued",
            run: { threadId: run.threadId, displayName: name },
          })
      : undefined;
  const returned = workflowReturnedValue(run.returned, run.result);
  const facts = [
    elapsedMs === null ? null : formatWorkflowDuration(elapsedMs, intl),
    run.totalTokens === undefined ? null : formatWorkflowTokens(run.totalTokens, intl),
    run.toolCalls === undefined ? null : formatWorkflowToolCalls(run.toolCalls, intl),
  ].filter((fact): fact is string => fact !== null);

  return (
    <div className="flex h-full min-h-0 flex-col" data-workflow-run={run.threadId}>
      {header(stop)}
      <div className="@container/run min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-6">
        <div className="flex flex-col gap-1.5 px-2 pb-3">
          {description ? (
            <p className="text-sm whitespace-pre-wrap text-token-text-secondary">{description}</p>
          ) : null}
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-token-text-tertiary tabular-nums">
            <WorkflowStateGlyph state={state} className="-ml-0.5" />
            <span className={cn(state === "failed" && "text-danger")}>
              {workflowRunStateLabel(state, intl)}
            </span>
            <span aria-hidden="true">·</span>
            <WorkflowAgentTally totals={totals} />
            {facts.map((fact) => (
              <span key={fact} className="contents">
                <span aria-hidden="true">·</span>
                <span>{fact}</span>
              </span>
            ))}
          </p>
          {stopError ? (
            <p role="alert" className="text-xs text-danger">
              {stopError}
            </p>
          ) : null}
        </div>
        <ol className="flex flex-col" aria-label={intl.formatMessage(PHASES_LABEL)}>
          {run.phases.map((phase, index) => (
            <WorkflowPhaseRow
              key={phaseKeys[index] ?? OTHER_AGENTS_KEY}
              phase={phase}
              index={index}
              live={live}
              now={now}
              open={isOpen(phaseKeys[index] ?? OTHER_AGENTS_KEY)}
              onToggle={() => toggle(phaseKeys[index] ?? OTHER_AGENTS_KEY)}
              openAgent={openAgent}
            />
          ))}
        </ol>
        {run.result?.trim() || returned ? (
          <section className="mt-4 flex flex-col gap-1.5 px-2">
            <h3 className="text-xs font-medium text-token-text-tertiary">
              <FormattedMessage id="conversation.workflowRun.result" defaultMessage="Result" />
            </h3>
            {[run.result?.trim(), returned?.kind === "text" ? returned.value : null]
              .filter((text): text is string => Boolean(text))
              .map((text) => (
                <BudgetedMarkdownRenderer
                  key={text}
                  content={text}
                  className="text-size-chat"
                  sourceAriaLabel={intl.formatMessage({
                    id: "conversation.workflowRun.resultSource",
                    defaultMessage: "Workflow result source",
                  })}
                />
              ))}
            {returned?.kind === "json" ? (
              // What the script returned is the run's deliverable; it stays in view, bounded.
              <div className="max-h-96 overflow-y-auto rounded-[10px]">
                <ReadonlyCodeBlock
                  code={returned.value}
                  language="json"
                  revealActions="hover"
                  className="my-0"
                />
              </div>
            ) : null}
            {run.returned?.truncated ? (
              <p className="text-xs text-token-text-tertiary">
                <FormattedMessage
                  id="conversation.workflowRun.returnedTruncated"
                  defaultMessage="Only the beginning of what the script returned is shown."
                />
              </p>
            ) : null}
          </section>
        ) : null}
        <div className="mt-3 flex flex-col">
          {run.logs && run.logs.length > 0 ? (
            <WorkflowRunFold
              label={intl.formatMessage({
                id: "conversation.workflowRun.log",
                defaultMessage: "Log",
              })}
              detail={intl.formatMessage(
                {
                  id: "conversation.workflowRun.logLines",
                  defaultMessage: "{count, plural, one {# line} other {# lines}}",
                },
                { count: run.logs.length },
              )}
            >
              <pre className="mx-2 my-1 max-h-72 overflow-auto rounded-lg bg-(--code-block-bg) px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-token-text-secondary select-text">
                {run.logs.join("\n")}
              </pre>
            </WorkflowRunFold>
          ) : null}
          {run.script ? (
            <WorkflowRunFold
              label={intl.formatMessage({
                id: "conversation.workflowRun.script",
                defaultMessage: "Script",
              })}
              detail={run.script.path ? fileName(run.script.path) : null}
              detailTooltip={run.script.path ?? null}
              mono
            >
              <div className="px-2">
                <ReadonlyCodeBlock
                  code={run.script.source}
                  language="javascript"
                  revealActions="hover"
                  className="my-2"
                />
                {run.script.truncated ? (
                  <p className="text-xs text-token-text-tertiary">
                    <FormattedMessage
                      id="conversation.workflowRun.scriptTruncated"
                      defaultMessage="Only the beginning of the script is shown."
                    />
                  </p>
                ) : null}
              </div>
            </WorkflowRunFold>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** A part of the run one fold away: its label, what it holds, then its content once opened. */
function WorkflowRunFold({
  label,
  detail,
  detailTooltip = null,
  mono = false,
  children,
}: {
  readonly label: string;
  readonly detail: string | null;
  readonly detailTooltip?: string | null;
  readonly mono?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailText = detail ? (
    <span className={cn("min-w-0 truncate text-xs text-token-text-tertiary", mono && "font-mono")}>
      {detail}
    </span>
  ) : null;
  return (
    <section className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        className={cn(ROW, INTERACTIVE_ROW, "h-8")}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="shrink-0 text-xs font-medium text-token-text-tertiary">{label}</span>
        {detailText && detailTooltip ? (
          <NodexTooltip tooltipContent={detailTooltip}>{detailText}</NodexTooltip>
        ) : (
          detailText
        )}
        <span className="flex-1" />
        <ChevronRightIcon
          className={cn(
            "icon-xxs text-token-text-tertiary transition-transform",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? children : null}
    </section>
  );
}

/** The members-without-a-phase bucket's key; no declared title can be empty. */
const OTHER_AGENTS_KEY = "";

/** Each phase's key: its title, numbered when a script declares the same title twice. */
function workflowPhaseKeys(phases: readonly WorkflowRunPhase[]): readonly string[] {
  const seen = new Map<string, number>();
  return phases.map((phase) => {
    const title = phase.title ?? OTHER_AGENTS_KEY;
    const count = seen.get(title) ?? 0;
    seen.set(title, count + 1);
    return count === 0 ? title : `${title}\u0000${count}`;
  });
}

const PHASES_LABEL = defineMessage({
  id: "conversation.workflowRun.phases",
  defaultMessage: "Phases",
});

function fileName(path: string): string {
  return path.split(/[\\/]/u).at(-1) ?? path;
}

function WorkflowPhaseRow({
  phase,
  index,
  live,
  now,
  open,
  onToggle,
  openAgent,
}: {
  readonly phase: WorkflowRunPhase;
  readonly index: number;
  readonly live: boolean;
  readonly now: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly openAgent: (agent: WorkflowRunAgent) => (() => void) | undefined;
}) {
  const intl = useIntl();
  const [all, setAll] = useState(false);
  const [summary] = summarizeWorkflowRunPhases([phase]);
  const totals = workflowRunTotals(summary ? [summary] : []);
  const state = summary ? workflowPhaseState(summary, live) : "empty";
  const elapsedMs = workflowPhaseElapsedMs(phase.agents, now);
  const title =
    phase.title ??
    intl.formatMessage({
      id: "conversation.workflowRun.otherAgents",
      defaultMessage: "Other agents",
    });
  const expandable = phase.agents.length > 0;
  const visible = visibleWorkflowAgents(phase.agents, all);
  const trailing =
    totals.total > 0 ? (
      <span className="shrink-0 text-xs text-token-text-tertiary tabular-nums">
        {intl.formatMessage(
          { id: "conversation.workflowRun.phaseCount", defaultMessage: "{settled}/{total}" },
          { settled: totals.settled, total: totals.total },
        )}
        {totals.failed > 0 ? (
          <span className="text-danger">
            {" · "}
            {intl.formatMessage(
              {
                id: "conversation.workflowRun.failedCount",
                defaultMessage: "{count, number} failed",
              },
              { count: totals.failed },
            )}
          </span>
        ) : null}
      </span>
    ) : state === "empty" ? (
      <span className="shrink-0 text-xs text-token-text-tertiary">
        {phase.reached ? (
          <FormattedMessage id="conversation.workflowRun.noAgents" defaultMessage="No agents" />
        ) : (
          <FormattedMessage id="conversation.workflowRun.notReached" defaultMessage="Not reached" />
        )}
      </span>
    ) : null;
  const content = (
    <>
      <WorkflowStateGlyph state={state} />
      <span
        className={cn(
          "shrink-0 text-sm",
          state === "upcoming" || state === "empty"
            ? "text-token-text-secondary"
            : "text-token-foreground",
        )}
      >
        {title}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm text-token-text-tertiary">
        {phase.detail}
      </span>
      {trailing}
      <span className="w-12 shrink-0 text-right text-xs text-token-text-tertiary tabular-nums">
        {elapsedMs === null ? null : formatWorkflowDuration(elapsedMs, intl)}
      </span>
      <ChevronRightIcon
        className={cn(
          "icon-xxs shrink-0 text-token-text-tertiary transition-transform",
          open && "rotate-90",
          !expandable && "invisible",
        )}
      />
    </>
  );
  return (
    <li className="flex flex-col" data-workflow-phase={index}>
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          className={cn(ROW, INTERACTIVE_ROW, "h-8")}
          onClick={onToggle}
        >
          {content}
        </button>
      ) : (
        <div className={cn(ROW, "h-8")}>{content}</div>
      )}
      {open && expandable ? (
        // Members hang beneath their phase on a hairline that starts under its glyph.
        <ul className="mb-1 ml-4 flex flex-col border-l-[0.5px] border-token-border pl-1.5">
          {visible.agents.map((agent) => (
            <WorkflowAgentRow key={agent.index} agent={agent} now={now} onOpen={openAgent(agent)} />
          ))}
          {visible.hidden > 0 ? (
            <li>
              <button
                type="button"
                className={cn(ROW, INTERACTIVE_ROW, "h-7 pl-8 text-xs text-token-text-secondary")}
                onClick={() => setAll(true)}
              >
                {intl.formatMessage(
                  {
                    id: "conversation.workflowRun.showMoreAgents",
                    defaultMessage:
                      "Show {count, plural, one {# more agent} other {# more agents}}",
                  },
                  { count: visible.hidden },
                )}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

function WorkflowAgentRow({
  agent,
  now,
  onOpen,
}: {
  readonly agent: WorkflowRunAgent;
  readonly now: number;
  readonly onOpen: (() => void) | undefined;
}) {
  const intl = useIntl();
  const elapsedMs = workflowAgentElapsedMs(agent, now);
  const preview = workflowAgentPreview(agent);
  const attemptLabel =
    (agent.attempt ?? 1) > 1
      ? intl.formatMessage(
          { id: "conversation.workflowRun.attempt", defaultMessage: "Attempt {attempt, number}" },
          { attempt: agent.attempt ?? 1 },
        )
      : null;
  const usage = [
    agent.totalTokens === undefined ? null : formatWorkflowTokens(agent.totalTokens, intl),
    agent.toolCalls === undefined ? null : formatWorkflowToolCalls(agent.toolCalls, intl),
  ]
    .filter(Boolean)
    .join(" · ");
  const time =
    elapsedMs !== null
      ? formatWorkflowDuration(elapsedMs, intl)
      : agent.state === "queued"
        ? intl.formatMessage({ id: "conversation.workflowRun.queued", defaultMessage: "Queued" })
        : agent.state === "stopped"
          ? intl.formatMessage({
              id: "conversation.workflowRun.stopped",
              defaultMessage: "Stopped",
            })
          : null;
  const content = (
    <>
      <WorkflowStateGlyph state={agent.state} />
      <span
        className={cn(
          "max-w-[45%] shrink-0 truncate text-sm",
          agent.state === "queued" || agent.state === "stopped"
            ? "text-token-text-secondary"
            : "text-token-foreground",
        )}
      >
        {agent.label}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-sm",
          agent.state === "failed" ? "text-danger" : "text-token-text-tertiary",
        )}
      >
        {preview}
      </span>
      {attemptLabel ? (
        <NodexTooltip tooltipContent={attemptLabel}>
          <span
            role="img"
            aria-label={attemptLabel}
            className="inline-flex shrink-0 items-center gap-0.5 text-xs text-token-text-tertiary tabular-nums"
          >
            <RetryIcon className="size-3" aria-hidden="true" />
            <span aria-hidden="true">{intl.formatNumber(agent.attempt ?? 1)}</span>
          </span>
        </NodexTooltip>
      ) : null}
      {usage ? (
        <span className="hidden shrink-0 text-xs text-token-text-tertiary tabular-nums @[30rem]/run:inline">
          {usage}
        </span>
      ) : null}
      <span className="w-12 shrink-0 text-right text-xs text-token-text-tertiary tabular-nums">
        {time}
      </span>
      <ChevronRightIcon
        className={cn("icon-xxs shrink-0 text-token-text-tertiary", !onOpen && "invisible")}
      />
    </>
  );
  return (
    <li data-workflow-agent={agent.index}>
      {onOpen ? (
        <button type="button" className={cn(ROW, INTERACTIVE_ROW, "h-7")} onClick={onOpen}>
          {content}
        </button>
      ) : (
        <div className={cn(ROW, "h-7")}>{content}</div>
      )}
    </li>
  );
}
