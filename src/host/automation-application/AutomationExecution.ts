import { providerFailureCause } from "@nodex/agent-runtime/failure-cause";
import { automationNotificationDecision } from "../../shared/automation-notification-policy";
import { parseCodexHeartbeatAssistantMessage } from "../../shared/codex-turn-notification";
import { readAutomationReport } from "./AutomationTurnPolicy";
import { makeReadiness } from "./AutomationReadiness";
import { AutomationExecutionError, fail, refusal, launchFailure } from "./AutomationExecutionError";
export { AutomationExecutionError } from "./AutomationExecutionError";
import { createHash } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSupervisor } from "../../main/agent-runtime/AgentRuntimeSupervisor";
import { subscribe as subscribeExecutionChanges } from "../../main/agent-runtime/AgentRuntimeExecutionChanges";
import { agentRuntimeWorkSelection } from "../../shared/agent-runtime-provider";
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput,
  AutomationRunNowInput,
  AutomationFailure,
  AutomationRunNowResponse,
} from "../../shared/types";
import {
  buildAutomationHeartbeatPrompt,
  buildAutomationRunPrompt,
} from "../../main/automation-prompt";
import {
  AutomationRetryError,
  type AutomationRunContext,
  type AutomationHeartbeatRunContext,
} from "../../main/host-runtime/ClockAutomationPolicy";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { ApplicationSettings } from "../../main/settings/ApplicationSettings";
import { AgentBackendRegistry } from "../../main/agent-backend/AgentBackendRegistry";
import { AutomationApplication } from "./AutomationApplication";
import type { AutomationAdmission } from "./AutomationApplication";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import type { AutomationRun } from "./AutomationProjection";

type RunOutcome = NonNullable<AgentRuntimeOperations["run.outcome"]["output"]>;
interface RunContext {
  readonly now: number;
  readonly reason: "scheduled";
  readonly leaseId?: string;
  readonly dispatchId?: string;
  readonly admission?: AutomationAdmission | null;
  readonly automationRevision?: number;
  readonly deadlineMs?: number;
  readonly heartbeat?: AutomationHeartbeatRunContext;
  readonly trigger?: AutomationRunContext["trigger"];
  readonly scriptRecords?: AutomationRunContext["scriptRecords"];
}
type Execution<A> = Effect.Effect<A, AutomationExecutionError>;
export class AutomationExecution extends Context.Service<
  AutomationExecution,
  {
    readonly withReadiness: (items: readonly Automation[]) => Effect.Effect<Automation[]>;
    readonly automationReadiness: (
      definition: Automation,
    ) => Effect.Effect<AutomationFailure | null>;
    readonly prepareDefinition: <Input extends AutomationCreateInput | AutomationUpdateInput>(
      input: Input,
      current?: Automation | null,
    ) => Execution<Input>;
    readonly runNow: (
      input: AutomationRunNowInput,
      rendererClientId?: string | null,
    ) => Execution<AutomationRunNowResponse>;
    readonly executeClaimed: (
      automation: Automation,
      context: AutomationRunContext,
    ) => Execution<void>;
  }
>()("nodex/main/automation-application/AutomationExecution") {}
/** A beat waits this long before checking a chat that is busy with a person's or Agent's Turn. */
const HEARTBEAT_BUSY_RETRY_MS = 60_000;
/** A beat turned away by another heartbeat's beat checks again this soon. */
const HEARTBEAT_TURN_RETRY_MS = 15_000;
const identity = (kind: string, value: unknown) =>
  `automation:${kind}:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
const terminal = (status: RunOutcome["status"]) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(status);
/** Definitions and Runs remain Core-owned; every native execution crosses the Session Interface. */
export const live: Layer.Layer<
  AutomationExecution,
  never,
  | AutomationApplication
  | AgentRuntimeApplication
  | AgentRuntimeSupervisor
  | FileSystem.FileSystem
  | ProjectWorkspace
  | AgentBackendRegistry
  | ApplicationSettings
  | CoreModules
> = Layer.effect(
  AutomationExecution,
  Effect.gen(function* () {
    const automation = yield* AutomationApplication;
    const application = yield* AgentRuntimeApplication;
    const supervisor = yield* AgentRuntimeSupervisor;
    const core = yield* CoreModules;
    const { prepare, automationReadiness, withReadiness } = yield* makeReadiness;
    const protect = <A, E>(stage: AutomationFailure["stage"], effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.mapError((cause) => {
          if (cause instanceof AutomationExecutionError) return cause;
          if (cause instanceof AutomationRetryError)
            return new AutomationExecutionError({
              failure: fail("interrupted").failure,
              message: cause.message,
              cause,
            });
          return fail("unknown", {}, cause, stage);
        }),
      );
    const prepareDefinition: AutomationExecution["Service"]["prepareDefinition"] = (
      input,
      current,
    ) =>
      prepare(input, current).pipe(
        Effect.map(({ selected }) =>
          input.trigger.kind === "event" && !input.model
            ? { ...input, model: selected.model }
            : input,
        ),
      );
    const wait = Effect.fn("AutomationExecution.wait")(function* (
      sessionId: string,
      messageId: string,
      changes: Stream.Stream<void, unknown>,
      deadlineMs?: number,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const timeoutMs = Math.min(
        14 * 60_000,
        deadlineMs === undefined ? Infinity : Math.max(0, deadlineMs - now),
      );
      const result = yield* Stream.succeed(undefined).pipe(
        Stream.concat(changes),
        Stream.mapEffect(() =>
          Effect.gen(function* () {
            const outcome = yield* application.runOutcome({ sessionId, messageId });
            if (!outcome || terminal(outcome.status)) return outcome;
            // An unattended Turn does not hold its lease for hours: it ends as the limit stopped it.
            if (outcome.usageLimitWait)
              return yield* yield* usageLimited(sessionId, outcome.usageLimitWait.resetAt, {
                message: outcome.usageLimitWait.message,
              });
            const current = yield* application.inspect({ sessionId });
            if (
              current.thread.activeRunId === outcome.runId &&
              current.thread.pendingRuntimeRequest
            )
              return yield* fail("needs_input");
            return outcome;
          }),
        ),
        Stream.filter((value): value is RunOutcome => value !== null && terminal(value.status)),
        Stream.runHead,
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () =>
            fail("timed_out", { minutes: String(Math.max(1, Math.ceil(timeoutMs / 60000))) }),
        }),
      );
      if (Option.isNone(result))
        return yield* fail(
          "unknown",
          {},
          "Execution observation ended before the submitted message completed",
          "running",
        );
      return result.value;
    });
    const usageLimited = Effect.fn("AutomationExecution.usageLimited")(function* (
      sessionId: string,
      resetAt: string | null,
      detail: { readonly message: string },
    ) {
      const read = yield* application.read({ sessionId }).pipe(Effect.orElseSucceed(() => null));
      const reset = Date.parse(resetAt ?? "");
      const providerId = read?.snapshot.projection.thread.providerInstanceId;
      const agent = (yield* application.catalog().pipe(Effect.orElseSucceed(() => []))).find(
        (p) => p.instanceId === providerId,
      )?.displayName;
      return fail(
        "usage_limited",
        { ...(agent && { agent }), ...(Number.isFinite(reset) && { resetAt: String(reset) }) },
        detail.message || undefined,
      );
    });
    // Run outcomes keep the message. The matching error item also carries structured
    // provider evidence, including the time a usage limit resets.
    const turnFailure = Effect.fn("AutomationExecution.turnFailure")(function* (
      sessionId: string,
      outcome: RunOutcome,
    ) {
      const read = yield* application.read({ sessionId }).pipe(Effect.orElseSucceed(() => null));
      const item = read?.snapshot.projection.visibleTurnItems.findLast(
        ({ item }) => item.runId === outcome.runId && item.type === "error",
      )?.item;
      const failure = item?.type === "error" ? item.failure : null;
      const detail = outcome.failureMessage ?? failure?.message;
      if (!failure || providerFailureCause(failure) !== "usage_limit")
        return fail("turn_failed", {}, detail);
      return yield* usageLimited(sessionId, failure.resetAt ?? null, { message: detail ?? "" });
    });
    // A chat can hold several heartbeats, and their beats take turns. From the moment one beat
    // checks its chat until its Turn settles, a beat of another heartbeat finds the chat busy and
    // waits as it would for a person's Turn, rather than queueing behind it and spending its own
    // time limit there. A chat looks busy for a moment after a beat settles, so a beat turned away
    // by another beat tries again soon instead of a minute later, when a heartbeat on the same
    // cadence would take the chat again.
    const beatingChats = new Set<string>();
    const chatFreedAt = new Map<string, number>();
    const notYet = (sessionId: string, reason: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => {
          const freedAt = chatFreedAt.get(sessionId);
          const afterBeat =
            reason === "heartbeat_held" ||
            (reason !== "heartbeat_disabled" &&
              freedAt !== undefined &&
              now - freedAt < HEARTBEAT_TURN_RETRY_MS);
          return Effect.fail(
            new AutomationRetryError(
              "Heartbeat is not eligible right now",
              afterBeat ? HEARTBEAT_TURN_RETRY_MS : HEARTBEAT_BUSY_RETRY_MS,
              reason,
            ),
          );
        }),
      );
    const holdingChat = <A, E, R>(
      sessionId: string,
      beat: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | AutomationRetryError, R> =>
      Effect.acquireUseRelease(
        Effect.sync(() => !beatingChats.has(sessionId) && Boolean(beatingChats.add(sessionId))),
        (held): Effect.Effect<A, E | AutomationRetryError, R> =>
          held ? beat : notYet(sessionId, "heartbeat_held"),
        (held) => (held ? Effect.sync(() => void beatingChats.delete(sessionId)) : Effect.void),
      );
    /** A beat's Turn has ended, so the chat is about to be free for the next beat. */
    const beatEnded = (sessionId: string) =>
      Clock.currentTimeMillis.pipe(Effect.map((now) => void chatFreedAt.set(sessionId, now)));
    const failStartedRun = (runId: string) =>
      automation.runs.get(runId).pipe(
        Effect.flatMap((run) =>
          run?.state === "starting" || run?.state === "running"
            ? automation.runs.settle(runId, "failed").pipe(Effect.asVoid)
            : Effect.void,
        ),
        Effect.ignore,
      );

    const settleRun = Effect.fn("AutomationExecution.settleRun")(
      function* (
        runId: string,
        sessionId: string,
        messageId: string,
        changes: Stream.Stream<void, unknown>,
        deadlineMs?: number,
      ) {
        const run = yield* automation.runs.get(runId);
        if (!run) return yield* fail("automation_changed");
        if (run.state === "stopped") return "stopped" as const;
        if (run.state === "quiet" || run.state === "reported") return run.state;
        const outcome = yield* wait(sessionId, messageId, changes, deadlineMs).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : application.runOutcome({ sessionId, messageId }).pipe(
                  Effect.flatMap((run) =>
                    run && !terminal(run.status)
                      ? application.stop({ sessionId, runId: run.runId })
                      : Effect.void,
                  ),
                  Effect.ignore,
                ),
          ),
        );
        if (outcome.status === "failed") {
          const error = yield* turnFailure(sessionId, outcome);
          return yield* error;
        }
        if (outcome.status === "interrupted") return yield* fail("interrupted");
        if (outcome.status === "cancelled") {
          yield* automation.runs.settle(runId, "stopped");
          return "stopped" as const;
        }
        const heartbeat = messageId.startsWith("automation:heartbeat:");
        const report = heartbeat
          ? null
          : yield* readAutomationReport(core, run, sessionId, outcome.startedAt);
        const item =
          report === null && outcome.finalAssistantItemId
            ? yield* application.item({ sessionId, itemId: outcome.finalAssistantItemId })
            : null;
        const text = item?.type === "assistant_message" ? item.text : "";
        const reply = heartbeat ? parseCodexHeartbeatAssistantMessage(text) : null;
        const reported = report !== null || reply?.decision === "NOTIFY";
        const state =
          automationNotificationDecision(run.notificationPolicy, "completed", reported) === "NOTIFY"
            ? "reported"
            : "quiet";
        const summary = report ?? reply?.notificationMessage ?? reply?.visibleText ?? text;
        if (
          !(yield* automation.runs.settle(
            runId,
            state,
            summary ? Array.from(summary).slice(0, 2000).join("") : null,
          ))
        )
          return yield* fail("unknown", {}, "The Automation run disappeared during settlement.");
        return state;
      },
      Effect.mapError((error) =>
        error instanceof AutomationExecutionError ? error : fail("unknown", {}, error, "running"),
      ),
    );
    // A migrated, already-bound dispatch can predate the only retained definition.
    // Reconcile its accepted messages; that newer definition cannot authorize a launch.
    const reconcileAcceptedDispatch = Effect.fn("AutomationExecution.reconcileAcceptedDispatch")(
      function* (automationId: string, dispatchId: string, context: RunContext) {
        const changes = yield* subscribeExecutionChanges(supervisor.get());
        let bound = false;
        for (let index = 0; index < 128; index += 1) {
          const runId = identity("run", [automationId, dispatchId, index]);
          const run = yield* automation.runs.get(runId);
          if (!run) break;
          if (!run.sessionId) return yield* fail("automation_changed");
          bound = true;
          if (run.state === "quiet" || run.state === "reported" || run.state === "stopped")
            continue;
          const regular = identity("message", [automationId, dispatchId, index]);
          const heartbeat = identity("heartbeat", [automationId, dispatchId]);
          const previous = yield* application.runOutcome({
            sessionId: run.sessionId,
            messageId: regular,
          });
          const messageId = previous ? regular : heartbeat;
          if (
            !previous &&
            !(yield* application.runOutcome({ sessionId: run.sessionId, messageId }))
          )
            return yield* fail(
              "unknown",
              {},
              "The original Automation Turn is unavailable for reconciliation.",
              "running",
            );
          const state = yield* settleRun(
            runId,
            run.sessionId,
            messageId,
            changes,
            context.deadlineMs,
          ).pipe(
            Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : failStartedRun(runId))),
          );
          if (state === "stopped") return;
        }
        if (!bound) return yield* fail("automation_changed");
      },
    );
    const restoreAcceptedRunSession = Effect.fn("AutomationExecution.restoreAcceptedRunSession")(
      function* (run: AutomationRun, dispatchId: string, sessionId: string, messageId: string) {
        if (run.sessionId) return;
        if (
          !(yield* automation.runs.begin({
            runId: run.runId,
            automationId: run.automationId,
            dispatchId,
            messageId,
            notificationPolicy: run.notificationPolicy,
            agentSelection: run.agentSelection,
            sessionTitle: run.sessionTitle,
            sourceCwd: run.sourceCwd,
          }))
        )
          return yield* fail("automation_changed");
        if (!(yield* automation.runs.bindSession({ runId: run.runId, sessionId })))
          return yield* fail("automation_changed");
      },
    );
    const execute = Effect.fn("AutomationExecution.execute")(function* (
      candidate: Automation,
      context: RunContext,
    ) {
      // Core also fences owner and Project authority. If it refuses the read, preserve
      // the same actionable admission reason the person sees on the Automation.
      const current = yield* automation.automations
        .getForExecution(candidate.id)
        .pipe(
          Effect.catch((cause) =>
            automationReadiness(candidate).pipe(
              Effect.flatMap((issue) =>
                Effect.fail(issue ? refusal(issue) : fail("unknown", {}, cause, "admission")),
              ),
            ),
          ),
        );
      if (!current) return yield* fail("automation_changed");
      const definition = candidate;
      const dispatchId = context.dispatchId;
      const leaseId = context.leaseId;
      if (!dispatchId || !leaseId)
        return yield* fail(
          "unknown",
          {},
          "Automation execution requires its durable dispatch and lease identities",
          "admission",
        );
      if (
        context.automationRevision !== undefined &&
        context.automationRevision !== candidate.automationRevision
      ) {
        return yield* reconcileAcceptedDispatch(definition.id, dispatchId, context);
      }
      if (!context.admission && current.automationRevision !== definition.automationRevision)
        return yield* reconcileAcceptedDispatch(definition.id, dispatchId, context);
      if (definition.mode === "dry_run")
        return yield* fail(
          "unknown",
          {},
          "Dry run Automations record decisions without starting work.",
          "admission",
        );
      // Accepted messages are observed by identity before mutable launch prerequisites are read.
      const prepared = yield* Effect.cached(
        Effect.gen(function* () {
          const prior = yield* automation.runs.get(identity("run", [definition.id, dispatchId, 0]));
          const retained = prior?.agentSelection;
          const result = yield* prepare(
            definition,
            null,
            retained
              ? {
                  instanceId: retained.instanceId,
                  model: retained.model,
                  reasoningEffort: retained.effort ?? null,
                  serviceTier: context.admission?.agent?.serviceTier ?? definition.serviceTier,
                }
              : context.admission?.agent,
          );
          return { ...result, agentSelection: agentRuntimeWorkSelection(result.selected) };
        }),
      );
      const instructions = context.admission?.prompt ?? definition.prompt;
      if (definition.kind === "heartbeat") {
        const sessionId = definition.targetSessionId;
        if (!sessionId) return yield* fail("chat_unavailable");
        const messageId = identity("heartbeat", [definition.id, dispatchId]);
        const previous = yield* application.runOutcome({ sessionId, messageId });
        if (previous) return yield* reconcileAcceptedDispatch(definition.id, dispatchId, context);
        return yield* holdingChat(
          sessionId,
          Effect.gen(function* () {
            const { selected, agentSelection, pages, target, params } = yield* prepared;
            if (!target) return yield* fail("chat_unavailable");
            // The clock or the script alone sets a heartbeat's cadence. Launch waits only for
            // the chat to be free; only a person's admission bypasses its foreground requirement.
            const scheduled = !context.admission || context.trigger === "script";
            const reason =
              target.thread.activeRunId || target.thread.pendingRuntimeRequest
                ? "heartbeat_busy"
                : scheduled && context.heartbeat?.automationsEnabled !== true
                  ? "heartbeat_disabled"
                  : scheduled && context.heartbeat?.rendererState?.isEligible !== true
                    ? "renderer_ineligible"
                    : null;
            if (reason) return yield* notYet(sessionId, reason);
            const changes = yield* subscribeExecutionChanges(supervisor.get());
            const runId = identity("run", [definition.id, dispatchId, 0]);
            if (
              !(yield* automation.runs.begin({
                runId,
                automationId: definition.id,
                dispatchId,
                messageId,
                notificationPolicy: definition.notificationPolicy,
                agentSelection,
                sessionTitle: definition.name,
              }))
            )
              return yield* fail("automation_changed");
            yield* Effect.gen(function* () {
              if (!(yield* automation.runs.bindSession({ runId, sessionId })))
                return yield* fail("automation_changed");
              if (!previous)
                yield* application
                  .queueMessage({
                    sessionId,
                    automationExecution: {
                      automationId: definition.id,
                      runId,
                      leaseId,
                      dispatchId,
                    },
                    message: {
                      messageId,
                      text: buildAutomationHeartbeatPrompt(
                        definition,
                        context.now,
                        instructions,
                        pages,
                        context.scriptRecords,
                      ),
                      modelSelection: selected,
                    },
                  })
                  .pipe(Effect.mapError(launchFailure(params)));
              return yield* settleRun(runId, sessionId, messageId, changes, context.deadlineMs);
            }).pipe(
              Effect.onExit((exit) =>
                (Exit.isSuccess(exit) ? Effect.void : failStartedRun(runId)).pipe(
                  Effect.andThen(beatEnded(sessionId)),
                ),
              ),
            );
          }),
        );
      }
      const cwds: readonly (string | null)[] =
        definition.projectId === null ? [null] : definition.cwds;
      if (cwds.length === 0) return yield* fail("no_folder");
      for (const [index, cwd] of cwds.entries()) {
        const runId = identity("run", [definition.id, dispatchId, index]);
        const sessionId = identity("session", [definition.id, dispatchId, index]);
        const messageId = identity("message", [definition.id, dispatchId, index]);
        const status = yield* Effect.gen(function* () {
          const retainedRun = yield* automation.runs.get(runId);
          const previous = retainedRun
            ? yield* application.runOutcome({
                sessionId: retainedRun.sessionId ?? sessionId,
                messageId,
              })
            : null;
          if (retainedRun && previous) {
            yield* restoreAcceptedRunSession(retainedRun, dispatchId, sessionId, messageId);
            const changes = yield* subscribeExecutionChanges(supervisor.get());
            return yield* settleRun(
              runId,
              retainedRun.sessionId ?? sessionId,
              messageId,
              changes,
              context.deadlineMs,
            );
          }
          const { selected, agentSelection, pages, params } = yield* prepared;
          if (
            !(yield* automation.runs.begin({
              runId,
              automationId: definition.id,
              dispatchId,
              messageId,
              notificationPolicy: definition.notificationPolicy,
              agentSelection,
              sessionTitle: definition.name,
              sourceCwd: cwd,
            }))
          )
            return yield* fail("automation_changed");
          const run = yield* automation.runs.get(runId);
          if (!run) return yield* fail("automation_changed");
          if (run.state !== "starting") return run.state;
          const changes = yield* subscribeExecutionChanges(supervisor.get());
          yield* application
            .launch({
              automationExecution: { automationId: definition.id, runId, leaseId, dispatchId },
              messageOrigin: "automation",
              launchId: identity("launch", [definition.id, dispatchId, index]),
              acceptedAt: run.createdAt,
              sessionId,
              projectId: definition.projectId,
              // Only its own work Page is handed to the chat, which moves that Page's Status.
              // Binding links the Pages the run follows or maintains, which stay the person's.
              initialPageIds: run.pageId ? [run.pageId] : [],
              ...(run.pageId ? { workPage: { pageId: run.pageId } } : {}),
              title: definition.name,
              modelSelection: selected,
              interactionMode: "default",
              runInTarget:
                definition.executionEnvironment === "worktree" ? "newWorktree" : "localProject",
              runInEnvironmentPath: definition.localEnvironmentConfigPath,
              ...(cwd === null ? {} : { sourceRoot: cwd }),
              message: {
                messageId,
                text: buildAutomationRunPrompt(
                  definition,
                  instructions,
                  pages,
                  context.scriptRecords,
                ),
              },
            })
            .pipe(Effect.mapError(launchFailure(params)));
          if (!(yield* automation.runs.bindSession({ runId, sessionId })))
            return yield* fail("automation_changed");
          return yield* settleRun(runId, sessionId, messageId, changes, context.deadlineMs);
        }).pipe(
          Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : failStartedRun(runId))),
        );
        if (status === "stopped") return;
      }
    });
    return AutomationExecution.of({
      prepareDefinition,
      automationReadiness,
      withReadiness,
      executeClaimed: (definition, context) =>
        protect("preparation", execute(definition, context).pipe(Effect.scoped)),
      runNow: (input) =>
        protect(
          "admission",
          Effect.gen(function* () {
            const definition = yield* automation.automations.get(input.id);
            if (!definition) return yield* fail("automation_changed");
            const failure =
              definition.mode !== "dry_run" ? yield* automationReadiness(definition) : null;
            // Refusal still has a durable attempt. The scheduler records the same
            // admission failure through the ordinary lease owner.
            const dispatched = yield* automation.automations
              .dispatchNow(definition.id)
              .pipe(
                Effect.mapError((cause) =>
                  failure ? refusal(failure) : fail("unknown", {}, cause, "admission"),
                ),
              );
            if (!dispatched) return yield* fail("automation_changed");
            if (failure) return yield* refusal(failure);
            return dispatched;
          }).pipe(Effect.scoped),
        ),
    });
  }),
);
