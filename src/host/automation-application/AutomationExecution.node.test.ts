import { readAutomationTurnPolicy } from "./AutomationTurnPolicy";
import * as FileSystem from "effect/FileSystem";
import { claudeProfile, antigravityProfile } from "../../shared/agents/profile.test-fixtures";
import path from "node:path";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  withCoreScenario,
  type CoreScenarioContext,
} from "../../../scripts/scenarios/harness/core-scenario-harness";
import { AGENT_CLI_SCENARIO_ID } from "../../../scripts/scenarios/scenarios/agent-cli-workflow";
import type {
  AgentRuntimeLaunch,
  AgentRuntimeMessage,
  AgentRuntimeMessageInput,
} from "../../shared/agent-runtime-api";
import type { Automation } from "../../shared/types";
import type { AutomationRun } from "./AutomationProjection";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSupervisor } from "../../main/agent-runtime/AgentRuntimeSupervisor";
import {
  ProjectWorkspace,
  live as workspaceLive,
} from "../../main/project-application/ProjectWorkspace";
import { AutomationApplication, live as automationLive } from "./AutomationApplication";
import { AutomationExecution, live } from "./AutomationExecution";
import { AutomationRetryError } from "../../main/host-runtime/ClockAutomationPolicy";
import { live as backendRegistryLive } from "../../main/agent-backend/AgentBackendRegistry";
import { ApplicationSettings } from "../../main/settings/ApplicationSettings";
import { readAutomationRunNowFailure } from "../../shared/automation-run-now-error";
import {
  AutomationRunNowError,
  toElectronIpcRendererError,
} from "../../main/platform/electron/electron-ipc-error";
import { CoreSessionAccess } from "../../main/core-runtime/CoreAuthority";
import { CoreModules, live as coreModulesLive } from "../../main/core-runtime/CoreModules";
import { live as routingLive } from "../../main/core-runtime/AutomationRoutingIndex";
import { classifyCoreOperationFailure } from "../../main/core-runtime/CoreRuntimeError";
import { InboxApplication } from "../inbox-application/InboxApplication";
import { createUuidV7 } from "../../shared/uuid-v7";
import { DEFAULT_MODEL_POLICY, setDefaultModel, setModelOn } from "../../shared/model-policy";

const definition: Automation = {
  id: "report",
  automationRevision: 1,
  scope: { kind: "space" },
  ownerMemberId: "member:owner",
  conditionText: "On the clock",
  kind: "cron",
  status: "ACTIVE",
  projectId: "project",
  targetSessionId: null,
  readiness: null,
  notificationPolicy: "when_reported",
  mode: "run",
  runbookPageId: null,
  runbookTitle: null,
  maintainedPageId: null,
  maintainedPageTitle: null,
  heldDecision: null,
  name: "Report",
  prompt: "Build a report",
  trigger: { kind: "clock", rrule: "FREQ=DAILY", timezone: "UTC", nextRunAt: 1 },
  model: "model",
  reasoningEffort: null,
  serviceTier: null,
  backendBinding: { driver: "codex", instanceId: "codex" },
  cwds: ["/workspace"],
  executionEnvironment: "local",
  localEnvironmentConfigPath: null,
  lastRunAt: null,
  createdAt: 1,
  updatedAt: 1,
};
const context = {
  now: 1000,
  reason: "scheduled" as const,
  leaseId: "physical:one",
  dispatchId: "dispatch:one",
  automationRevision: 1,
};
const setup = (
  binding: Automation["backendBinding"] = { driver: "codex", instanceId: "codex" },
  owners?: {
    readonly automation: AutomationApplication["Service"];
    readonly workspace: ProjectWorkspace["Service"];
    readonly core: CoreModules["Service"];
    /** What the Runtime does for a new chat before launch returns: prepare its first Turn. */
    readonly prepareTurn?: (launch: AgentRuntimeLaunch) => Effect.Effect<void, unknown>;
    /** What the Agent does in its Turn, before the Turn's outcome is known. */
    readonly runTurn?: (launch: AgentRuntimeLaunch) => Effect.Effect<void, unknown>;
  },
) => {
  const state = {
    definition: { ...definition, backendBinding: binding },
    failLaunch: false,
    changed: false,
    busy: false,
    denyMessage: false,
    report: null as string | null,
    cancelled: false,
    usageReset: null as string | null,
    failedOutcome: false,
    interruptedOutcome: false,
    reply: "Completed report",
    pendingOutcome: false,
    waitingForInput: false,
    modelPolicy: DEFAULT_MODEL_POLICY,
    instanceEnabled: true,
    instanceAvailable: true,
    agentDefinitionId: binding.driver === "acpRegistry" ? "scripted-agent" : "",
    targetProviderId: binding.instanceId,
    targetArchived: false,
    targetUpdatedAt: "1970-01-01T00:00:00Z",
    missingPages: false,
    dispatches: 0,
  };
  const runs = new Map<string, AutomationRun>();

  const launches: AgentRuntimeLaunch[] = [];
  const physical = new Set<string>();
  const completions: string[] = [];
  const stops: string[] = [];
  const admissions: Array<{ dispatchId?: string }> = [];
  const confirmations: string[] = [];
  const messages: AgentRuntimeMessage[] = [];
  const messageInputs: AgentRuntimeMessageInput[] = [];
  const settings = Layer.succeed(ApplicationSettings, {
    snapshot: () =>
      Effect.succeed({
        modelPolicy: state.modelPolicy,
        agentProfiles:
          binding.driver === "claudeAgent" && state.instanceAvailable
            ? [claudeProfile({ id: binding.instanceId, enabled: state.instanceEnabled })]
            : binding.driver === "antigravity"
              ? [antigravityProfile({ id: binding.instanceId })]
              : [],
        acpAgents: {
          instances:
            binding.driver === "acpRegistry" && state.instanceAvailable
              ? [
                  {
                    id: binding.instanceId,
                    agentDefinitionId: state.agentDefinitionId,
                    enabled: state.instanceEnabled,
                  },
                ]
              : [],
        },
      }),
  } as unknown as ApplicationSettings["Service"]);
  const layer = live.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          stat: () => Effect.succeed({ type: "Directory" } as FileSystem.File.Info),
        }),
        Layer.succeed(InboxApplication, {
          confirmAutomationDecision: (firing: NonNullable<Automation["heldDecision"]>) =>
            Effect.sync(() => {
              confirmations.push(firing.dispatchId);
            }),
        } as unknown as InboxApplication["Service"]),
        Layer.succeed(
          CoreModules,
          owners?.core ??
            ({
              workspace: {
                read: () =>
                  Effect.succeed({
                    value: {
                      kind: "page_chat_window",
                      chats: {
                        items: [
                          {
                            session_id: [...runs.values()].at(-1)?.sessionId,
                            report: state.report
                              ? { outcome: "ready", summary: state.report }
                              : null,
                          },
                        ],
                      },
                    },
                  }),
              },
              library: {
                read: (input: { kind: string; file_kind: string }) =>
                  input.kind === "members"
                    ? Effect.succeed({
                        value: {
                          kind: "members",
                          items: [{ id: definition.ownerMemberId, lifecycle: "active" }],
                        },
                      })
                    : state.missingPages
                      ? Effect.fail(new Error("Page not found"))
                      : Effect.succeed({
                          value: {
                            kind: "page_projection_file",
                            value: {
                              page_key: "OPS-4",
                              metadata: { title_markdown: "Release checklist" },
                              content:
                                input.file_kind === "body_markdown"
                                  ? "Check the last release first."
                                  : "",
                            },
                          },
                        }),
              },
            } as unknown as CoreModules["Service"]),
        ),
        backendRegistryLive.pipe(Layer.provideMerge(settings)),
        Layer.succeed(
          AutomationApplication,
          owners?.automation ??
            ({
              automations: {
                getForExecution: () =>
                  Effect.succeed(
                    state.changed
                      ? { ...state.definition, automationRevision: 2, prompt: "A later action" }
                      : state.definition,
                  ),
                get: () => Effect.succeed(state.definition),
                dispatchNow: () =>
                  Effect.sync(() => {
                    state.dispatches++;
                    return { dispatchId: "dispatch:one" };
                  }),
              },
              runs: {
                begin: (input: {
                  runId: string;
                  dispatchId?: string;
                  automationId: string;
                  messageId: string;
                  notificationPolicy: AutomationRun["notificationPolicy"];
                  sessionTitle: string;
                  sourceCwd: string | null;
                  agentSelection?: AutomationRun["agentSelection"];
                }) =>
                  Effect.sync(() => {
                    admissions.push(input);
                    const previous = runs.get(input.runId);
                    if (previous) {
                      if (previous.sessionId === null && previous.state === "failed")
                        runs.set(input.runId, {
                          ...previous,
                          state: "starting",
                        });
                      return true;
                    }

                    runs.set(input.runId, {
                      notificationPolicy: input.notificationPolicy,
                      runId: input.runId,
                      sessionId: null,
                      pageId: state.report ? "run-page" : null,
                      maintainedPageId: null,
                      agentSelection: input.agentSelection ?? null,
                      sessionTitle: input.sessionTitle,
                      automationId: input.automationId,
                      state: "starting",
                      sourceCwd: input.sourceCwd,
                      readAt: null,
                      summary: null,
                      settledAt: null,
                      createdAt: 50,
                    });
                    return true;
                  }),
                get: (id: string) => Effect.succeed(runs.get(id) ?? null),
                bindSession: ({ runId, sessionId }: { runId: string; sessionId: string }) =>
                  Effect.sync(() => {
                    runs.set(runId, { ...runs.get(runId)!, sessionId, state: "running" });
                    return true;
                  }),
                settle: (
                  runId: string,
                  state: AutomationRun["state"],
                  summary: string | null = null,
                ) =>
                  Effect.sync(() => {
                    const run = runs.get(runId);
                    if (!run) return false;
                    runs.set(runId, {
                      ...run,
                      state,
                      summary,
                      settledAt: 100,
                      readAt: state === "reported" ? null : 100,
                    });
                    if (state === "quiet" || state === "reported") completions.push(runId);
                    return true;
                  }),
              },
            } as unknown as AutomationApplication["Service"]),
        ),
        Layer.succeed(AgentRuntimeApplication, {
          catalog: () =>
            Effect.succeed([
              {
                instanceId: binding.instanceId,
                driver: binding.driver,
                displayName: "Research",
                enabled: true,
                installed: true,
                status: "ready",
                auth: { status: "authenticated" },
                models: [
                  { slug: "model", name: "Research Pro", capabilities: { optionDescriptors: [] } },
                  {
                    slug: "gemini",
                    capabilities: {
                      optionDescriptors: [
                        {
                          id: "thinking_level",
                          type: "select",
                          role: "reasoning",
                          options: [{ id: "high" }],
                        },
                      ],
                    },
                  },
                  {
                    slug: "reviewed-model",
                    capabilities: {
                      optionDescriptors: [
                        { id: "effort", type: "select", options: [{ id: "high" }] },
                        { id: "serviceTier", type: "select", options: [{ id: "fast" }] },
                      ],
                    },
                  },
                  {
                    slug: "priority-model",
                    capabilities: {
                      optionDescriptors: [
                        {
                          id: "serviceTier",
                          type: "select",
                          options: [{ id: "default" }, { id: "priority" }],
                        },
                      ],
                    },
                  },
                ],
              },
              {
                instanceId: "other",
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                auth: { status: "authenticated" },
                models: [{ slug: "model", capabilities: { optionDescriptors: [] } }],
              },
            ]),
          inspect: () =>
            Effect.succeed({
              thread: {
                providerInstanceId: state.targetProviderId,
                providerDriver: binding.driver,
                archivedAt: null,
                updatedAt: state.targetUpdatedAt,
                activeRunId:
                  state.waitingForInput && physical.size
                    ? `engine:${[...physical].at(-1)}`
                    : state.busy
                      ? "other-run"
                      : null,
                pendingRuntimeRequest: state.waitingForInput ? { kind: "user_input" } : null,
              },
            }),
          queueMessage: (input: AgentRuntimeMessageInput) =>
            Effect.gen(function* () {
              const { message } = input;
              messageInputs.push(input);
              if (state.denyMessage)
                return yield* Effect.fail(new Error("Read-only Turn cannot dispatch"));
              messages.push(message);
              physical.add(message.messageId);
              return { sequence: 1 };
            }),
          launch: (input: AgentRuntimeLaunch) =>
            Effect.gen(function* () {
              launches.push(input);
              if (state.failLaunch)
                return yield* Effect.fail(new Error("Admission refused before native execution"));
              if (owners?.prepareTurn) yield* owners.prepareTurn(input);
              physical.add(input.message.messageId);
              return {
                sessionId: input.sessionId,
                projectId: input.projectId,
                threadId: "engine-root",
              };
            }),
          runOutcome: ({ messageId }: { messageId: string }) =>
            Effect.gen(function* () {
              const launch = launches.find((input) => input.message.messageId === messageId);
              if (launch && owners?.runTurn) yield* owners.runTurn(launch);
              return physical.has(messageId)
                ? {
                    runId: `engine:${messageId}`,
                    failureMessage: state.failedOutcome ? "Execution failed" : undefined,
                    status: state.cancelled
                      ? "cancelled"
                      : state.pendingOutcome
                        ? "running"
                        : state.failedOutcome
                          ? "failed"
                          : state.interruptedOutcome
                            ? "interrupted"
                            : "completed",
                    completedAt: "2026-10-14T00:00:00Z",
                    finalAssistantItemId: "result",
                  }
                : null;
            }),
          read: () =>
            Effect.succeed({
              snapshot: {
                projection: {
                  thread: { providerInstanceId: binding.instanceId },
                  visibleTurnItems: state.usageReset
                    ? [
                        {
                          item: {
                            type: "error",
                            runId: `engine:${[...physical].at(-1)}`,
                            failure: {
                              class: "usage_limit",
                              code: null,
                              resetAt: state.usageReset,
                            },
                          },
                        },
                      ]
                    : [],
                },
              },
            }),
          item: () =>
            Effect.succeed({ type: "assistant_message", id: "result", text: state.reply }),
          stop: ({ runId }: { runId: string }) =>
            Effect.sync(() => {
              stops.push(runId);
              return { stopped: true };
            }),
        } as unknown as AgentRuntimeApplication["Service"]),
        Layer.succeed(AgentRuntimeSupervisor, {
          get: () =>
            Effect.succeed({
              liveness: Stream.make("ready" as const),
              subscribeExecutionNotifications: Effect.succeed(Stream.never),
              terminated: Effect.never,
            }),
        } as unknown as AgentRuntimeSupervisor["Service"]),
        Layer.succeed(
          ProjectWorkspace,
          owners?.workspace ??
            ({
              getProject: () =>
                Effect.succeed({
                  name: "Project",
                  lifecycle: "active",
                  sources: [{ kind: "directory", path: "/workspace" }],
                }),
              getProjectSession: () =>
                Effect.succeed({
                  id: "heartbeat-session",
                  projectId: "project",
                  archived: state.targetArchived,
                  executionRef: { runtimeId: "runtime", threadId: "root" },
                }),
            } as unknown as ProjectWorkspace["Service"]),
        ),
      ),
    ),
  );
  return {
    state,
    runs,
    launches,
    physical,
    completions,
    stops,
    messages,
    messageInputs,
    admissions,
    confirmations,
    layer,
  };
};

const admission = {
  pageId: "inbox-message",
  prompt: "Only run the reviewed instructions.",
  admittedAt: 100,
  agent: {
    instanceId: "codex",
    model: "reviewed-model",
    reasoningEffort: "high",
    serviceTier: "fast",
  },
};

it.effect.each(["cron", "heartbeat"] as const)(
  "%s admission freezes instructions and selection, reads its standing Pages, and retains its dispatch",
  (kind) => {
    const fixture = setup();
    fixture.state.definition = {
      ...fixture.state.definition,
      kind,
      runbookPageId: "runbook",
      maintainedPageId: "brief",
      mode: "ask_first",
      ...(kind === "heartbeat"
        ? { targetSessionId: "heartbeat-session", projectId: null, cwds: [] }
        : {}),
    };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.executeClaimed(fixture.state.definition, { ...context, admission });
      const attempt =
        kind === "cron"
          ? fixture.launches[0]!.automationExecution
          : fixture.messageInputs[0]!.automationExecution;
      assert.equal(attempt?.automationId, definition.id);
      const submitted = kind === "cron" ? fixture.launches[0]!.message : fixture.messages[0]!;
      const selection =
        kind === "cron" ? fixture.launches[0]!.modelSelection : fixture.messages[0]!.modelSelection;
      assert.include(submitted.text, admission.prompt);
      assert.notInclude(submitted.text, definition.prompt);
      assert.include(submitted.text, "Runbook: Release checklist (OPS-4)");
      assert.include(submitted.text, "Check the last release first.");
      assert.include(submitted.text, "You may update this runbook Page");
      assert.include(submitted.text, "Page to keep up to date: Release checklist (OPS-4)");
      assert.deepEqual(selection, {
        instanceId: "codex",
        model: "reviewed-model",
        options: [
          { id: "effort", value: "high" },
          { id: "serviceTier", value: "fast" },
        ],
      });
      assert.equal(fixture.admissions[0]?.dispatchId, context.dispatchId);
      if (kind === "cron")
        // A handed off Page moves to In progress, so the Pages it only follows or maintains stay out.
        assert.deepEqual(fixture.launches[0]?.initialPageIds, []);
      assert.equal([...fixture.runs.values()][0]?.state, "quiet");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("a disabled explicit model refuses save and Run now and prevents any work Page", () => {
  const fixture = setup();
  const definition = fixture.state.definition;
  fixture.state.modelPolicy = setModelOn(
    DEFAULT_MODEL_POLICY,
    definition.backendBinding,
    "model",
    false,
  );
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    const failure = yield* execution.automationReadiness(definition);
    const listed = yield* execution.withReadiness([definition]);
    assert.deepEqual(listed[0]?.readiness, failure);
    assert.deepEqual(failure, {
      stage: "admission",
      code: "model_off",
      params: { model: "Research Pro", agent: "Research" },
      detail: null,
    });
    const save = yield* Effect.flip(execution.prepareDefinition(definition));
    assert.deepEqual(save.failure, failure);
    assert.equal(
      toElectronIpcRendererError(save).message,
      "Research Pro is off in Settings → Agents",
    );
    const refused = yield* Effect.flip(execution.runNow({ id: definition.id }));
    assert.deepEqual(refused.failure, failure);
    const rejection = toElectronIpcRendererError(
      new AutomationRunNowError(refused.message, refused.failure),
    );
    assert.deepEqual(
      readAutomationRunNowFailure(new Error("Error invoking remote method: " + rejection.message)),
      failure,
    );
    assert.equal(fixture.state.dispatches, 1);
    assert.deepEqual(
      (yield* Effect.flip(execution.executeClaimed(definition, context))).failure,
      failure,
    );
    assert.equal(fixture.runs.size, 0);
    assert.equal(fixture.launches.length, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("unavailable overrides and missing standing Pages fail before launching", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    for (const [agent, reason] of [
      [{ ...admission.agent, instanceId: "removed" }, /isn’t available/],
      [{ ...admission.agent, model: "retired" }, /no longer offers retired/],
    ] as const) {
      assert.match(
        yield* refusal(
          execution.executeClaimed(fixture.state.definition, {
            ...context,
            admission: { ...admission, agent },
          }),
        ),
        reason,
      );
    }
    fixture.state.missingPages = true;
    for (const [pages, reason] of [
      [{ runbookPageId: "deleted-page" }, /runbook was deleted/],
      [{ maintainedPageId: "deleted-page" }, /Page it keeps up to date was deleted/],
    ] as const) {
      assert.match(
        yield* refusal(
          execution.executeClaimed({ ...fixture.state.definition, ...pages }, context),
        ),
        reason,
      );
    }
    assert.equal(fixture.launches.length, 0);
    assert.equal(fixture.runs.size, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("an override's effort the model does not offer runs at the model's own", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.executeClaimed(fixture.state.definition, {
      ...context,
      admission: { ...admission, agent: { ...admission.agent, reasoningEffort: "max" } },
    });
    assert.deepEqual(fixture.launches[0]?.modelSelection.options, [
      { id: "serviceTier", value: "fast" },
    ]);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("a Heartbeat's reviewed override must retain its chat's Agent instance", () => {
  const fixture = setup();
  fixture.state.definition = {
    ...fixture.state.definition,
    kind: "heartbeat",
    targetSessionId: "heartbeat-session",
  };
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    assert.match(
      yield* refusal(
        execution.executeClaimed(fixture.state.definition, {
          ...context,
          admission: {
            ...admission,
            agent: {
              instanceId: "other",
              model: "model",
              reasoningEffort: null,
              serviceTier: null,
            },
          },
        }),
      ),
      /heartbeat runs on its chat’s Agent/,
    );
    assert.equal(fixture.messages.length, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "Run now uses durable admission for a waiting decision without executing directly",
  () => {
    const fixture = setup();
    fixture.state.definition.heldDecision = {
      dispatchId: "held-dispatch",
      pageId: "message",
      inboxProjectId: null,
      firstScheduledFor: 1,
      lastScheduledFor: 2,
      missedCount: 1,
    };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.runNow({ id: definition.id });
      assert.deepEqual(fixture.confirmations, []);
      assert.equal(fixture.state.dispatches, 1);
      assert.equal(fixture.launches.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);
/** The message a refused create, save or Run now shows in its toast. */
const refusal = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => toElectronIpcRendererError(error).message),
  );
it.effect.each([
  { driver: "codex" as const, instanceId: "codex" },
  { driver: "claudeAgent" as const, instanceId: "named" },
  { driver: "acpRegistry" as const, instanceId: "personal" },
  { driver: "acpRegistry" as const, instanceId: "work" },
])(
  "$driver: scheduled execution binds a product Session and observes its exact submitted message",
  (binding) => {
    const fixture = setup(binding);
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.executeClaimed(fixture.state.definition, context);
      assert.equal(fixture.launches.length, 1);
      const launch = fixture.launches[0]!;
      const run = [...fixture.runs.values()][0]!;
      assert.equal(run.sessionId, launch.sessionId);
      assert.equal(launch.modelSelection.instanceId, binding.instanceId);
      assert.include(
        launch.message.text,
        [
          "Automation: Report",
          "Automation ID: report",
          "Last run: never",
          "",
          "Build a report",
        ].join("\n"),
      );
      assert.equal(launch.acceptedAt, 50);
      assert.equal(run.state, "quiet");
      assert.equal(run.summary, "Completed report");
      assert.equal(fixture.physical.size, 1);
      assert.equal(fixture.stops.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect.each([true, false])(
  "a saved Nodex automation requires an exact person-selected model (%s)",
  (explicit) => {
    const instanceId = "nodex_claude_00000000000000000000000000000000";
    const fixture = setup({ driver: "claudeAgent", instanceId: instanceId });
    // A managed instance is not a native Claude configuration.
    fixture.state.instanceAvailable = false;
    if (!explicit) fixture.state.definition = { ...fixture.state.definition, model: null };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const outcome = yield* execution
        .executeClaimed(fixture.state.definition, context)
        .pipe(Effect.result);
      assert.equal(outcome._tag, explicit ? "Success" : "Failure");
      assert.equal(fixture.launches.length, explicit ? 1 : 0);
      if (explicit)
        assert.deepInclude(fixture.launches[0]?.modelSelection, { instanceId, model: "model" });
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect.each([
  ["cron", "when_reported", null, "quiet"],
  ["cron", "when_reported", "Found two issues", "reported"],
  ["cron", "every_run", null, "reported"],
  ["heartbeat", "when_reported", "NOTIFY", "reported"],
  ["heartbeat", "when_reported", "DONT_NOTIFY", "quiet"],
  ["heartbeat", "every_run", "DONT_NOTIFY", "reported"],
] as const)("settles %j", ([kind, notificationPolicy, report, expected]) => {
  const fixture = setup();
  fixture.state.definition = {
    ...fixture.state.definition,
    kind,
    notificationPolicy,
    targetSessionId: kind === "heartbeat" ? "heartbeat-session" : null,
  };
  if (kind === "heartbeat")
    fixture.state.reply = `<heartbeat><decision>${report}</decision><message>Summary</message></heartbeat>`;
  else fixture.state.report = report;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.executeClaimed(fixture.state.definition, {
      ...context,
      admission: { ...admission, agent: null },
    });
    const run = [...fixture.runs.values()][0]!;
    assert.equal(run.state, expected);
    assert.equal(run.readAt === null, expected === "reported");
    if (kind === "cron") assert.equal(run.summary, report ?? fixture.state.reply);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("a cancelled Turn stops without failing its lease", () => {
  const fixture = setup();
  fixture.state.cancelled = true;
  return Effect.gen(function* () {
    yield* (yield* AutomationExecution).executeClaimed(fixture.state.definition, context);
    assert.equal([...fixture.runs.values()][0]?.state, "stopped");
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("a usage limit retains the provider reset and the exact Turn's failure", () => {
  const fixture = setup();
  fixture.state.failedOutcome = true;
  fixture.state.usageReset = "2026-11-01T01:00:00Z";
  return Effect.gen(function* () {
    const error = yield* Effect.flip(
      (yield* AutomationExecution).executeClaimed(fixture.state.definition, context),
    );
    assert.deepEqual(error.failure, {
      stage: "running",
      code: "usage_limited",
      params: { agent: "Research", resetAt: String(Date.parse("2026-11-01T01:00:00Z")) },
      detail: "Execution failed",
    });
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "heartbeat physical lease retry observes its original message despite later busy or disabled state",
  () => {
    const fixture = setup();
    fixture.state.definition = {
      ...fixture.state.definition,
      kind: "heartbeat",
      projectId: null,
      targetSessionId: "heartbeat-session",
      cwds: [],
    };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const heartbeat = {
        ...context,
        now: 1_000_000_000,
        heartbeat: {
          automationsEnabled: true,
          rendererState: {
            rendererClientId: "renderer",
            isEligible: true,
            reason: null,
            updatedAtMs: 1000,
          },
          collaborationMode: null,
        },
      };
      yield* execution.executeClaimed(fixture.state.definition, heartbeat);
      fixture.state.busy = true;
      yield* execution.executeClaimed(fixture.state.definition, {
        ...heartbeat,
        now: 9000,
        leaseId: "physical:replacement",
        heartbeat: { ...heartbeat.heartbeat, automationsEnabled: false },
      });
      assert.equal(fixture.messages.length, 1);
      assert.equal(fixture.physical.size, 1);
      assert.equal(fixture.launches.length, 0);
      assert.equal(fixture.runs.size, 1);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "an interval heartbeat beats at every due time, however recently its chat changed",
  () => {
    const dueAt = Date.parse("2026-11-10T12:49:00Z");
    const fixture = setup();
    // The previous beat settled seconds after its minute and the chat's record changed since.
    fixture.state.definition = {
      ...fixture.state.definition,
      kind: "heartbeat",
      projectId: null,
      targetSessionId: "heartbeat-session",
      cwds: [],
      trigger: {
        kind: "clock",
        rrule: "FREQ=HOURLY;INTERVAL=1",
        timezone: "UTC",
        nextRunAt: dueAt,
      },
      lastRunAt: Date.parse("2026-11-10T11:49:36Z"),
    };
    fixture.state.targetUpdatedAt = "2026-11-10T12:19:36Z";
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.executeClaimed(fixture.state.definition, {
        ...context,
        now: dueAt,
        heartbeat: {
          automationsEnabled: true,
          rendererState: {
            rendererClientId: "renderer",
            isEligible: true,
            reason: null,
            updatedAtMs: dueAt,
          },
          collaborationMode: null,
        },
      });
      assert.equal(fixture.messages.length, 1);
      assert.equal(fixture.runs.size, 1);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("heartbeats that share a chat take turns instead of queueing behind each other", () => {
  const fixture = setup();
  const morning = {
    ...fixture.state.definition,
    kind: "heartbeat" as const,
    projectId: null,
    targetSessionId: "daily",
    cwds: [],
  };
  const evening = { ...morning, id: "evening", name: "Evening review" };
  const beat = (dispatchId: string) => ({
    ...context,
    dispatchId,
    leaseId: `physical:${dispatchId}`,
    now: 1_000_000_000,
    heartbeat: {
      automationsEnabled: true,
      rendererState: {
        rendererClientId: "renderer",
        isEligible: true,
        reason: null,
        updatedAtMs: 1000,
      },
      collaborationMode: null,
    },
  });
  fixture.state.pendingOutcome = true;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    // The chat's record has not caught up with the first beat's Turn when the second arrives.
    const running = yield* execution
      .executeClaimed(morning, beat("morning"))
      .pipe(Effect.exit, Effect.forkChild);
    yield* TestClock.adjust(0);
    assert.equal(fixture.messages.length, 1);
    const waiting = yield* Effect.flip(execution.executeClaimed(evening, beat("evening")));
    assert.instanceOf(waiting.cause, AutomationRetryError);
    assert.equal(waiting.cause.reasonCode, "heartbeat_held");
    // It tries again soon, not on the minute when a heartbeat on the same cadence beats again.
    assert.equal(waiting.cause.retryDelayMs, 15_000);
    assert.equal(fixture.messages.length, 1);

    yield* Fiber.interrupt(running);
    // A chat still looks busy for a moment after a beat settles.
    fixture.state.busy = true;
    const settling = yield* Effect.flip(execution.executeClaimed(evening, beat("evening")));
    assert.instanceOf(settling.cause, AutomationRetryError);
    assert.equal(settling.cause.retryDelayMs, 15_000);
    // A person's long Turn keeps the ordinary wait.
    yield* TestClock.adjust("20 seconds");
    const person = yield* Effect.flip(execution.executeClaimed(evening, beat("evening")));
    assert.instanceOf(person.cause, AutomationRetryError);
    assert.equal(person.cause.retryDelayMs, 60_000);

    fixture.state.busy = false;
    fixture.state.pendingOutcome = false;
    yield* execution.executeClaimed(evening, beat("evening"));
    assert.equal(fixture.messages.length, 2);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("heartbeat eligibility and current read-only authority refuse a fresh execution", () => {
  const fixture = setup();
  fixture.state.definition = {
    ...fixture.state.definition,
    kind: "heartbeat",
    projectId: null,
    targetSessionId: "heartbeat-session",
    cwds: [],
  };
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    const heartbeat = {
      ...context,
      now: 1_000_000_000,
      heartbeat: {
        automationsEnabled: true,
        rendererState: {
          rendererClientId: "renderer",
          isEligible: true,
          reason: null,
          updatedAtMs: 1000,
        },
        collaborationMode: null,
      },
    };
    fixture.state.busy = true;
    assert.equal(
      (yield* execution.executeClaimed(fixture.state.definition, heartbeat).pipe(Effect.result))
        ._tag,
      "Failure",
    );
    fixture.state.busy = false;
    fixture.state.denyMessage = true;
    assert.equal(
      (yield* execution.executeClaimed(fixture.state.definition, heartbeat).pipe(Effect.result))
        ._tag,
      "Failure",
    );
    assert.equal(fixture.messages.length, 0);
    assert.equal(fixture.physical.size, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("a failed native Turn retains its message and settles the Run as failed", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    fixture.state.failedOutcome = true;
    const { failure } = yield* Effect.flip(
      execution.executeClaimed(fixture.state.definition, context),
    );
    assert.deepEqual(failure, {
      code: "turn_failed",
      stage: "running",
      params: {},
      detail: "Execution failed",
    });
    assert.equal(fixture.completions.length, 0);
    assert.equal([...fixture.runs.values()][0]!.state, "failed");
  }).pipe(Effect.provide(fixture.layer));
});
it.effect(
  "physical lease retry and restart reuse durable Run, Session, message and accepted time",
  () => {
    const fixture = setup();
    fixture.state.failLaunch = true;
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      assert.equal(
        (yield* execution.executeClaimed(fixture.state.definition, context).pipe(Effect.result))
          ._tag,
        "Failure",
      );
      assert.equal(fixture.physical.size, 0);
      assert.equal([...fixture.runs.values()][0]!.sessionId, null);
      fixture.state.failLaunch = false;
      yield* execution.executeClaimed(fixture.state.definition, {
        ...context,
        now: 5000,
        leaseId: "physical:replacement",
      });
      yield* execution.executeClaimed(fixture.state.definition, {
        ...context,
        now: 9000,
        leaseId: "physical:third",
      });
      assert.equal(fixture.launches.length, 2);
      const { automationExecution: originalAttempt, ...originalLaunch } = fixture.launches[0]!;
      const { automationExecution: retriedAttempt, ...retriedLaunch } = fixture.launches[1]!;
      assert.deepEqual(retriedLaunch, originalLaunch);
      assert.equal(retriedAttempt?.dispatchId, originalAttempt?.dispatchId);
      assert.notEqual(retriedAttempt?.leaseId, originalAttempt?.leaseId);
      assert.equal(fixture.physical.size, 1);
      assert.equal(fixture.completions.length, 1);
      assert.equal(fixture.runs.size, 1);
    }).pipe(Effect.provide(fixture.layer));
  },
);
it.effect(
  "mismatched frozen revision and missing logical dispatch identity admit no execution or Run record",
  () => {
    const fixture = setup();
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      assert.equal(
        (yield* execution
          .executeClaimed(fixture.state.definition, { ...context, automationRevision: 2 })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        (yield* execution
          .executeClaimed(fixture.state.definition, {
            now: 1,
            reason: "scheduled",
            leaseId: "physical",
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(fixture.runs.size, 0);
      assert.equal(fixture.physical.size, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);
it.effect.each(["cron", "heartbeat"] as const)(
  "%s reconciles a migrated bound dispatch without executing the retained newer configuration",
  (kind) => {
    const fixture = setup();
    fixture.state.definition = {
      ...fixture.state.definition,
      kind,
      ...(kind === "heartbeat"
        ? { targetSessionId: "heartbeat-session", projectId: null, cwds: [] }
        : {}),
    };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.executeClaimed(fixture.state.definition, { ...context, admission });
      const admitted = fixture.admissions.length;
      const submissions = fixture.launches.length + fixture.messages.length;
      fixture.state.instanceEnabled = false;
      yield* execution.executeClaimed(
        {
          ...fixture.state.definition,
          automationRevision: 2,
          prompt: "A different action",
          mode: "dry_run",
        },
        { ...context, automationRevision: 1 },
      );
      assert.equal(fixture.admissions.length, admitted);
      assert.equal(fixture.launches.length + fixture.messages.length, submissions);
      assert.equal(fixture.stops.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

const acpBinding = { driver: "acpRegistry", instanceId: "personal" } as const;
it.effect(
  "ACP scheduling rejects disabled and removed instances before a Run or Session is admitted",
  () => {
    const fixture = setup(acpBinding);
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.prepareDefinition(fixture.state.definition);
      fixture.state.instanceEnabled = false;
      assert.equal(
        (yield* execution.prepareDefinition(fixture.state.definition).pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        (yield* execution.executeClaimed(fixture.state.definition, context).pipe(Effect.result))
          ._tag,
        "Failure",
      );
      fixture.state.instanceEnabled = true;
      fixture.state.instanceAvailable = false;
      assert.equal(
        (yield* execution.executeClaimed(fixture.state.definition, context).pipe(Effect.result))
          ._tag,
        "Failure",
      );
      assert.equal(fixture.launches.length, 0);
      assert.equal(fixture.runs.size, 0);
      assert.equal(fixture.physical.size, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("runs a Fast task on the id its model's catalog gives the tier", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    fixture.state.definition = {
      ...fixture.state.definition,
      model: "priority-model",
      serviceTier: "fast",
    };
    yield* execution.executeClaimed(fixture.state.definition, context);
    assert.deepEqual(fixture.launches[0]!.modelSelection.options, [
      { id: "serviceTier", value: "priority" },
    ]);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect.each([true, false])(
  "a task saved without a model resolves the latest default when it runs (choice on: %s)",
  (choiceOn) => {
    const fixture = setup(acpBinding);
    const { model: _model, ...floating } = fixture.state.definition;
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const prepared = yield* execution.prepareDefinition(
        { ...floating, model: null },
        fixture.state.definition,
      );
      assert.isNull(prepared.model);
      const chosen = setDefaultModel(DEFAULT_MODEL_POLICY, acpBinding, "reviewed-model");
      fixture.state.modelPolicy = setModelOn(chosen, acpBinding, "reviewed-model", choiceOn);
      fixture.state.definition = prepared;
      yield* execution.executeClaimed(fixture.state.definition, context);
      assert.equal(
        fixture.launches[0]?.modelSelection.model,
        choiceOn ? "reviewed-model" : "model",
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("an event trigger saved without a model keeps today's default", () => {
  const fixture = setup(acpBinding);
  const { model: _model, ...floating } = fixture.state.definition;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    fixture.state.modelPolicy = setDefaultModel(DEFAULT_MODEL_POLICY, acpBinding, "reviewed-model");
    const prepared = yield* execution.prepareDefinition({
      ...floating,
      model: null,
      trigger: {
        kind: "event",
        filter: {
          sourceId: null,
          repositories: [],
          events: [],
          labels: [],
          actorClass: "any",
        },
      },
    });
    assert.equal(prepared.model, "reviewed-model");
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("runs an Antigravity Automation with its selected thinking level", () => {
  const binding = { driver: "antigravity", instanceId: "work" } as const;
  const fixture = setup(binding);
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    fixture.state.definition = {
      ...fixture.state.definition,
      model: "gemini",
      reasoningEffort: "high",
    };
    yield* execution.executeClaimed(fixture.state.definition, context);
    assert.deepEqual(fixture.launches[0]!.modelSelection, {
      instanceId: binding.instanceId!,
      model: "gemini",
      options: [{ id: "thinking_level", value: "high" }],
    });
    assert.equal([...fixture.runs.values()][0]?.agentSelection?.effort, "high");
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("can clear a saved speed that its model no longer offers", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    const current = {
      ...fixture.state.definition,
      model: "priority-model",
      serviceTier: "ultrafast",
    };
    const { serviceTier: _speed, ...next } = current;
    assert.equal(
      yield* refusal(execution.prepareDefinition(next, current)),
      "Research no longer offers priority-model",
    );
    const cleared = yield* execution.prepareDefinition({ ...next, serviceTier: null }, current);
    assert.isNull(cleared.serviceTier);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "refusals tell the user what to change, as the scheduled-task toast receives them",
  () => {
    const fixture = setup(acpBinding);
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const definition = fixture.state.definition;
      assert.equal(
        yield* refusal(execution.prepareDefinition({ ...definition, model: "retired" })),
        "Research no longer offers retired",
      );
      assert.equal(
        yield* refusal(execution.prepareDefinition({ ...definition, reasoningEffort: "high" })),
        "Research no longer offers Research Pro",
      );
      fixture.state.instanceEnabled = false;
      assert.equal(
        yield* refusal(execution.prepareDefinition(definition)),
        "Research isn’t available",
      );
      fixture.state.instanceEnabled = true;
      fixture.state.instanceAvailable = false;
      assert.equal(
        yield* refusal(execution.prepareDefinition(definition)),
        "Research isn’t available",
      );
      fixture.state.instanceAvailable = true;
      fixture.state.failedOutcome = true;
      assert.equal(
        yield* refusal(execution.executeClaimed(definition, context)),
        "The run ended with an error",
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("ACP Heartbeats use one Session and refuse a replaced instance or archived chat", () => {
  const fixture = setup(acpBinding);
  fixture.state.definition = {
    ...fixture.state.definition,
    kind: "heartbeat",
    projectId: null,
    targetSessionId: "heartbeat-session",
    cwds: [],
  };
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.prepareDefinition(fixture.state.definition);
    yield* execution.executeClaimed(fixture.state.definition, {
      ...context,
      now: 1_000_000_000,
      heartbeat: {
        automationsEnabled: true,
        rendererState: {
          rendererClientId: "renderer",
          isEligible: true,
          reason: null,
          updatedAtMs: 1000,
        },
        collaborationMode: null,
      },
    });
    assert.equal(fixture.launches.length, 0);
    assert.equal(fixture.messages[0]?.modelSelection?.instanceId, acpBinding.instanceId);
    fixture.state.targetProviderId = "acp_work";
    assert.equal(
      (yield* execution.prepareDefinition(fixture.state.definition).pipe(Effect.result))._tag,
      "Failure",
    );
    assert.equal(
      yield* refusal(
        execution.executeClaimed(fixture.state.definition, { ...context, dispatchId: "next" }),
      ),
      "A heartbeat runs on its chat’s Agent, Agent",
    );
    fixture.state.targetProviderId = acpBinding.instanceId;
    fixture.state.targetArchived = true;
    assert.equal(
      yield* refusal(
        execution.executeClaimed(fixture.state.definition, { ...context, dispatchId: "after" }),
      ),
      "The chat it continues is archived or deleted",
    );
    assert.equal(fixture.messages.length, 1);
  }).pipe(Effect.provide(fixture.layer));
});

class AutomationScenarioError extends Data.TaggedError("AutomationScenarioError")<{
  readonly cause: unknown;
}> {}

const acquireScenario = Effect.acquireRelease(
  Effect.callback<
    {
      client: CoreScenarioContext["client"];
      manifest: CoreScenarioContext["manifest"];
      release: () => void;
      completed: Promise<void>;
    },
    AutomationScenarioError
  >((resume) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const completed = withCoreScenario(
      { scenarioId: AGENT_CLI_SCENARIO_ID },
      ({ client, manifest }) => {
        resume(Effect.succeed({ client, manifest, release, completed }));
        return released;
      },
    );
    void completed.catch((cause) => resume(Effect.fail(new AutomationScenarioError({ cause }))));
  }),
  ({ release, completed }) =>
    Effect.promise(() => {
      release();
      return completed;
    }),
);

/** Main's Core, Workspace and Automation owners over one real Core scenario. */
const acquireRealOwners = Effect.gen(function* () {
  const scenario = yield* acquireScenario;
  const { client } = scenario;
  const coreLayer = coreModulesLive.pipe(
    Layer.provide(
      Layer.succeed(CoreSessionAccess, {
        handshake: Effect.die("Unused handshake"),
        use: (operation, run, options) =>
          Effect.tryPromise({
            try: (signal) =>
              run(options?.projectId ? client.forProject(options.projectId) : client, signal),
            catch: (cause) => classifyCoreOperationFailure(operation, cause),
          }),
      }),
    ),
  );
  const ownersLayer = Layer.mergeAll(
    coreLayer,
    workspaceLive.pipe(Layer.provide(coreLayer)),
    automationLive.pipe(Layer.provide(routingLive), Layer.provide(coreLayer)),
  );
  const owners = yield* Layer.buildWithScope(ownersLayer, yield* Scope.Scope);
  return {
    ...scenario,
    core: Context.get(owners, CoreModules),
    workspace: Context.get(owners, ProjectWorkspace),
    automation: Context.get(owners, AutomationApplication),
  };
});

it.effect.each(["project", "projectless"] as const)(
  "%s Heartbeat creation and updates inherit the target Session through Main and real Core",
  (placement) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { manifest, core, workspace, automation } = yield* acquireRealOwners;
        const fixture = setup(acpBinding, { workspace, automation, core });
        const sessionId = createUuidV7();
        const projectId = placement === "project" ? manifest.projectId : null;
        yield* core.workspace.apply({
          operationId: createUuidV7(),
          intent: {
            kind: "create_agent_runtime_session",
            session_id: sessionId,
            project_id: projectId,
            runtime_id: "runtime",
            runtime_thread_id: "heartbeat-root",
            launch_request_id: createUuidV7(),
            title: "Heartbeat target",
            initial_page_ids: [],
          },
        });
        yield* Effect.gen(function* () {
          const execution = yield* AutomationExecution;
          const input = {
            kind: "heartbeat" as const,
            name: "Follow up",
            prompt: "Continue the conversation",
            trigger: { kind: "clock" as const, rrule: "FREQ=HOURLY;INTERVAL=1" },
            targetSessionId: sessionId,
            backendBinding: acpBinding,
            model: "model",
          };
          // Exercise the same prepare → canonical commit chain as the IPC owner.
          const created = yield* execution
            .prepareDefinition(input)
            .pipe(Effect.flatMap(automation.automations.create));
          assert.equal(created.projectId, null);
          assert.equal(created.targetSessionId, sessionId);
          assert.deepStrictEqual(created.backendBinding, acpBinding);
          assert.deepStrictEqual(created.cwds, []);

          for (const projectId of [undefined, null]) {
            const current = yield* automation.automations.get(created.id);
            const updated = yield* execution
              .prepareDefinition(
                {
                  ...input,
                  id: created.id,
                  status: "ACTIVE",
                  projectId,
                  prompt: "Check again",
                },
                current,
              )
              .pipe(Effect.flatMap(automation.automations.update));
            assert.equal(updated?.projectId, null);
            assert.equal(updated?.targetSessionId, sessionId);
            assert.equal(updated?.prompt, "Check again");
            assert.deepStrictEqual(updated?.backendBinding, acpBinding);
          }

          // Main never strips an override to make an invalid definition appear valid.
          for (const override of [
            { projectId: manifest.projectId },
            { cwds: [path.resolve("/workspace")] },
            { localEnvironmentConfigPath: path.resolve("/workspace/environment.toml") },
          ]) {
            const expected =
              "projectId" in override
                ? "Heartbeat execution context belongs to its target Session"
                : "Heartbeat Automation cannot own cron execution paths";
            assert.equal(
              yield* refusal(
                execution
                  .prepareDefinition({ ...input, ...override })
                  .pipe(Effect.flatMap(automation.automations.create)),
              ),
              expected,
            );
            const current = yield* automation.automations.get(created.id);
            assert.equal(
              yield* refusal(
                execution
                  .prepareDefinition(
                    { ...input, id: created.id, status: "ACTIVE", ...override },
                    current,
                  )
                  .pipe(Effect.flatMap(automation.automations.update)),
              ),
              expected,
            );
            assert.deepStrictEqual(yield* automation.automations.get(created.id), current);
          }
          assert.equal((yield* automation.automations.list()).length, 1);
          assert.equal((yield* workspace.getProjectSession(sessionId))?.projectId, projectId);

          yield* workspace.archiveProjectSession({
            operationId: createUuidV7(),
            payload: { sessionId },
          });
          assert.equal(
            yield* refusal(execution.prepareDefinition(input)),
            "The chat it continues is archived or deleted",
          );
          assert.equal(
            yield* refusal(
              execution.prepareDefinition(
                { ...input, id: created.id, status: "ACTIVE" },
                yield* automation.automations.get(created.id),
              ),
            ),
            "The chat it continues is archived or deleted",
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.effect(
  "scheduled and Run now refusals persist the same model failure and open one Problem",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { core, workspace, automation } = yield* acquireRealOwners;
        const fixture = setup(acpBinding, { core, workspace, automation });
        const created = yield* automation.automations.create({
          kind: "cron",
          mode: "run",
          name: "Report",
          prompt: "Report",
          trigger: { kind: "clock", rrule: "FREQ=DAILY" },
          backendBinding: acpBinding,
          projectId: null,
          cwds: [],
          model: "model",
          executionEnvironment: "local",
        });
        fixture.state.modelPolicy = setModelOn(DEFAULT_MODEL_POLICY, acpBinding, "model", false);
        yield* Effect.gen(function* () {
          const execution = yield* AutomationExecution;
          const readiness = yield* execution.automationReadiness(created);
          assert.equal(readiness?.code, "model_off");
          let opened = 0;
          for (const scheduled of [true, false]) {
            if (scheduled)
              yield* automation.automations.reschedule(created.id, created.automationRevision, {
                retryWithinMs: 0,
              });
            else
              assert.deepEqual(
                (yield* Effect.flip(execution.runNow({ id: created.id }))).failure,
                readiness,
              );
            const due = yield* automation.automations.planDue;
            const claim = (yield* automation.automations.claimDue(due.workToken!, 10, 60000)).find(
              (item) => item.definition.id === created.id,
            );
            if (!claim) return assert.fail("Missing due Automation");
            const refusal = yield* Effect.flip(
              execution.executeClaimed(claim.definition, {
                now: yield* Clock.currentTimeMillis,
                reason: "scheduled",
                leaseId: claim.leaseId,
                dispatchId: claim.dispatchId,
                admission: claim.admission,
                automationRevision: claim.automationRevision,
                deadlineMs: claim.expiresAt,
              }),
            );
            assert.deepEqual(refusal.failure, readiness);
            if (yield* automation.automations.failLease(claim.leaseId, null, refusal.failure))
              opened++;
          }
          const { items } = yield* automation.automations.history({ automationId: created.id });
          assert.equal(items.length, 2);
          for (const item of items) {
            assert.equal(item.outcome, "did_not_start");
            assert.deepEqual(item.failure, readiness);
            assert.deepEqual(item.runs, []);
          }
          assert.equal(opened, 1);
          assert.equal(fixture.launches.length, 0);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.effect.each([
  { expected: "quiet", maintains: false },
  { expected: "reported", maintains: false },
  { expected: "reported", maintains: true },
] as const)(
  "a clock Run attributes its first Turn before binding and settles from its Page report: $expected, maintains a Page: $maintains",
  ({ expected, maintains }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { core, workspace, automation, client } = yield* acquireRealOwners;
        const maintainedPageId = maintains
          ? (yield* core.library.apply({
              operationId: createUuidV7(),
              intent: {
                kind: "create_page_from_text",
                title_markdown: "Release brief",
                markdown: "Nothing has shipped yet.",
                destination: { kind: "library", at: null },
              },
            })).outcome.page_create!.page_id
          : null;
        let recordedRuns = 0;
        let reports = 0;
        const fixture = setup(acpBinding, {
          core,
          workspace,
          automation,
          // The Runtime prepares the new chat's first Turn through the Host, which asks Core to
          // attribute it to the message's requester, while launch is still dispatching.
          prepareTurn: (launch) =>
            Effect.gen(function* () {
              yield* core.workspace.apply({
                operationId: createUuidV7(),
                intent: {
                  kind: "create_agent_runtime_session",
                  session_id: launch.sessionId,
                  project_id: launch.projectId,
                  runtime_id: "runtime",
                  runtime_thread_id: `thread:${launch.sessionId}`,
                  launch_request_id: launch.launchId,
                  title: launch.title,
                  initial_page_ids: [...(launch.initialPageIds ?? [])],
                },
              });
              yield* core.workspace.recordAgentRun({
                session_id: launch.sessionId,
                run_id: "engine-run",
                message_id: launch.message.messageId,
                driver: "acpRegistry",
                label: "Agent",
              });
              recordedRuns++;
            }),
          // Agents report from inside the Turn, once the run is bound to its chat.
          runTurn: (launch) =>
            Effect.gen(function* () {
              if (expected !== "reported" || reports++ > 0) return;
              const { handshake } = client;
              const threadId = "thread:" + launch.sessionId;
              yield* core.workspace.apply({
                operationId: createUuidV7(),
                intent: {
                  kind: "agent_command",
                  provenance: {
                    profile_id: handshake.generation.profile_id,
                    authority: {
                      thread_id: threadId,
                      root_thread_id: threadId,
                      turn_id: "engine-run",
                      actor_project_id: launch.projectId,
                      library_id: handshake.library_id,
                      store_epoch: handshake.store_epoch,
                      runtime: {
                        session_id: launch.sessionId,
                        runtime_id: "runtime",
                        turn_kind: "run",
                      },
                    },
                  },
                  intent: {
                    kind: "report_page_work",
                    // Without a work Page, the report is about the Page it maintains.
                    page_id: launch.workPage?.pageId ?? null,
                    outcome: "blocked",
                    summary: "Missing the figures.",
                  },
                },
              });
            }),
        });
        yield* Effect.gen(function* () {
          const execution = yield* AutomationExecution;
          const created = yield* execution
            .prepareDefinition({
              kind: "cron",
              name: "Space report",
              prompt: "Report the Space",
              trigger: { kind: "clock", rrule: "FREQ=DAILY" },
              maintainedPageId,
              projectId: null,
              cwds: [],
              backendBinding: acpBinding,
              model: "model",
              executionEnvironment: "local",
            })
            .pipe(Effect.flatMap(automation.automations.create));
          yield* automation.automations.dispatchNow(created.id);
          const due = yield* automation.automations.planDue;
          const claim = (yield* automation.automations.claimDue(due.workToken!, 3, 60_000)).find(
            (item) => item.definition.id === created.id,
          );
          if (!claim) return assert.fail("Run now did not admit the Automation");
          yield* execution.executeClaimed(claim.definition, {
            now: yield* Clock.currentTimeMillis,
            reason: "scheduled",
            leaseId: claim.leaseId,
            dispatchId: claim.dispatchId,
            admission: claim.admission,
            automationRevision: claim.automationRevision,
            deadlineMs: claim.expiresAt,
          });
          assert.equal(recordedRuns, 1);
          yield* automation.automations.completeLease(claim.leaseId);
          const { items } = yield* automation.automations.history({ automationId: created.id });
          assert.equal(items[0]?.outcome, expected);
          const run = items[0]!.runs[0]!;
          assert.equal(run.state, expected);
          assert.equal(run.readAt === null, expected === "reported");
          const launch = fixture.launches[0]!;
          assert.equal(launch.workPage === undefined, maintains);
          assert.deepEqual(launch.initialPageIds, launch.workPage ? [launch.workPage.pageId] : []);
          const policy = yield* readAutomationTurnPolicy(
            core,
            launch.message.messageId,
            launch.sessionId,
          );
          assert.equal(policy?.report, expected === "reported" ? "Missing the figures." : null);
          assert.equal(
            run.summary,
            expected === "reported" ? "Missing the figures." : fixture.state.reply,
          );
          const attention = yield* automation.automations.attention;
          const unread =
            attention.items.find((item) => item.automationId === created.id)?.unreadRuns ?? [];
          assert.deepEqual(
            unread,
            expected === "reported" ? [{ runId: run.runId, sessionId: launch.sessionId }] : [],
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.effect.each(["cron", "heartbeat"] as const)(
  "Dry run %s Automations never enter execution, including a manual run",
  (kind) => {
    const fixture = setup();
    fixture.state.definition = { ...fixture.state.definition, kind, mode: "dry_run" };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      assert.match(
        yield* refusal(execution.executeClaimed(fixture.state.definition, context)),
        /Something went wrong/,
      );
      yield* execution.runNow({ id: definition.id });
      assert.equal(fixture.state.dispatches, 1);
      assert.equal(fixture.runs.size, 0);
      assert.deepEqual(fixture.launches, []);
      assert.deepEqual(fixture.messages, []);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect.each(["timeout", "interruption"] as const)(
  "%s cancels only the Automation's exact accepted Turn",
  (reason) => {
    const fixture = setup();
    fixture.state.pendingOutcome = true;
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const fiber = yield* execution
        .executeClaimed(fixture.state.definition, context)
        .pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust(0);
      assert.equal(fixture.launches.length, 1);
      if (reason === "timeout") {
        yield* TestClock.adjust("14 minutes");
        yield* Fiber.join(fiber);
      } else {
        yield* Fiber.interrupt(fiber);
      }
      const messageId = fixture.launches[0]!.message.messageId;
      assert.deepEqual(fixture.stops, [`engine:${messageId}`]);
      assert.equal([...fixture.runs.values()][0]?.state, "failed");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect.each(["reviewed", "manual"] as const)(
  "a %s frozen action survives a later Automation edit",
  (kind) => {
    const fixture = setup();
    fixture.state.changed = true;
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      yield* execution.executeClaimed(fixture.state.definition, {
        ...context,
        admission: {
          ...admission,
          prompt: definition.prompt,
          ...(kind === "manual" ? { pageId: null, agent: null } : {}),
        },
      });
      assert.include(fixture.launches[0]!.message.text, definition.prompt);
      assert.notInclude(fixture.launches[0]!.message.text, "A later action");
      assert.equal(fixture.physical.size, 1);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("an unreviewed clock Run action is fenced when the Automation changes", () => {
  const fixture = setup();
  fixture.state.changed = true;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    assert.match(
      yield* refusal(execution.executeClaimed(fixture.state.definition, context)),
      /changed before this run started/,
    );
    assert.equal(fixture.runs.size, 0);
    assert.equal(fixture.physical.size, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("an accepted Run Turn is reconciled after the Owner edits its Automation", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.executeClaimed(fixture.state.definition, context);
    fixture.state.changed = true;
    yield* execution.executeClaimed(fixture.state.definition, context);
    assert.equal(fixture.admissions.length, 1);
    assert.equal(fixture.launches.length, 1);
    assert.equal(fixture.physical.size, 1);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("preparation time cannot extend the exact Turn beyond its lease deadline", () => {
  const fixture = setup();
  fixture.state.pendingOutcome = true;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    const now = yield* Clock.currentTimeMillis;
    const fiber = yield* execution
      .executeClaimed(fixture.state.definition, {
        ...context,
        deadlineMs: now + 60_000,
      })
      .pipe(Effect.exit, Effect.forkChild);
    yield* TestClock.adjust("1 minute");
    yield* Fiber.join(fiber);
    const messageId = fixture.launches[0]!.message.messageId;
    assert.deepEqual(fixture.stops, [`engine:${messageId}`]);
    assert.equal([...fixture.runs.values()][0]?.state, "failed");
  }).pipe(Effect.provide(fixture.layer));
});

it.effect(
  "an Automation question cancels its exact Turn without waiting for an interactive answer",
  () => {
    const fixture = setup();
    fixture.state.pendingOutcome = true;
    fixture.state.waitingForInput = true;
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      assert.match(
        yield* refusal(execution.executeClaimed(fixture.state.definition, context)),
        /question or approval/,
      );
      const messageId = fixture.launches[0]!.message.messageId;
      assert.deepEqual(fixture.stops, [`engine:${messageId}`]);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("an unbound default-model run retries the model chosen before preparation failed", () => {
  const fixture = setup(acpBinding);
  fixture.state.definition.model = null;
  fixture.state.failLaunch = true;
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.executeClaimed(fixture.state.definition, context).pipe(Effect.exit);
    fixture.state.failLaunch = false;
    fixture.state.modelPolicy = setDefaultModel(DEFAULT_MODEL_POLICY, acpBinding, "reviewed-model");
    fixture.state.instanceEnabled = false;
    assert.match(
      yield* refusal(execution.executeClaimed(fixture.state.definition, context)),
      /isn’t available/,
    );
    assert.equal(fixture.launches.length, 1);
    fixture.state.instanceEnabled = true;
    yield* execution.executeClaimed(fixture.state.definition, {
      ...context,
      leaseId: "replacement",
    });
    assert.equal(fixture.launches[0]?.modelSelection.model, "model");
    assert.equal(fixture.launches[1]?.modelSelection.model, "model");
    assert.equal(fixture.runs.size, 1);
    assert.equal(fixture.physical.size, 1);
    assert.equal(fixture.launches.length, 2);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect.each(["cron", "heartbeat"] as const)(
  "%s observes an accepted Turn without rebuilding its prompt or revalidating its Agent",
  (kind) => {
    const fixture = setup(acpBinding);
    fixture.state.definition = {
      ...fixture.state.definition,
      kind,
      runbookPageId: "runbook",
      ...(kind === "heartbeat"
        ? { targetSessionId: "heartbeat-session", projectId: null, cwds: [] }
        : {}),
    };
    return Effect.gen(function* () {
      const execution = yield* AutomationExecution;
      const admitted = { ...context, admission: { ...admission, agent: null } };
      yield* execution.executeClaimed(fixture.state.definition, admitted);
      const run = [...fixture.runs.values()][0]!;
      fixture.runs.set(run.runId, { ...run, state: "running" });
      fixture.state.instanceEnabled = false;
      fixture.state.missingPages = true;
      yield* execution.executeClaimed(fixture.state.definition, {
        ...admitted,
        leaseId: "replacement",
      });
      assert.equal(fixture.launches.length + fixture.messages.length, 1);
      assert.equal(fixture.admissions.length, 1);
      assert.equal(fixture.runs.get(run.runId)?.state, "quiet");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect("reconciles a message accepted before its Session binding was saved", () => {
  const fixture = setup(acpBinding);
  return Effect.gen(function* () {
    const execution = yield* AutomationExecution;
    yield* execution.executeClaimed(fixture.state.definition, context);
    const run = [...fixture.runs.values()][0]!;
    fixture.runs.set(run.runId, {
      ...run,
      sessionId: null,
      state: "failed",
    });
    fixture.state.instanceEnabled = false;
    yield* execution.executeClaimed(fixture.state.definition, {
      ...context,
      leaseId: "replacement",
    });
    assert.equal(fixture.launches.length, 1);
    assert.equal(fixture.physical.size, 1);
    assert.equal(fixture.runs.get(run.runId)?.sessionId, run.sessionId);
    assert.equal(fixture.runs.get(run.runId)?.state, "quiet");
  }).pipe(Effect.provide(fixture.layer));
});
