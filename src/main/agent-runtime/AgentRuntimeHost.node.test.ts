import { DISABLED_DESKTOP_TOOL_REPL_CONFIG } from "../codex/codex-thread-config";
import { assert, it } from "@effect/vitest";
import { NODEX_FAILURE_CODES } from "@nodex/agent-runtime/failure-cause";
import type {
  AgentHostNativeSessionIdentity,
  AgentHostToolIdentity,
  AgentHostTurnIdentity,
  AgentHostRequest,
  AgentRuntimeConfiguration,
  AgentRuntimeMethod,
  AgentRuntimeOperations,
} from "@nodex/agent-runtime/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ScopedAgentCore, type ScopedAgentAdmission } from "../../host/ScopedAgentCore";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreModules } from "../core-runtime/CoreModules";
import { CoreHttpError } from "../core-client/local-http";
import { testLayer as mainConfigTestLayer } from "../app/MainConfig";
import {
  pluginCatalogSnapshot,
  type PluginCatalogSnapshot,
} from "../../host/agent-plugins/PluginCatalog";
import type {
  AgentAttributionRequest,
  RecordAgentRunRequest,
  ProjectWorkspaceApplyInput,
  ProjectWorkspaceRead,
} from "../core-client/types";
import type {
  AgentRuntimeProcessConnection,
  AgentRuntimeProcessDelivery,
} from "../platform/node/AgentRuntimeProcess";
import {
  captureHostedAppToolAuthority,
  readHostedAppToolSessionContext,
  type AppToolCaller,
} from "../app-tools/AppToolCaller";
import { resolveAppToolCallingSession } from "../app-tools/AppToolCallingSession";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import type { AgentRuntimeNativeTurn } from "./AgentRuntimeDesktopTools";
import { make } from "./AgentRuntimeHost";
import { makeMessageWithdrawals } from "./MessageWithdrawals";
import { MessageHeld, type ModMessages } from "../../host/mods/ModMessages";
import { renderPersonalInstructions } from "@nodex/agent-runtime/instructions";
import type { InstructionTargetProvider } from "../../shared/agent-instruction-targets";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  newHandOffInstruction,
  newReviewInstruction,
  newTextInstruction,
  type AgentInstructionsSettings,
} from "../../shared/agent-instructions-settings";
import { decisionRunInstructions } from "../../host/nodex-decisions/decision-run-instructions";
import { MANAGED_SESSION_INSTRUCTIONS } from "../../host/work-observation/managed-chat-instructions";

const frame = {
  runtimeId: "runtime",
  runtimeGeneration: "lease",
  projectId: "engine-project",
  threadId: "thread:child",
  providerInstanceId: "acp",
  providerSessionId: "provider-session",
  providerThreadId: "provider-thread",
  nativeGeneration: 1,
  nativeThreadRef: { driver: "acpRegistry", nativeId: "native-session", strength: "strong" },
  cwd: "/worktree",
} as const;
const actor = (incarnationId = "incarnation:one"): AgentHostNativeSessionIdentity => ({
  ...frame,
  source: "native-session",
  runId: null,
  attemptId: null,
  incarnationId,
});
const turn = (runId = "run:one"): AgentHostTurnIdentity => ({
  ...frame,
  runId,
  attemptId: `attempt:${runId}`,
});
const request = (identity: AgentHostToolIdentity = actor(), id = "request"): AgentHostRequest => ({
  type: "host.request",
  id,
  operation: "tool.call",
  tool: "get_session_context",
  input: {},
  identity,
});
const proofOf = <Identity extends AgentHostTurnIdentity | AgentHostNativeSessionIdentity>(
  identity: Identity,
  nativeTurnId: string | null = null,
) => ({
  ...identity,
  rootThreadId: "thread:root",
  guidance: { nodex: true, personal: true, directsWork: identity.threadId !== "thread:child" },
  admittedAtMs: identity.runId === null ? 2_000 : 1_000,
  status: (identity.runId === null ? null : "running") as string | null,
  userMessageId: "message",
  archived: false,
  nativeTurnId,
  branch: null,
  worktreePath: null,
  hasNativeBackgroundWork: false,
});

const desktopTools = {
  server: {
    key: "desktop",
    command: "/desktop/node",
    args: ["signed-launcher"],
    env: { CODEX_HOME: "/desktop/codex" },
  },
  pluginRoots: ["/materialized/browser"],
};

const makeFixture = Effect.fnUntraced(function* ({
  readThread,
  pluginCatalog,
  checkClaudeCode,
  instructionProviders,
  sideChatRootThreadId,
  startingTurn,
  withdrawals,
  messageMods,
}: {
  readonly readThread?: (
    threadId: string,
  ) => Effect.Effect<AgentRuntimeOperations["thread.read"]["output"]>;
  readonly pluginCatalog?: PluginCatalogSnapshot;
  readonly checkClaudeCode?: (instanceId: string) => Effect.Effect<string | null>;
  readonly instructionProviders?: (
    instanceIds: readonly string[],
  ) => Effect.Effect<readonly InstructionTargetProvider[]>;
  readonly sideChatRootThreadId?: string;
  /** What the desktop waits for before it follows a Turn that starts. */
  readonly startingTurn?: Effect.Effect<void>;
  readonly withdrawals?: ReturnType<typeof makeMessageWithdrawals>;
  readonly messageMods?: Pick<ModMessages["Service"], "check" | "rewrite">;
} = {}) {
  const events = yield* PubSub.unbounded<AgentRuntimeProcessDelivery>();
  const ended = yield* Deferred.make<never>();
  const calls: AgentRuntimeMethod[] = [];
  const coreReads: ProjectWorkspaceRead[] = [];
  const coreWrites: ProjectWorkspaceApplyInput[] = [];
  const recordedRuns: RecordAgentRunRequest[] = [];
  let agentInstructions: AgentInstructionsSettings = DEFAULT_AGENT_INSTRUCTIONS_SETTINGS;
  const attributions: AgentAttributionRequest[] = [];
  const live = new Map<string, ReturnType<typeof proofOf>>();
  const bind = (identity: AgentHostTurnIdentity | AgentHostNativeSessionIdentity) =>
    live.set(identity.runId ?? identity.incarnationId, proofOf(identity));
  bind(actor());
  bind(turn());
  let attributionUnavailable = false;
  let held = false;
  let missingMessageAdmission = false;
  let authorizeGrant: Effect.Effect<ScopedAgentAdmission> | undefined;
  let caller: AppToolCaller | undefined;
  let bound = true;
  let decisionKind: "routing" | "assessment" | null = null;
  let managed = false;
  let boundProjectId: string | null = "current-project";
  const projectSources = new Map<string, readonly string[]>([
    ["current-project", ["/project/frontend", "/project/backend"]],
  ]);
  const desktopCalls: AgentRuntimeNativeTurn[] = [];
  const pipReports: unknown[] = [];
  const retiredLeases: unknown[] = [];
  let desktopToolsFailure = false;
  let desktopToolsAvailable = true;
  let desktopPreparations = 0;
  const connection: AgentRuntimeProcessConnection = {
    identity: {
      runtimeId: "runtime",
      runtimeGeneration: "lease",
      schemaVersion: 1,
      databasePath: "/runtime.sqlite",
      mcpEndpoint: "http://localhost:1/mcp",
      lastSequence: 0,
    },
    terminated: Deferred.await(ended),
    notifications: Stream.fromPubSub(events),
    subscribeNotifications: PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription)),
    liveness: Stream.make("ready" as const),
    watchReads: () => Effect.void,
    subscribeExecutionNotifications: PubSub.subscribe(events).pipe(
      Effect.map(Stream.fromSubscription),
    ),
    request: <M extends AgentRuntimeMethod>(method: M, input: AgentRuntimeOperations[M]["input"]) =>
      Effect.gen(function* () {
        calls.push(method);
        if (method === "thread.read" && readThread)
          return (yield* readThread(
            (input as AgentRuntimeOperations["thread.read"]["input"]).threadId,
          )) as AgentRuntimeOperations[M]["output"];
        if (method === "native-session.authority")
          return (live.get(
            (input as AgentRuntimeOperations["native-session.authority"]["input"]).incarnationId,
          ) ?? null) as AgentRuntimeOperations[M]["output"];
        const runMessage = {
          id: "message",
          text: "Original inbound words",
          attachments: [],
          createdBy: "user",
        };
        if (method === "thread.authority") {
          const { runId, includeRunAdmission } =
            input as AgentRuntimeOperations["thread.authority"]["input"];
          const proof = live.get(runId);
          return (
            proof && includeRunAdmission
              ? {
                  ...proof,
                  runMessageRequiresAdmission: proof.userMessageId === runMessage.id ? true : null,
                }
              : (proof ?? null)
          ) as AgentRuntimeOperations[M]["output"];
        }
        if (method === "thread.run-message")
          return runMessage as AgentRuntimeOperations[M]["output"];
        if (method === "thread.pause")
          return { status: "stopped" } as AgentRuntimeOperations[M]["output"];
        throw new Error(`Unexpected runtime request ${method}`);
      }),
  };
  const read = (input: ProjectWorkspaceRead) =>
    Effect.sync(() => {
      coreReads.push(input);
      if (input.kind === "effective_execution_hold")
        return { value: { kind: input.kind, holds: held ? [{ kind: "session" }] : [] } };
      if (input.kind === "decision_run")
        return {
          value: {
            kind: input.kind,
            decision_run: decisionKind
              ? {
                  session_id: input.session_id,
                  kind: decisionKind,
                  request_id: "decision-request",
                  generation: 1,
                }
              : null,
          },
        };
      if (input.kind === "managed_chat")
        return {
          value: { kind: input.kind, managed: managed ? { session_id: "session" } : null },
        };
      if (input.kind === "project")
        return {
          value: {
            kind: "project",
            project: {
              sources: (projectSources.get(input.project_id) ?? []).map((path, order) => ({
                kind: "directory" as const,
                path,
                order,
              })),
            },
          },
        };
      if (input.kind !== "agent_runtime_session_binding_by_execution")
        throw new Error(`Unexpected Core read ${input.kind}`);
      const sideChat = input.runtime_thread_id === sideChatRootThreadId;
      return {
        value: {
          kind: "agent_runtime_session_binding",
          binding:
            bound && (sideChat || input.runtime_thread_id === "thread:root")
              ? {
                  session_id: sideChat ? "session:side" : "session",
                  project_id: boundProjectId,
                  runtime_id: "runtime",
                  runtime_thread_id: input.runtime_thread_id,
                  launch_request_id: "launch",
                  bound_at: "2026-10-14T00:00:00Z",
                }
              : null,
        },
      };
    });
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  let providers: AgentRuntimeConfiguration["providers"] = {
    acp: { driver: "acpRegistry", config: {} },
    claude: { driver: "claudeAgent", config: {} },
    antigravity: { driver: "antigravity", config: {} },
    codex: { driver: "codex", config: {} },
    codex_personal: {
      driver: "codex",
      config: { homePath: "/user/.codex-personal", binaryPath: "/bin/codex" },
    },
    "codex-wsl": { driver: "codex", config: { binaryPath: "C:/Windows/System32/wsl.exe" } },
    external: { driver: "opencode", config: { serverUrl: "https://opencode.example" } },
  };
  const execute = yield* make(connection, {
    ...(readThread
      ? {
          plugins: {
            skillProjections: { acquire: () => Effect.succeed(null) },
            catalog: {
              latestRevision: () => pluginCatalog?.revision ?? null,
              read: () =>
                pluginCatalog
                  ? Effect.succeed(pluginCatalog)
                  : Effect.die("Unexpected plugin catalog read"),
              published: Stream.empty,
            },
            broker: {
              openLease: () => Effect.die("Unexpected lease"),
              openSkillCatalog: () => Effect.die("Unexpected catalog lease"),
              revokeLease: () => Effect.die("Unexpected revocation"),
            },
          },
        }
      : {}),
    projectlessId: "projectless",
    ...(withdrawals ? { withdrawals } : {}),
    ...(messageMods ? { messageMods } : {}),
    get providers() {
      return providers;
    },
    workspaceEnvironment: (cwd) =>
      Effect.succeed(
        cwd === "/worktree" ? { set: { WORKTREE_READY: "prepared" }, exclude: ["NODE_ENV"] } : null,
      ),
    desktop: {
      codexCompatible: () => true,
      pip: {
        observeRuntimeActivity: (report, isCurrent) =>
          Effect.sync(() => {
            if (isCurrent()) pipReports.push(report);
          }),
        retireRuntimeLease: (runtimeId, generation) =>
          Effect.sync(() => {
            retiredLeases.push({ runtimeId, generation });
          }),
        retireTasks: () => Effect.void,
      },
      desktopTools: Effect.suspend(() => {
        desktopPreparations++;
        if (desktopToolsFailure) return Effect.fail(new Error("secret launch environment"));
        return Effect.succeed(desktopToolsAvailable ? desktopTools : null);
      }),
      threadConfig: (cwd, home) =>
        Effect.succeed({
          "mcp_servers.node_repl": { cwd, ...(home === undefined ? {} : { home }) },
        }),
      observeNativeTurn: (turn) =>
        (turn.phase === "started" && startingTurn ? startingTurn : Effect.void).pipe(
          Effect.andThen(
            Effect.sync(() => {
              desktopCalls.push(turn);
            }),
          ),
        ),
    },
    execute: (captured) => {
      caller = captured;
      return Effect.succeed({ content: [] });
    },
    agentInstructions: Effect.sync(() => agentInstructions),
    ...(instructionProviders ? { instructionProviders } : {}),
    ...(checkClaudeCode ? { checkClaudeCode } : {}),
  }).pipe(
    Scope.provide(scope),
    Effect.provideService(CoreModules, {
      workspace: {
        read,
        recordAgentRun: (request: RecordAgentRunRequest) =>
          Effect.suspend(() => {
            if (missingMessageAdmission)
              return Effect.fail(
                new CoreHttpError(409, "HTTP 409", undefined, {
                  code: "conflict",
                  message: "The Runtime input message is awaiting Member acceptance evidence",
                  retryable: true,
                  recovery: { kind: "none" },
                }),
              );
            recordedRuns.push(request);
            return Effect.void;
          }),
        apply: (input: ProjectWorkspaceApplyInput) =>
          Effect.sync(() => {
            coreWrites.push(input);
            return {};
          }),
      },
    } as never),
    Effect.provideService(ScopedAgentCore, {
      issue: ({ attribution, authorize }) =>
        Effect.suspend(() => {
          if (attributionUnavailable) return Effect.fail(new Error("Gateway unavailable"));
          attributions.push(attribution);
          authorizeGrant = authorize;
          return Effect.succeed({ endpoint: "http://127.0.0.1:10000", credential: "fixture" });
        }),
    }),
    Effect.provideService(CoreAuthority, {
      identity: { profileId: "profile", libraryId: "library", storeEpoch: "epoch" },
    } as never),
    Effect.provide(mainConfigTestLayer({ platform: "win32" })),
  );
  return {
    execute,
    desktopCalls,
    pipReports,
    retiredLeases,
    connectKeyedCodex: () => {
      providers = {
        ...providers,
        key_deepseek_fixture: {
          driver: "codex",
          enabled: true,
          config: {
            isolated: true,
            homePath: "/profile/account/keys/fixture/codex",
            binaryPath: "/bin/codex",
          },
        },
      };
    },
    desktopPreparations: () => desktopPreparations,
    failDesktopTools: () => {
      desktopToolsFailure = true;
    },
    disableDesktopTools: () => {
      desktopToolsAvailable = false;
    },
    calls,
    coreReads,
    coreWrites,
    recordedRuns,
    awaitMessageAdmission: () => {
      missingMessageAdmission = true;
    },
    authorizeGrant: () => authorizeGrant!,
    hold: () => {
      held = true;
    },
    attributions,
    failAttribution: () => {
      attributionUnavailable = true;
    },
    live,
    bind,
    caller: () => caller!,
    moveToProject: (projectId: string | null) => {
      boundProjectId = projectId;
    },
    setProjectSources: (projectId: string, roots: readonly string[]) => {
      projectSources.set(projectId, roots);
    },
    setDecisionKind: (kind: typeof decisionKind) => {
      decisionKind = kind;
    },
    setManaged: (value: boolean) => {
      managed = value;
    },
    setAgentInstructions: (value: AgentInstructionsSettings) => {
      agentInstructions = value;
    },
    unbind: () => {
      bound = false;
    },
    close: Scope.close(scope, Exit.void),
  };
});

const fixture = makeFixture();

it.effect("bounds both plugin thread lookups with one deadline", () =>
  Effect.gen(function* () {
    const sourceRead = yield* Deferred.make<void>();
    const f = yield* makeFixture({
      readThread: (threadId) =>
        threadId === "thread:source"
          ? Deferred.succeed(sourceRead, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.sleep("4 seconds").pipe(Effect.as(null)),
    });
    const opening = yield* f
      .execute({
        type: "host.request",
        id: "plugins",
        operation: "plugins.open",
        identity: frame,
        attachmentId: "attachment",
        request: {
          threadId: frame.threadId,
          sourceThreadId: "thread:source",
          projectId: null,
          backend: "claude",
        },
      })
      .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("4 seconds");
    yield* Deferred.await(sourceRead);
    yield* TestClock.adjust("6 seconds");
    assert.propertyVal(yield* Fiber.join(opening), "operation", "plugins.open");
  }),
);

it.effect("an ACP Agent's Session receives its plugins whatever its driver", () =>
  Effect.gen(function* () {
    const catalog = pluginCatalogSnapshot([]);
    const f = yield* makeFixture({
      readThread: (threadId) =>
        Effect.succeed(
          threadId === frame.threadId
            ? ({
                projectId: "projectless",
                providerInstanceId: "antigravity",
                providerDriver: "antigravity",
              } as never)
            : null,
        ),
      pluginCatalog: catalog,
    });
    const opened = yield* f.execute({
      type: "host.request",
      id: "plugins",
      operation: "plugins.open",
      identity: frame,
      attachmentId: "attachment",
      request: { threadId: frame.threadId, projectId: null, backend: "acp" },
    });
    assert.deepInclude(opened, {
      plugins: {
        revision: catalog.revision,
        skillsRoot: null,
        skills: [],
        claudePlugins: [],
        mcpServers: [],
        pluginIds: [],
        codexDisabledPluginIds: [],
      },
    });
  }),
);

const prepareTurn = (identity = turn()): AgentHostRequest => ({
  type: "host.request",
  id: "prepare",
  operation: "turn.prepare",
  identity,
});

it.effect("a Host answer reaches the Runtime in its own words", () =>
  Effect.gen(function* () {
    const notice = "Claude Code is installing. Send again when it is ready.";
    const f = yield* makeFixture({ checkClaudeCode: () => Effect.succeed(notice) });
    const error = yield* f.execute(prepareTurn()).pipe(Effect.flip);
    assert.include(error, {
      operation: "turn.prepare",
      message: notice,
      code: NODEX_FAILURE_CODES.claudeCodeUnavailable,
    });
  }).pipe(Effect.scoped),
);

it.effect("a message is either taken back or admitted, whichever came first", () =>
  Effect.gen(function* () {
    const withdrawals = makeMessageWithdrawals();
    const f = yield* makeFixture({ withdrawals });
    const admit = (messageId: string) =>
      f.execute({
        type: "host.request",
        id: messageId,
        operation: "message.admit",
        identity: { runtimeId: "runtime", runtimeGeneration: "lease" },
        message: { rootThreadId: "thread:root", messageId, requester: { kind: "member" } },
      } as Extract<AgentHostRequest, { operation: "message.admit" }>);
    assert.isTrue(withdrawals.withdraw("early"));
    assert.include(yield* admit("early").pipe(Effect.flip), {
      message: "This message was taken back before it was sent",
    });
    assert.lengthOf(f.coreWrites, 0);
    yield* admit("late");
    assert.isFalse(withdrawals.withdraw("late"));
  }).pipe(Effect.scoped),
);

it.effect("a held message gives its reason to a person and only the Mod's name to an Agent", () =>
  Effect.gen(function* () {
    const projects: (string | null)[] = [];
    const f = yield* makeFixture({
      messageMods: {
        check: ({ projectId }) => {
          projects.push(projectId);
          return Effect.fail(
            new MessageHeld({
              message: "It names the customer Acme.",
              heldBy: [{ modId: "guard", name: "Customer names" }],
            }),
          );
        },
        rewrite: () => Effect.die("A held message is never rewritten"),
      },
    });
    const check = (from: "person" | "agent") =>
      f
        .execute({
          type: "host.request",
          id: from,
          operation: "message.check",
          identity: { runtimeId: "runtime", runtimeGeneration: "lease" },
          message: {
            rootThreadId: "thread:root",
            from,
            without: [],
            rewritable: true,
            text: "Write to Acme",
            parts: [],
          },
        })
        .pipe(Effect.flip);
    const refusal = {
      code: NODEX_FAILURE_CODES.messageHeld,
      retryable: false,
      heldBy: [{ modId: "guard", name: "Customer names" }],
    };
    assert.deepInclude(yield* check("person"), {
      ...refusal,
      message: "It names the customer Acme.",
    });
    const forAgent = yield* check("agent");
    assert.deepInclude(forAgent, refusal);
    assert.include(forAgent.message, "Customer names");
    assert.notInclude(forAgent.message, "Acme");
    // The chat's own binding decides whose Mods take part.
    assert.deepEqual(projects, ["current-project", "current-project"]);
  }).pipe(Effect.scoped),
);

it.effect("a Turn without Member acceptance reports a recoverable message failure", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.awaitMessageAdmission();
    const error = yield* f.execute(prepareTurn()).pipe(Effect.flip);
    assert.include(error, {
      operation: "turn.prepare",
      code: NODEX_FAILURE_CODES.messageAdmissionMissing,
      message: "Couldn’t confirm who sent this message. Send it again.",
    });
    assert.deepEqual(f.attributions, []);
  }).pipe(Effect.scoped),
);

it.effect("a newly committed hold fences dispatch after Host preparation", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const identity = turn();
    yield* f.execute(prepareTurn(identity));
    f.hold();
    yield* Effect.flip(
      f.execute({
        type: "host.request",
        id: "confirm",
        operation: "turn.confirm",
        identity,
      }),
    );
    assert.include(f.calls, "thread.pause");
    assert.lengthOf(f.recordedRuns, 1);
  }).pipe(Effect.scoped),
);

it.effect("a delegated Turn receives its bound Project's current Sources", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    assert.deepInclude(yield* f.execute(prepareTurn()), {
      sourceRoots: ["/project/frontend", "/project/backend"],
    });
    assert.deepEqual(
      f.coreReads.filter((read) => read.kind === "project"),
      [{ kind: "project", project_id: "current-project" }],
    );

    f.setProjectSources("current-project", ["/project/frontend", "/project/shared"]);
    assert.deepInclude(yield* f.execute(prepareTurn()), {
      sourceRoots: ["/project/frontend", "/project/shared"],
    });

    f.setProjectSources("destination-project", ["/destination/source"]);
    f.moveToProject("destination-project");
    assert.deepInclude(yield* f.execute(prepareTurn()), {
      sourceRoots: ["/destination/source"],
    });
    assert.deepEqual(f.coreReads.filter((read) => read.kind === "project").at(-1), {
      kind: "project",
      project_id: "destination-project",
    });
  }).pipe(Effect.scoped),
);

it.effect("a projectless Turn contributes no Project directory scope", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.moveToProject(null);
    assert.deepInclude(yield* f.execute(prepareTurn()), { sourceRoots: [] });
    assert.isFalse(f.coreReads.some((read) => read.kind === "project"));
  }).pipe(Effect.scoped),
);

it.effect("a Turn's CLI is vouched for as its own Session's Agent", () =>
  Effect.gen(function* () {
    for (const backend of ["codex", "antigravity"] as const) {
      const f = yield* fixture;
      const identity =
        backend === "codex"
          ? codexTurn("run:one")
          : {
              ...codexTurn("run:one"),
              providerInstanceId: "antigravity",
              nativeThreadRef: {
                driver: "antigravity",
                nativeId: "google-session",
                strength: "strong" as const,
              },
            };
      f.bind(identity);
      yield* f.execute(prepareTurn(identity));
      assert.deepEqual(f.recordedRuns, [
        {
          session_id: "session",
          run_id: "run:one",
          message_id: "message",
          driver: backend,
          label: backend === "codex" ? "Codex" : "Antigravity",
        },
      ]);
      assert.deepEqual(f.attributions, [
        {
          session_id: "session",
          run_id: "run:one",
          driver: backend,
          label: backend === "codex" ? "Codex" : "Antigravity",
        },
      ]);
    }
  }).pipe(Effect.scoped),
);

it.effect(
  "an externally hosted OpenCode Turn records its Run without acquiring a shell grant",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const identity = { ...turn(), providerInstanceId: "external" };
      f.bind(identity);
      yield* f.execute(prepareTurn(identity));
      assert.lengthOf(f.recordedRuns, 1);
      assert.isEmpty(f.attributions);
    }).pipe(Effect.scoped),
);

it.effect("a shell grant rechecks ended Runs, archived Sessions, and execution holds", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const identity = codexTurn("run:one");
    f.bind(identity);
    yield* f.execute(prepareTurn(identity));
    const authorize = f.authorizeGrant();
    assert.equal(yield* authorize, "allowed");
    f.live.set(identity.runId!, { ...proofOf(identity), archived: true });
    assert.equal(yield* authorize, "session_unavailable");
    f.live.set(identity.runId!, { ...proofOf(identity), status: "completed" });
    assert.equal(yield* authorize, "turn_ended");
    f.bind(identity);
    f.hold();
    assert.equal(yield* authorize, "turn_ended");
  }).pipe(Effect.scoped),
);

it.effect("a Run call carries engine coordinates, its bound Session, and the Run start time", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.execute(request(turn()));
    const authority = yield* captureHostedAppToolAuthority(f.caller());
    assert.deepEqual(authority, {
      threadId: "thread:child",
      turnId: "run:one",
      rootThreadId: "thread:root",
      actorProjectId: "current-project",
      libraryId: "library",
      storeEpoch: "epoch",
      admittedAtMs: 1_000,
      runtime: { sessionId: "session", runtimeId: "runtime", turnKind: "run" },
    });
    assert.deepEqual(toCoreAgentTurnProvenance("profile", authority!).authority.runtime, {
      session_id: "session",
      runtime_id: "runtime",
      turn_kind: "run",
    });
    assert.deepEqual(f.coreWrites, []);
    f.live.delete("run:one");
    assert.isNull(yield* captureHostedAppToolAuthority(f.caller()));
    yield* Effect.flip(f.execute(request(turn())));
    f.live.set("run:cancelled", { ...proofOf(turn("run:cancelled")), status: "cancelled" });
    yield* Effect.flip(f.execute(request(turn("run:cancelled"))));
    assert.deepEqual(f.coreWrites, []);
  }).pipe(Effect.scoped),
);

it.effect("a captured Codex call stays bound to its Run as Turn history catches up", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const run = codexTurn("run:answer");
    f.bind(run);
    yield* f.execute(request({ ...run, nativeCallKey: "captured:answer" }));
    const caller = f.caller();
    assert.equal((yield* captureHostedAppToolAuthority(caller))?.turnId, run.runId);

    const observed = proofOf(run, "native:answer-turn");
    f.live.set(run.runId, observed);
    assert.equal((yield* captureHostedAppToolAuthority(caller))?.turnId, run.runId);

    f.live.set(run.runId, { ...observed, attemptId: "attempt:replacement" });
    assert.isNull(yield* captureHostedAppToolAuthority(caller));
  }).pipe(Effect.scoped),
);

it.effect("ACP calls name the bound Session without reading or inventing a Run", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.execute(request());
    assert.deepEqual(readHostedAppToolSessionContext(f.caller()), {
      sessionId: "session",
      projectId: "current-project",
      runtimeId: "runtime",
      rootThreadId: "thread:root",
      threadId: "thread:child",
      runId: null,
      cwd: "/worktree",
    });
    const calling = yield* resolveAppToolCallingSession(f.caller(), {
      getThread: () => Effect.die("Legacy Thread lookup"),
    });
    assert.equal(calling?.sessionId, "session");
    assert.isNull(calling?.runId);
    assert.notInclude(f.calls, "thread.authority");
    const authority = yield* captureHostedAppToolAuthority(f.caller());
    assert.equal(authority?.turnId, "incarnation:one");
    assert.equal(authority?.admittedAtMs, 2_000);
    assert.deepEqual(authority?.runtime?.turnKind, "native_connection");
    f.live.delete("incarnation:one");
    f.bind(actor("incarnation:next"));
    assert.isNull(yield* captureHostedAppToolAuthority(f.caller()));
    yield* Effect.flip(f.execute(request()));
    yield* f.execute(request(actor("incarnation:next")));
    assert.isNotNull(yield* captureHostedAppToolAuthority(f.caller()));
  }).pipe(Effect.scoped),
);

it.effect("an unbound engine execution cannot acquire product content credentials", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.unbind();
    yield* Effect.flip(f.execute(request()));
    yield* Effect.flip(f.execute(request(turn())));
    assert.deepEqual(f.coreWrites, []);
  }).pipe(Effect.scoped),
);

it.effect("a closed Host scope fences captures taken before it closed", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.execute(request(turn()));
    const captured = f.caller();
    yield* f.close;
    assert.isNull(yield* captureHostedAppToolAuthority(captured));
    yield* Effect.flip(f.execute(request(turn())));
  }).pipe(Effect.scoped),
);

it.effect(
  "native call registration keys identify retries while SDK call IDs alone never deduplicate commands",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const native = { ...actor(), nativeCallId: "tool-use", nativeCallKey: "captured-source-key" };
      yield* f.execute(request(native, "transport:one"));
      assert.equal(f.caller().callId, JSON.stringify(["native", "captured-source-key", null]));
      yield* f.execute(request(native, "transport:retry"));
      assert.equal(f.caller().callId, JSON.stringify(["native", "captured-source-key", null]));
      yield* f.execute(request({ ...native, mcpRequestId: "nested-one" }));
      const nestedFirst = f.caller().callId;
      yield* f.execute(request({ ...native, mcpRequestId: "nested-one" }));
      assert.equal(f.caller().callId, nestedFirst);
      yield* f.execute(request({ ...native, mcpRequestId: "nested-two" }));
      assert.notEqual(f.caller().callId, nestedFirst);
      yield* f.execute(
        request(
          { ...actor(), nativeCallId: "same-sdk-id", mcpClientId: 7, mcpRequestId: "rpc-id" },
          "transport:three",
        ),
      );
      const first = f.caller().callId;
      yield* f.execute(
        request(
          { ...actor(), nativeCallId: "same-sdk-id", mcpClientId: 7, mcpRequestId: "rpc-id" },
          "transport:four",
        ),
      );
      assert.equal(f.caller().callId, first);
      yield* f.execute(
        request({
          ...actor(),
          nativeCallId: "same-sdk-id",
          mcpClientId: 8,
          mcpRequestId: "rpc-id",
        }),
      );
      assert.notEqual(f.caller().callId, first);
    }).pipe(Effect.scoped),
);

const codexTurn = (runId: string): AgentHostTurnIdentity => ({
  ...turn(runId),
  providerInstanceId: "codex",
  nativeThreadRef: { driver: "codex", nativeId: "codex-thread", strength: "strong" },
});
const nativeTurn = (
  identity: AgentHostTurnIdentity,
  phase: "started" | "ended",
): Extract<AgentHostRequest, { operation: "turn.native" }> => ({
  type: "host.request",
  id: `native:${phase}`,
  operation: "turn.native",
  identity,
  nativeThreadId: identity.nativeThreadRef?.nativeId ?? "desktop-session",
  nativeTurnId: "native-turn",
  phase,
});
const prepareThread = (
  providerInstanceId: string,
  runtimeGeneration = "lease",
  cwd: string | null = "/worktree",
): AgentHostRequest => ({
  type: "host.request",
  id: "thread",
  operation: "thread.prepare",
  identity: {
    runtimeId: "runtime",
    runtimeGeneration,
    threadId: "thread:child",
    providerInstanceId,
    nativeDriver:
      providerInstanceId === "codex" ||
      providerInstanceId === "codex-wsl" ||
      providerInstanceId === "codex_personal" ||
      providerInstanceId === "key_deepseek_fixture"
        ? "codex"
        : providerInstanceId === "claude"
          ? "claudeAgent"
          : providerInstanceId === "external"
            ? "opencode"
            : "acpRegistry",
  },
  cwd,
});

it.effect("prepares decision tool access only for the bound decision run Thread", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const request = prepareThread("codex");
    if (request.operation !== "thread.prepare") throw new Error("expected preparation");
    const prepare = (threadId: string) =>
      f.execute({
        ...request,
        identity: { ...request.identity, threadId },
        forMcp: true,
      });

    assert.deepEqual(yield* prepare("thread:root"), {});
    f.moveToProject(null);
    assert.deepEqual(yield* prepare("thread:root"), {});
    for (const kind of ["routing", "assessment"] as const) {
      f.setDecisionKind(kind);
      assert.deepEqual(yield* prepare("thread:root"), { decisionRun: true });
      assert.deepEqual(yield* prepare("thread:child"), {});
    }
  }).pipe(Effect.scoped),
);

it.effect("only the current lease's Codex threads receive the desktop tool config", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    assert.deepEqual(yield* f.execute(prepareThread("codex")), {
      config: { "mcp_servers.node_repl": { cwd: "/worktree" } },
    });
    f.connectKeyedCodex();
    assert.deepEqual(yield* f.execute(prepareThread("key_deepseek_fixture")), {
      config: {
        "mcp_servers.node_repl": {
          cwd: "/worktree",
          home: { path: "/profile/account/keys/fixture/codex", binaryPath: "/bin/codex" },
        },
      },
    });
    assert.deepEqual(yield* f.execute(prepareThread("codex_personal")), {
      config: { "mcp_servers.node_repl": { cwd: "/worktree", home: null } },
    });
    yield* Effect.flip(f.execute(prepareThread("codex", "previous-lease")));
  }).pipe(Effect.scoped),
);

it.effect("WSL threads receive no local Desktop Tools", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const cwd = "//wsl.localhost/Ubuntu/home/user/repo";
    const config = DISABLED_DESKTOP_TOOL_REPL_CONFIG;
    assert.deepEqual(yield* f.execute(prepareThread("codex", "lease", cwd)), { config });
    assert.deepEqual(yield* f.execute(prepareThread("codex-wsl")), { config });
    assert.deepEqual(yield* f.execute(prepareThread("claude", "lease", cwd)), {});
    assert.equal(f.desktopPreparations(), 0);
    const run = { ...codexTurn("run:wsl"), providerInstanceId: "codex-wsl" };
    f.bind(run);
    const call = request(run);
    if (call.operation !== "tool.call") throw new Error("Expected an application tool call");
    yield* f.execute({
      ...call,
      tool: "get_app_capabilities",
      desktopToolAttachment: { browserBackends: ["iab"], computerUse: true },
    });
    assert.deepEqual(f.caller().desktopTools, { kind: "wsl" });
  }).pipe(Effect.scoped),
);

it.effect("local non-Codex providers receive the workspace Environment and Desktop Tools", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const environment = { set: { WORKTREE_READY: "prepared" }, exclude: ["NODE_ENV"] };
    assert.deepEqual(yield* f.execute(prepareThread("claude")), { environment, desktopTools });
    assert.deepEqual(yield* f.execute(prepareThread("acp")), { environment, desktopTools });
    assert.deepEqual(yield* f.execute(prepareThread("external")), { environment });
    assert.deepEqual(yield* f.execute(prepareThread("claude", "lease", "/checkout")), {
      desktopTools,
    });
    assert.deepEqual(yield* f.execute(prepareThread("claude", "lease", null)), { desktopTools });
  }).pipe(Effect.scoped),
);

it.effect("a starting Codex Turn names its live Run and Session; ending needs only the lease", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const live = codexTurn("run:codex");
    f.bind(live);
    yield* f.execute(nativeTurn(live, "started"));
    yield* Effect.flip(f.execute(nativeTurn(codexTurn("run:unknown"), "started")));
    f.live.delete("run:codex");
    yield* f.execute(nativeTurn(live, "ended"));
    yield* Effect.flip(f.execute(nativeTurn({ ...live, runtimeGeneration: "old" }, "ended")));
    assert.deepEqual(f.desktopCalls, [
      {
        nativeThreadId: "codex-thread",
        nativeTurnId: "native-turn",
        threadId: "thread:child",
        runId: "run:codex",
        sessionId: "session",
        projectId: "current-project",
        phase: "started",
      },
      { nativeThreadId: "codex-thread", nativeTurnId: "native-turn", phase: "ended" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a Turn still running when its Runtime lease ends is lost with it", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const report = (runId: string, phase: "started" | "ended", nativeTurnId = runId) => ({
      ...nativeTurn(codexTurn(runId), phase),
      nativeTurnId,
      turnKey: runId,
    });
    for (const runId of ["run:finished", "run:running"]) {
      f.bind(codexTurn(runId));
      yield* f.execute(report(runId, "started"));
    }
    // Codex can carry a Turn on under another id. Its end is still that Turn's end.
    yield* f.execute(report("run:finished", "ended", "run:finished-continued"));
    yield* f.close;
    assert.deepEqual(f.desktopCalls.slice(2), [
      {
        nativeThreadId: "codex-thread",
        nativeTurnId: "run:finished-continued",
        phase: "ended",
      },
      { nativeThreadId: "codex-thread", nativeTurnId: "run:running", phase: "lost" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a Turn that is starting when its Runtime lease ends does not stay behind", () =>
  Effect.gen(function* () {
    const starting = yield* Deferred.make<void>();
    const follow = yield* Deferred.make<void>();
    const f = yield* makeFixture({
      startingTurn: Deferred.succeed(starting, undefined).pipe(
        Effect.andThen(Deferred.await(follow)),
      ),
    });
    const identity = codexTurn("run:starting");
    f.bind(identity);
    const start = yield* f.execute(nativeTurn(identity, "started")).pipe(Effect.forkChild);
    yield* Deferred.await(starting);
    yield* f.close;
    yield* Deferred.succeed(follow, undefined);
    yield* Fiber.join(start);
    assert.strictEqual(f.desktopCalls.at(-1)?.phase, "lost");
  }).pipe(Effect.scoped),
);

it.effect("standing work instructions follow only the root Agent's verified role", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const root = { ...turn("run:root"), threadId: "thread:root" };
    f.bind(root);
    const prepare = (identity: AgentHostTurnIdentity) =>
      f
        .execute(prepareTurn(identity))
        .pipe(Effect.map((response) => (response as { instructions: string }).instructions));
    assert.notInclude(yield* prepare(root), decisionRunInstructions.routing);
    assert.notInclude(yield* prepare(root), MANAGED_SESSION_INSTRUCTIONS);
    // Only the Agent the person reads is told where its chat keeps the views it draws.
    assert.include(yield* prepare(root), "attachments/views/");
    assert.notInclude(yield* prepare(turn()), "attachments/views/");
    f.setManaged(true);
    assert.include(yield* prepare(root), MANAGED_SESSION_INSTRUCTIONS);
    assert.notInclude(yield* prepare(turn()), MANAGED_SESSION_INSTRUCTIONS);
    assert.notInclude(yield* prepare(root), decisionRunInstructions.routing);
    f.setManaged(false);
    f.moveToProject(null);
    f.setDecisionKind("routing");
    assert.include(yield* prepare(root), decisionRunInstructions.routing);
    f.setDecisionKind("assessment");
    const assessment = yield* prepare(root);
    assert.include(assessment, decisionRunInstructions.assessment);
    assert.notInclude(assessment, decisionRunInstructions.routing);
    assert.notInclude(assessment, MANAGED_SESSION_INSTRUCTIONS);
    assert.notInclude(yield* prepare(root), MANAGED_SESSION_INSTRUCTIONS);
  }).pipe(Effect.scoped),
);

it.effect("the Profile's Agent instructions end every turn's instructions, read per turn", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const prepare = Effect.gen(function* () {
      const response = yield* f.execute(prepareTurn());
      return (response as { instructions: string }).instructions;
    });
    const defaults = yield* prepare;
    const recipient = {
      providerInstanceId: frame.providerInstanceId,
      guidance: { nodex: true, personal: true, directsWork: false },
      describeTarget: () => null,
    };
    assert.isTrue(
      defaults.endsWith(renderPersonalInstructions(DEFAULT_AGENT_INSTRUCTIONS_SETTINGS, recipient)),
    );
    const settings: AgentInstructionsSettings = {
      instructions: [{ ...newTextInstruction("brevity"), text: "Keep answers short." }],
    };
    f.setAgentInstructions(settings);
    const edited = yield* prepare;
    assert.include(edited, "Keep answers short.");
    assert.isTrue(edited.endsWith(renderPersonalInstructions(settings, recipient)));
  }).pipe(Effect.scoped),
);

it.effect(
  "delivers enabled hand-offs and reviews to a lead chat and withholds them from delegated tasks and side chats",
  () =>
    Effect.gen(function* () {
      let modelOn = true;
      const side = { ...turn("run:side"), threadId: "thread:side" };
      const f = yield* makeFixture({
        sideChatRootThreadId: side.threadId,
        instructionProviders: (ids) =>
          Effect.sync(() =>
            ids.includes("deepseek")
              ? [
                  {
                    instanceId: "deepseek",
                    driver: "codex",
                    displayName: "DeepSeek",
                    enabled: true,
                    installed: true,
                    models: [
                      {
                        slug: "deepseek-v4",
                        name: "DeepSeek V4",
                        isCustom: false,
                        capabilities: null,
                        policy: { on: modelOn, switchOn: modelOn, spendsCredit: false },
                      },
                    ],
                  },
                ]
              : [],
          ),
      });
      const root = { ...turn("run:root"), threadId: "thread:root" };
      f.bind(root);
      f.live.set(side.runId!, {
        ...proofOf(side),
        rootThreadId: side.threadId,
        guidance: { nodex: true, personal: true, directsWork: false },
      });
      const target = { providerInstanceId: "deepseek", model: "deepseek-v4", options: {} };
      f.setAgentInstructions({
        instructions: [
          newHandOffInstruction(target, "hand-off"),
          newReviewInstruction(target, "review"),
          { ...newTextInstruction("brevity"), text: "Keep answers short." },
        ],
      });
      const lead = (yield* f.execute(prepareTurn(root))) as { instructions: string };
      const headings = ["### Hand off work to DeepSeek", "### Independent review by DeepSeek"];
      for (const heading of headings) assert.include(lead.instructions, heading);
      for (const chat of [turn(), side]) {
        const response = (yield* f.execute(prepareTurn(chat))) as { instructions: string };
        for (const heading of headings) assert.notInclude(response.instructions, heading);
        assert.include(response.instructions, "Keep answers short.");
      }
      // A session prewarmed for a chat's next turn launches with what that turn would receive.
      const prewarmed = (directsWork: boolean) => {
        const request = prepareThread("acp");
        if (request.operation !== "thread.prepare") throw new Error("expected preparation");
        return f.execute({
          ...request,
          identity: { ...request.identity, threadId: root.threadId },
          prewarm: {
            rootThreadId: root.threadId,
            guidance: { nodex: true, personal: true, directsWork },
          },
        }) as Effect.Effect<{ launch: { instructions: string } }, unknown>;
      };
      const personal = (instructions: string) =>
        instructions.slice(instructions.indexOf("## Your instructions"));
      const warmLead = (yield* prewarmed(true)).launch.instructions;
      assert.equal(personal(warmLead), personal(lead.instructions));
      for (const heading of headings) assert.include(warmLead, heading);
      const warmTask = (yield* prewarmed(false)).launch.instructions;
      for (const heading of headings) assert.notInclude(warmTask, heading);
      assert.include(warmTask, "Keep answers short.");
      modelOn = false;
      const modelOff = (yield* f.execute(prepareTurn(root))) as { instructions: string };
      assert.notInclude(modelOff.instructions, "### Hand off work to DeepSeek");
      assert.include(modelOff.instructions, "Keep answers short.");
    }).pipe(Effect.scoped),
);

it.effect("binds the managed Run to its proved inbound before tools execute", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.setManaged(true);
    yield* f.execute(prepareTurn());
    assert.isFalse(f.coreWrites.some(({ intent }) => intent.kind === "bind_chat_inbound"));
    const root = { ...turn(), threadId: "thread:root" };
    f.bind(root);
    yield* f.execute(prepareTurn(root));
    const binding = f.coreWrites.find((input) => input.intent.kind === "bind_chat_inbound")?.intent;
    assert.equal(binding?.kind, "bind_chat_inbound");
    if (binding?.kind !== "bind_chat_inbound") throw new Error("No inbound binding");
    assert.equal(binding.delivery_id, "message");
    assert.equal(binding.run_id, "run:one");
    yield* f.execute(request(root));
    assert.equal(readHostedAppToolSessionContext(f.caller()!)?.inboundMessageId, "message");
  }),
);

it.effect("credential failure refuses Agent preparation before exposing CLI access", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.failAttribution();
    const identity = codexTurn("run:one");
    f.bind(identity);
    const result = yield* Effect.result(f.execute(prepareTurn(identity)));
    assert.equal(result._tag, "Failure");
    assert.isEmpty(f.attributions);
    assert.lengthOf(f.recordedRuns, 1);
  }),
);

it.effect("composer skill roots follow local Desktop Tools readiness", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const list = (provider: string, cwd: string | null = null) => {
      const request = prepareThread(provider, "lease", cwd);
      if (request.operation !== "thread.prepare") throw new Error("expected preparation");
      return f.execute({
        type: "host.request",
        id: "skills",
        operation: "desktop.skill-roots",
        cwd: request.cwd,
        identity: request.identity,
      });
    };
    assert.deepEqual(yield* list("claude"), desktopTools.pluginRoots);
    assert.deepEqual(yield* list("acp"), desktopTools.pluginRoots);
    assert.deepEqual(yield* list("codex"), []);
    assert.deepEqual(yield* list("external"), []);
    assert.deepEqual(yield* list("claude", "//wsl.localhost/Ubuntu/home/user/repo"), []);
    f.disableDesktopTools();
    assert.deepEqual(yield* list("claude"), []);
  }).pipe(Effect.scoped),
);

it.effect("Claude desktop preparation requires both driver identities and the current lease", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.flip(f.execute(prepareThread("claude", "old-lease")));
    const mismatched = prepareThread("acp");
    if (mismatched.operation !== "thread.prepare") throw new Error("expected preparation");
    yield* f.execute({
      ...mismatched,
      identity: { ...mismatched.identity, nativeDriver: "claudeAgent" },
    });
    const claude = prepareThread("claude");
    if (claude.operation !== "thread.prepare") throw new Error("expected preparation");
    yield* f.execute({ ...claude, identity: { ...claude.identity, nativeDriver: "codex" } });
    assert.equal(f.desktopPreparations(), 0);
    yield* f.execute(claude);
    assert.equal(f.desktopPreparations(), 1);
  }).pipe(Effect.scoped),
);

it.effect(
  "failed Claude desktop preparation retains the workspace Environment and logs no launch values",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const logs: unknown[] = [];
      f.failDesktopTools();
      const result = yield* f.execute(prepareThread("claude")).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make((entry) => {
              logs.push(entry.message);
            }),
          ]),
        ),
      );
      assert.deepEqual(result, {
        environment: { set: { WORKTREE_READY: "prepared" }, exclude: ["NODE_ENV"] },
      });
      assert.deepEqual(logs, [["Desktop tools are unavailable for the Thread"]]);
    }).pipe(Effect.scoped),
);

it.effect("unavailable Claude desktop tools do not change Environment preparation", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.disableDesktopTools();
    assert.deepEqual(yield* f.execute(prepareThread("claude")), {
      environment: { set: { WORKTREE_READY: "prepared" }, exclude: ["NODE_ENV"] },
    });
    assert.deepEqual(yield* f.execute(prepareThread("claude", "lease", null)), {});
  }).pipe(Effect.scoped),
);

it.effect("Desktop Tool turns retain start authorization and lease-only completion", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const identity: AgentHostTurnIdentity = {
      ...turn("run:claude"),
      providerInstanceId: "claude",
      nativeThreadRef: {
        driver: "claudeAgent",
        nativeId: "c40ae828-c6b0-47fe-b5a4-eaf624a1f9f4",
        strength: "strong",
      },
    };
    const started = {
      ...nativeTurn(identity, "started"),
      nativeThreadId: "desktop-session",
      nativeTurnId: "turn:attempt:claude",
    } as const;
    yield* Effect.flip(f.execute(started));
    f.bind(identity);
    yield* f.execute(started);
    f.live.delete("run:claude");
    const ended = {
      ...nativeTurn(identity, "ended"),
      nativeThreadId: "desktop-session",
      nativeTurnId: "turn:attempt:claude",
    } as const;
    yield* f.execute(ended);
    yield* Effect.flip(
      f.execute({ ...ended, identity: { ...identity, runtimeGeneration: "old" } }),
    );
    assert.deepEqual(f.desktopCalls, [
      {
        nativeThreadId: "desktop-session",
        nativeTurnId: "turn:attempt:claude",
        threadId: identity.threadId,
        runId: identity.runId,
        sessionId: "session",
        projectId: "current-project",
        phase: "started",
      },
      {
        nativeThreadId: "desktop-session",
        nativeTurnId: "turn:attempt:claude",
        phase: "ended",
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("Desktop activity is forwarded only for the live attempt and uses its proved root", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const identity = turn();
    const report = {
      ...nativeTurn(identity, "started"),
      phase: "activity",
      activity: {
        kind: "browser-use",
        surface: { backend: "iab", browserId: "browser", openTabIds: ["1"] },
      },
    } as const;
    yield* Effect.flip(f.execute({ ...report, identity: { ...identity, attemptId: "retired" } }));
    yield* Effect.flip(
      f.execute({ ...report, identity: { ...identity, runtimeGeneration: "old" } }),
    );
    yield* f.execute(report);
    assert.deepEqual(f.pipReports, [
      {
        source: {
          kind: "runtime",
          runtimeId: "runtime",
          generation: "lease",
          threadId: identity.threadId,
          runId: identity.runId,
          attemptId: identity.attemptId,
        },
        desktopSessionId: report.nativeThreadId,
        turnId: report.nativeTurnId,
        turnKey: report.nativeTurnId,
        taskId: "thread:root",
        ...report.activity,
      },
    ]);
    f.live.delete(identity.runId);
    yield* Effect.flip(f.execute(report));
    yield* f.close;
    assert.deepEqual(f.retiredLeases, [{ runtimeId: "runtime", generation: "lease" }]);
    assert.lengthOf(f.pipReports, 1);
  }).pipe(Effect.scoped),
);
