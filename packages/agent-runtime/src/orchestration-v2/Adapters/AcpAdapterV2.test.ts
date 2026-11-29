import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import {
  extractCopilotSubagentUpdate,
  makeCopilotSubagentRouting,
  normalizeDevinSessionUpdate,
  normalizeDevinToolCall,
  extractDevinSubagentUpdate,
  extractDroidElicitationForm,
} from "@nodex/provider-acp-registry/testing";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2RuntimeRequest,
} from "@nodex/runtime-contracts";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { resolveSelfInvocation } from "@nodex/runtime-shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpProtocol from "effect-acp/protocol";
import type * as EffectAcpSchema from "effect-acp/compat";
import { expect } from "vite-plus/test";

import * as TestProviderHost from "@nodex/provider-testing/TestProviderHost";
import {
  ACP_MCP_TOOL_EXPOSURE_ENV,
  MCP_TOOL_EXPOSURE_HEADER,
} from "@nodex/runtime-shared/nodexAppMcp";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as AcpSessionRuntime from "@nodex/provider-acp/server/AcpSessionRuntime";
import {
  ACP_SESSION_MODE_OPTION_ID,
  ACP_EMPTY_OPTION_VALUE,
  acpOptionSelectionValue,
  acpProviderOptionDescriptors,
} from "@nodex/provider-acp/server/sessionConfig";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import {
  AcpProviderCapabilitiesV2,
  acpProviderItemNativeId,
  acpScopedNativeId,
  acpCarryoverTerminalShouldClearContinuation,
  acpPostSettleContinuationOfferEvidence,
  acpIsAppOwnedWakeTurn,
  acpPostSettleMonitorPromptShouldSuppress,
  acpPostSettleWakeEvidence,
  acpPostSettleWakeShouldBuffer,
  acpProjectedCommandExitCode,
  acpToolCallFileChanges,
  acpTurnStartShouldPreserveContinuation,
  makeAcpAdapterV2,
  type AcpAdapterV2ExtensionContext,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
  type AcpAdapterV2SubagentUpdate,
} from "@nodex/provider-acp/server/adapter";

import {
  acpRegistryPromptFailure,
  registerMistralVibeAcpExtensions,
} from "@nodex/provider-acp-registry/testing";

import {
  extractClaudeSubagentUpdate,
  extractClaudeSubagentSessionEvent,
  isClaudeProvisionalSubagentTool,
} from "../../../vendor/provider-acp-registry/src/server/claudeAcp.ts";
import { SIDE_CHAT_DEVELOPER_INSTRUCTIONS } from "../../nodex/SideChat.ts";
import { ASYNC_WAIT_TIMEOUT_MS, STANDARD_TEST_TIMEOUT_MS } from "../../testUtils/testTimeouts.ts";

const layerHost = TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer));

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  layerHost,
);
const ACP_TEST_DRIVER = ProviderDriverKind.make("acp-test");
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

describe("acpProjectedCommandExitCode", () => {
  const successOutput = { type: "Bash", exit_code: 0 };
  const failedOutput = { type: "Bash", exit_code: 1 };

  it("omits exit codes for non-terminal and interrupted tool statuses", () => {
    assert.equal(acpProjectedCommandExitCode("pending", successOutput), undefined);
    assert.equal(acpProjectedCommandExitCode("running", successOutput), undefined);
    assert.equal(acpProjectedCommandExitCode("interrupted", successOutput), undefined);
  });

  it("projects real exit codes only for completed and failed tools", () => {
    assert.equal(acpProjectedCommandExitCode("completed", successOutput), 0);
    assert.equal(acpProjectedCommandExitCode("completed", failedOutput), 1);
    assert.equal(acpProjectedCommandExitCode("failed", failedOutput), 1);
    assert.equal(acpProjectedCommandExitCode("completed", {}), undefined);
  });
});

describe("acpToolCallFileChanges", () => {
  it("measures each ACP v1 file from its two sides, with a new file's content as written", () => {
    assert.deepEqual(
      acpToolCallFileChanges([
        { type: "diff", path: "/repo/new.txt", oldText: null, newText: "hello\n" },
        { type: "diff", path: "/repo/a.ts", oldText: "a\nb\nc\n", newText: "a\nB\nc\n" },
        { type: "diff", path: "/repo/same.ts", oldText: "x\n", newText: "x\n" },
      ]),
      [
        {
          operation: "add",
          path: "/repo/new.txt",
          diff: "hello\n",
          additions: 1,
          deletions: 0,
        },
        {
          operation: "modify",
          path: "/repo/a.ts",
          diff: "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n",
          additions: 1,
          deletions: 1,
        },
      ],
    );
  });

  it("keeps an ACP v2 change's declared identity and measures it from the shared patch", () => {
    assert.deepEqual(
      acpToolCallFileChanges([
        {
          type: "diff",
          changes: [
            { operation: "modify", path: "/repo/a.ts", mimeType: "text/typescript" },
            { operation: "add", path: "/repo/b.ts" },
            { operation: "modify", path: "/repo/logo.png", fileType: "binary" },
          ],
          patch: {
            format: "git_patch",
            text: [
              "diff --git a/repo/a.ts b/repo/a.ts",
              "--- a/repo/a.ts",
              "+++ b/repo/a.ts",
              "@@ -1 +1 @@",
              "-old",
              "+new",
              "diff --git a/repo/b.ts b/repo/b.ts",
              "new file mode 100644",
              "--- /dev/null",
              "+++ b/repo/b.ts",
              "@@ -0,0 +1 @@",
              "+created",
              "",
            ].join("\n"),
          },
        },
      ]),
      [
        {
          operation: "modify",
          path: "/repo/a.ts",
          mimeType: "text/typescript",
          diff: "@@ -1 +1 @@\n-old\n+new\n",
          additions: 1,
          deletions: 1,
        },
        { operation: "add", path: "/repo/b.ts", diff: "created\n", additions: 1, deletions: 0 },
        { operation: "modify", path: "/repo/logo.png", fileType: "binary" },
      ],
    );
  });

  it("keeps a rewrite too large to diff cheaply without inventing counts", () => {
    const lines = (prefix: string) =>
      Array.from({ length: 2_000 }, (_, index) => `${prefix} ${index}`).join("\n");
    assert.deepEqual(
      acpToolCallFileChanges([
        { type: "diff", path: "/repo/big.ts", oldText: lines("old"), newText: lines("new") },
      ]),
      [{ operation: "modify", path: "/repo/big.ts" }],
    );
  });
});

describe("ACP continuation ownership", () => {
  it("preserves a continuation offered during non-buffered carryover handling", () => {
    assert.isFalse(
      acpCarryoverTerminalShouldClearContinuation({
        continuationOffered: true,
        wakeBufferLength: 0,
      }),
    );
    assert.isFalse(
      acpCarryoverTerminalShouldClearContinuation({
        continuationOffered: false,
        wakeBufferLength: 1,
      }),
    );
    assert.isTrue(
      acpCarryoverTerminalShouldClearContinuation({
        continuationOffered: false,
        wakeBufferLength: 0,
      }),
    );
  });

  it("preserves only user-raced offers that still own buffered wake traffic", () => {
    assert.isTrue(
      acpTurnStartShouldPreserveContinuation({
        continuationRequested: true,
        isContinuationTurn: false,
        wakeBufferLength: 1,
      }),
    );
    assert.isFalse(
      acpTurnStartShouldPreserveContinuation({
        continuationRequested: true,
        isContinuationTurn: false,
        wakeBufferLength: 0,
      }),
    );
    assert.isFalse(
      acpTurnStartShouldPreserveContinuation({
        continuationRequested: true,
        isContinuationTurn: true,
        wakeBufferLength: 1,
      }),
    );
  });
});

const taskkillPlatformError = (method: string) =>
  PlatformError.systemError({ _tag: "Unknown", module: "taskkill-test", method });

function makeTaskkillSpawner(input: {
  readonly exitCode?: number;
  readonly exitFailure?: boolean;
  readonly output?: string;
  readonly outputFailure?: boolean;
  readonly spawnFailure?: boolean;
  readonly commands?: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }>;
}) {
  return ChildProcessSpawner.make((command) => {
    const value = command as unknown as {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    };
    input.commands?.push({ command: value.command, args: value.args });
    if (input.spawnFailure === true) return Effect.fail(taskkillPlatformError("spawn"));
    const output = input.outputFailure
      ? Stream.fail(taskkillPlatformError("output"))
      : Stream.encodeText(Stream.make(input.output ?? ""));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1234),
        exitCode: input.exitFailure
          ? Effect.fail(taskkillPlatformError("exitCode"))
          : Effect.succeed(ChildProcessSpawner.ExitCode(input.exitCode ?? 0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: output,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const waitForProcesses = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    while (!pids.every(processExists)) {
      yield* Effect.sleep("10 millis");
    }
  }).pipe(Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS));

const waitForProcessesToExit = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    while (pids.some(processExists)) {
      yield* Effect.sleep("10 millis");
    }
  }).pipe(Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS));

function linuxProcessStart(pid: number): string | undefined {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const commandEnd = stat.lastIndexOf(")");
    return commandEnd < 0
      ? undefined
      : stat
          .slice(commandEnd + 2)
          .trim()
          .split(/\s+/)[19];
  } catch {
    return undefined;
  }
}

function cleanupPublishedDetachedFixture(path: string): void {
  let published: Array<number>;
  try {
    published = NodeFS.readFileSync(path, "utf8")
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter((pid) => Number.isSafeInteger(pid) && pid > 1);
  } catch {
    return;
  }
  const roots = published.filter((pid) => {
    try {
      return NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(path);
    } catch {
      return false;
    }
  });
  const owned = new Map<number, string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const pid = pending.shift();
    if (pid === undefined || owned.has(pid)) continue;
    const start = linuxProcessStart(pid);
    if (start === undefined) continue;
    owned.set(pid, start);
    try {
      pending.push(
        ...NodeFS.readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map(Number),
      );
    } catch {
      // The process already exited.
    }
  }
  for (const [pid, start] of [...owned.entries()].toReversed()) {
    if (linuxProcessStart(pid) !== start) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The exact fixture process already exited.
    }
  }
}

const waitForPublishedProcessIds = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  count: number,
) =>
  Effect.gen(function* () {
    while (true) {
      const ids = (yield* fileSystem.readFileString(path))
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
      if (ids.length === count && ids.every((pid) => Number.isSafeInteger(pid) && pid > 1)) {
        return ids;
      }
      yield* Effect.sleep("10 millis");
    }
  }).pipe(Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS));

function makeMockRuntime(input: {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly mockAgentPath: string;
  readonly customModels?: ReadonlyArray<string>;
  readonly environment?:
    | Readonly<Record<string, string>>
    | ((runtimeOrdinal: number) => Readonly<Record<string, string>>);
  readonly protocolEvents?: Queue.Queue<EffectAcpProtocol.AcpProtocolLogEvent>;
  readonly cancelBehavior?: AcpSessionRuntime.AcpSessionRuntimeOptions["cancelBehavior"];
  readonly ownDescendantProcessGroups?: boolean;
  readonly ownDetachedProcessGroup?: boolean;
  readonly processGroupPlatform?: NodeJS.Platform;
  readonly processGroupTerminationGrace?: Duration.Input;
  readonly linuxCgroupController?: AcpSessionRuntime.AcpSessionRuntimeOptions["linuxCgroupController"];
  readonly posixProcessTreeController?: AcpSessionRuntime.AcpSessionRuntimeOptions["posixProcessTreeController"];
  readonly windowsProcessTreeTerminator?: AcpSessionRuntime.AcpSessionRuntimeOptions["windowsProcessTreeTerminator"];
  readonly wrapCancel?: (
    cancel: AcpSessionRuntime.AcpSessionRuntime["Service"]["cancel"],
  ) => AcpSessionRuntime.AcpSessionRuntime["Service"]["cancel"];
  readonly wrapOutgoingResponse?: (
    onOutgoingResponse: NonNullable<AcpAdapterV2RuntimeInput["onOutgoingResponse"]>,
  ) => NonNullable<AcpAdapterV2RuntimeInput["onOutgoingResponse"]>;
  readonly wrapRuntime?: (
    runtime: AcpSessionRuntime.AcpSessionRuntime["Service"],
    runtimeOrdinal: number,
  ) => AcpSessionRuntime.AcpSessionRuntime["Service"];
}): AcpAdapterV2Flavor["makeRuntime"] {
  let runtimeOrdinal = 0;
  return (runtimeInput) =>
    Effect.gen(function* () {
      runtimeOrdinal += 1;
      const protocolEvents = input.protocolEvents;
      const protocolLogging =
        protocolEvents === undefined
          ? runtimeInput.protocolLogging
          : {
              ...runtimeInput.protocolLogging,
              logIncoming: true,
              logOutgoing: true,
              logger: (event: EffectAcpProtocol.AcpProtocolLogEvent) =>
                Queue.offer(protocolEvents, event).pipe(
                  Effect.andThen(runtimeInput.protocolLogging.logger?.(event) ?? Effect.void),
                  Effect.asVoid,
                ),
            };
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          ...(input.customModels === undefined ? {} : { customModels: input.customModels }),
          ...(input.cancelBehavior === undefined ? {} : { cancelBehavior: input.cancelBehavior }),
          ...(input.ownDetachedProcessGroup === undefined
            ? {}
            : { ownDetachedProcessGroup: input.ownDetachedProcessGroup }),
          ...(input.ownDescendantProcessGroups === undefined
            ? {}
            : { ownDescendantProcessGroups: input.ownDescendantProcessGroups }),
          ...(input.ownDetachedProcessGroup === true
            ? { processGroupPlatform: input.processGroupPlatform ?? "linux" }
            : {}),
          ...(input.processGroupTerminationGrace === undefined
            ? {}
            : { processGroupTerminationGrace: input.processGroupTerminationGrace }),
          ...(input.linuxCgroupController === undefined
            ? {}
            : { linuxCgroupController: input.linuxCgroupController }),
          ...(input.posixProcessTreeController === undefined
            ? {}
            : { posixProcessTreeController: input.posixProcessTreeController }),
          ...(input.windowsProcessTreeTerminator === undefined
            ? {}
            : { windowsProcessTreeTerminator: input.windowsProcessTreeTerminator }),
          protocolLogging,
          spawn: {
            command: process.execPath,
            args: [input.mockAgentPath],
            cwd: runtimeInput.cwd,
            env: {
              NODEX_ACP_SESSION_LIFECYCLE: "1",
              ...(typeof input.environment === "function"
                ? input.environment(runtimeOrdinal)
                : input.environment),
            },
          },
          authMethodId: "test",
          ...(input.wrapOutgoingResponse === undefined ||
          runtimeInput.onOutgoingResponse === undefined
            ? {}
            : {
                onOutgoingResponse: input.wrapOutgoingResponse(runtimeInput.onOutgoingResponse),
              }),
        }).pipe(
          Layer.provide(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
          ),
        ),
      );
      const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
      const wrapped = {
        ...runtime,
        ...(input.wrapCancel === undefined ? {} : { cancel: input.wrapCancel(runtime.cancel) }),
      };
      return input.wrapRuntime?.(wrapped, runtimeOrdinal) ?? wrapped;
    });
}

function rawProtocolMethod(event: EffectAcpProtocol.AcpProtocolLogEvent): string | undefined {
  if (event.stage !== "raw" || typeof event.payload !== "string") return undefined;
  for (const line of event.payload.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const decoded = Option.getOrUndefined(decodeUnknownJson(trimmed));
    if (typeof decoded === "object" && decoded !== null && "method" in decoded) {
      const method = (decoded as { readonly method?: unknown }).method;
      if (typeof method === "string") return method;
    }
  }
  return undefined;
}

function rawProtocolRequest(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
): { readonly method?: unknown; readonly params?: unknown } | undefined {
  if (event.stage !== "raw" || typeof event.payload !== "string") return undefined;
  for (const line of event.payload.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const decoded = Option.getOrUndefined(decodeUnknownJson(trimmed));
    if (typeof decoded === "object" && decoded !== null && "method" in decoded) {
      return decoded;
    }
  }
  return undefined;
}

function rawProtocolRequestParam(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
  key: string,
): unknown {
  const params = rawProtocolRequest(event)?.params;
  return typeof params === "object" && params !== null ? Reflect.get(params, key) : undefined;
}

function rawProtocolPromptText(event: EffectAcpProtocol.AcpProtocolLogEvent): string {
  const prompt = rawProtocolRequestParam(event, "prompt");
  if (!Array.isArray(prompt)) return "";
  return prompt
    .flatMap((block) =>
      typeof block === "object" &&
      block !== null &&
      Reflect.get(block, "type") === "text" &&
      typeof Reflect.get(block, "text") === "string"
        ? [Reflect.get(block, "text") as string]
        : [],
    )
    .join("\n");
}

const pollProtocolMethods = (events: Queue.Queue<EffectAcpProtocol.AcpProtocolLogEvent>) =>
  Effect.gen(function* () {
    const methods: string[] = [];
    let polled = 0;
    let event = yield* Queue.poll(events);
    while (Option.isSome(event) && polled < 256) {
      polled += 1;
      const method = rawProtocolMethod(event.value);
      if (method !== undefined) methods.push(method);
      event = yield* Queue.poll(events);
    }
    return methods;
  });

function makeTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly instanceId: ProviderInstanceId;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  readonly now: DateTime.Utc;
  readonly ordinal?: number;
  readonly modelSelection?: ModelSelection;
  /** agent+provider marks a post-settle continuation attach (drains wakeBuffer). */
  readonly messageCreatedBy?: "user" | "agent";
  readonly messageCreationSource?: "web" | "mobile" | "mcp" | "provider" | "server";
  readonly messageText?: string;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  const ordinal = input.ordinal ?? 1;
  const suffix = `${input.threadId}:${ordinal}`;
  const modelSelection =
    input.modelSelection ?? ({ instanceId: input.instanceId, model: "default" } as const);
  return {
    appThread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: ProjectId.make(`project:${input.threadId}`),
      title: "ACP adapter test",
      providerInstanceId: input.instanceId,
      modelSelection,
      runtimeMode: input.runtimePolicy.runtimeMode,
      interactionMode: input.runtimePolicy.interactionMode,
      branch: null,
      worktreePath: null,
      activeProviderThreadId: input.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId: input.threadId,
    runId: RunId.make(`run:${suffix}`),
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make(`attempt:${suffix}`),
    rootNodeId: NodeId.make(`node:${suffix}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message:${suffix}`),
      text: input.messageText ?? "test prompt",
      attachments: [],
    },
    modelSelection,
    runtimePolicy: input.runtimePolicy,
  };
}

describe("AcpAdapterV2", () => {
  it.effect(
    "guards first and later side commands without changing the source's native commands",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("acp-side-command-policy");
        const sourceThreadId = ThreadId.make("acp-side-command-source");
        const sideThreadId = ThreadId.make("acp-side-command-child");
        const prompts: EffectAcpSchema.PromptRequest["prompt"][] = [];
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
                new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
              ),
              wrapRuntime: (runtime) => ({
                ...runtime,
                prompt: (payload, options) =>
                  Effect.sync(() => {
                    prompts.push(payload.prompt);
                  }).pipe(Effect.andThen(runtime.prompt(payload, options))),
              }),
            }),
          },
        });
        const modelSelection = { instanceId, model: "default" };
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const runtime = yield* adapter.openSession({
          threadId: sourceThreadId,
          providerSessionId: ProviderSessionId.make("acp-side-command-session"),
          modelSelection,
          runtimePolicy,
        });
        const source = yield* runtime.ensureThread({
          threadId: sourceThreadId,
          modelSelection,
          runtimePolicy,
        });
        const child = yield* runtime.forkThread({
          sourceProviderThread: source,
          targetThreadId: sideThreadId,
        });
        for (const request of [
          { threadId: sideThreadId, providerThread: child, side: true, ordinal: 1 },
          { threadId: sideThreadId, providerThread: child, side: true, ordinal: 2 },
          { threadId: sourceThreadId, providerThread: source, side: false, ordinal: 1 },
        ]) {
          const input = makeTurnInput({
            ...request,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            messageText: "/audit src",
          });
          yield* runtime.startTurn({
            ...input,
            appThread: {
              ...input.appThread,
              ...(request.side
                ? { sideChat: { sourceThreadId, sourceRunId: null, nativeFork: true } }
                : {}),
            },
            hostInstructions: request.side
              ? SIDE_CHAT_DEVELOPER_INSTRUCTIONS
              : "Use the current source context.",
          });
          yield* runtime.events.pipe(
            Stream.filter((event) => event.type === "turn.terminal"),
            Stream.take(1),
            Stream.runDrain,
          );
        }
        assert.equal(prompts.length, 3);
        for (const prompt of prompts.slice(0, 2)) {
          const first = prompt[0];
          assert.equal(first?.type, "text");
          if (first?.type !== "text") return yield* Effect.die("Missing guarded request");
          assert.include(first.text, SIDE_CHAT_DEVELOPER_INSTRUCTIONS);
          assert.include(first.text, "<user_request>\n/audit src\n</user_request>");
        }
        assert.deepEqual(prompts[2]?.[0], { type: "text", text: "/audit src" });
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect.each([
    { kind: "supported", advertised: true, errorCode: undefined, succeeds: true },
    { kind: "unadvertised", advertised: false, errorCode: undefined, succeeds: true },
    { kind: "unimplemented", advertised: true, errorCode: -32601, succeeds: true },
    { kind: "already removed", advertised: true, errorCode: -32002, succeeds: true },
    { kind: "provider failure", advertised: true, errorCode: -32603, succeeds: false },
  ])("discards only the selected native child when ACP deletion is $kind", (testCase) =>
    Effect.gen(function* () {
      const sourceId = "native-acp-source";
      const childId = "native-acp-side";
      const histories = [new Set([sourceId, childId]), new Set([sourceId, childId])];
      const runtimeInputs: AcpAdapterV2RuntimeInput[] = [];
      const deleted: string[] = [];
      let released = 0;
      const instanceId = ProviderInstanceId.make("acp-discard-selected-instance");
      const threadId = ThreadId.make("acp-discard-side");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/selected-instance/workspace",
      });
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("provider-thread:acp-discard-side"),
        driver: ACP_TEST_DRIVER,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver: ACP_TEST_DRIVER, nativeId: childId, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: {
          providerThreadId: ProviderThreadId.make("provider-thread:acp-discard-source"),
        },
        createdAt: now,
        updatedAt: now,
      };
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: (input) =>
            Effect.gen(function* () {
              runtimeInputs.push(input);
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  released++;
                }),
              );
              return {
                initialize: () =>
                  Effect.succeed({
                    protocolVersion: 1,
                    agentCapabilities: {
                      ...(testCase.advertised ? { sessionCapabilities: { delete: {} } } : {}),
                    },
                  }),
                deleteSession: (sessionId: string) =>
                  Effect.gen(function* () {
                    deleted.push(sessionId);
                    if (testCase.errorCode !== undefined) {
                      return yield* new EffectAcpErrors.AcpRequestError({
                        code: testCase.errorCode,
                        errorMessage: testCase.kind,
                        method: "session/delete",
                      });
                    }
                    histories[0]!.delete(sessionId);
                    return {};
                  }),
                start: () => Effect.die("Discard must not activate a session"),
              } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];
            }),
        },
      });
      const result = yield* adapter.discardThread!({ providerThread, runtimePolicy }).pipe(
        Effect.exit,
      );
      assert.equal(Exit.isSuccess(result), testCase.succeeds);
      assert.deepEqual(deleted, testCase.advertised ? [childId] : []);
      assert.isTrue(histories[0]!.has(sourceId));
      assert.deepEqual([...histories[1]!], [sourceId, childId]);
      if (testCase.advertised && testCase.errorCode === undefined)
        assert.isFalse(histories[0]!.has(childId));
      assert.equal(released, 1);
      assert.equal(runtimeInputs[0]?.cwd, runtimePolicy.cwd);
      assert.equal(runtimeInputs[0]?.resumeSessionId, undefined);
      assert.deepEqual(runtimeInputs[0]?.mcpServers, []);
      assert.equal(runtimeInputs[0]?.processEnvironment, undefined);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it("maps complete Droid choice forms and preserves custom answers", () => {
    const request = {
      sessionId: "droid-session",
      mode: "form" as const,
      message: "Choose a storage mode",
      requestedSchema: {
        type: "object" as const,
        properties: {
          question_1: {
            type: "string",
            title: "Storage",
            description: "Where should data live?",
            oneOf: [
              { const: "option_1", title: "Local" },
              { const: "other", title: "Other" },
            ],
          },
          question_1_other: { type: "string" },
        },
        required: ["question_1"],
      },
    };
    const form = extractDroidElicitationForm(request);
    assert.isDefined(form);
    assert.deepEqual(
      form?.questions.map((question) => question.id),
      ["question_1"],
    );
    assert.deepEqual(
      form?.questions[0]?.options.map((choice) => choice.value),
      ["option_1"],
    );
    assert.deepEqual(form?.respond({ question_1: "option_1" }), {
      action: "accept",
      content: { question_1: "option_1" },
    });
    assert.deepEqual(form?.respond({ question_1: "A shared workspace" }), {
      action: "accept",
      content: { question_1: "other", question_1_other: "A shared workspace" },
    });
    assert.deepEqual(form?.respond({}), { action: "cancel" });
    assert.isUndefined(
      extractDroidElicitationForm({
        ...request,
        requestedSchema: { ...request.requestedSchema, required: [] },
      }),
    );
  });

  it("preserves empty and reserved-looking ACP choices without collisions", () => {
    const values = [
      "",
      ACP_EMPTY_OPTION_VALUE,
      "_nodex/value:literal",
      "ordinary",
      " padded ",
      " \t ",
    ];
    const descriptors = acpProviderOptionDescriptors({
      configOptions: [
        {
          id: "context",
          name: "Context",
          type: "select",
          currentValue: "",
          options: values.map((value) => ({ value, name: value || "Empty" })),
        },
      ],
      modeState: undefined,
    });
    const descriptor = descriptors[0];
    assert.equal(descriptor?.type, "select");
    if (descriptor?.type !== "select") return;
    assert.equal(descriptor.currentValue, ACP_EMPTY_OPTION_VALUE);
    assert.equal(new Set(descriptor.options.map((choice) => choice.id)).size, values.length);
    assert.deepEqual(
      descriptor.options.map((choice) => acpOptionSelectionValue(choice.id)),
      values,
    );
  });

  it.live.each([
    { api: "legacy", protocol: "v1" },
    { api: "config", protocol: "v1" },
    { api: "config", protocol: "v1-numeric2" },
    { api: "config", protocol: "v2" },
    { api: "both", protocol: "v1" },
  ])(
    "applies exact model IDs and reversible switches through $protocol $api",
    ({ api, protocol }) =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make(`model-${api}-${protocol}`);
        const threadId = ThreadId.make(`thread-model-${api}-${protocol}`);
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            customModels: ["custom-model", "rejected"],
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
                new URL("../../../scripts/acp-model-agent.ts", import.meta.url),
              ),
              environment: { NODEX_ACP_MODEL_API: api, NODEX_ACP_MODEL_PROTOCOL: protocol },
              customModels: ["custom-model", "rejected"],
              protocolEvents,
            }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "model-a" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(`session-${api}-${protocol}`),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        const contexts = ["", "nonempty", " nonempty ", "", "nonempty"];
        const contextDescriptor = acpProviderOptionDescriptors({
          configOptions: [
            {
              id: "context",
              name: "Context",
              type: "select",
              currentValue: "nonempty",
              options: ["", "nonempty", " nonempty "].map((value) => ({
                value,
                name: value || "Empty",
              })),
            },
          ],
          modeState: undefined,
        })[0];
        if (contextDescriptor?.type !== "select")
          return yield* Effect.die("Missing context choices");
        const models = ["model-b", "model-a", "auto", "default", "custom-model"];
        for (const [index, model] of models.entries()) {
          yield* Queue.clear(protocolEvents);
          const selection = {
            instanceId,
            model,
            ...(api === "legacy"
              ? {}
              : {
                  options: [
                    {
                      id: "context",
                      value: contextDescriptor.options.find(
                        (choice) => acpOptionSelectionValue(choice.id) === contexts[index],
                      )!.id,
                    },
                  ],
                }),
          };
          yield* runtime.startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now,
              ordinal: index + 1,
              modelSelection: selection,
            }),
          );
          const events = yield* runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          );
          const terminal = events.at(-1);
          assert.equal(
            terminal?.type === "turn.terminal" ? terminal.status : undefined,
            "completed",
          );
          const wire = yield* Queue.takeAll(protocolEvents);
          const requests = wire.filter((event) => event.direction === "outgoing");
          const method = api === "legacy" ? "session/set_model" : "session/set_config_option";
          const modelRequest = requests.find(
            (event) =>
              rawProtocolMethod(event) === method &&
              (api === "legacy" || rawProtocolRequestParam(event, "configId") === "model"),
          );
          assert.equal(
            rawProtocolRequestParam(modelRequest!, api === "legacy" ? "modelId" : "value"),
            model,
          );
          if (api !== "legacy") {
            const context = requests.find(
              (event) =>
                rawProtocolMethod(event) === method &&
                rawProtocolRequestParam(event, "configId") === "context",
            );
            assert.equal(rawProtocolRequestParam(context!, "value"), contexts[index]);
          }
        }
        yield* Queue.clear(protocolEvents);
        const rejected = yield* Effect.exit(
          runtime.startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now,
              ordinal: 6,
              modelSelection: { instanceId, model: "rejected" },
            }),
          ),
        );
        assert.isTrue(Exit.isFailure(rejected));
        assert.notInclude(yield* pollProtocolMethods(protocolEvents), "session/prompt");
      }).pipe(Effect.timeout(STANDARD_TEST_TIMEOUT_MS), Effect.provide(layerTest), Effect.scoped),
  );

  // A v2 select option must offer a value, so only v1 can advertise an empty model catalog.
  it.live.each([
    { api: "none", protocol: "v1" },
    { api: "none", protocol: "v2" },
    { api: "config", protocol: "v1" },
    { api: "legacy", protocol: "v1" },
  ])(
    "distinguishes a startup model from an empty advertised $protocol $api catalog",
    ({ api, protocol }) =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make(`empty-${api}-${protocol}`);
        const threadId = ThreadId.make(`thread-empty-${api}-${protocol}`);
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            startupModelId: "default",
            customModels: ["custom-model"],
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
                new URL("../../../scripts/acp-model-agent.ts", import.meta.url),
              ),
              environment: {
                NODEX_ACP_MODEL_API: api,
                NODEX_ACP_MODEL_PROTOCOL: protocol,
                NODEX_ACP_MODEL_EMPTY_CATALOG: "1",
              },
              customModels: ["custom-model"],
              protocolEvents,
            }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: api === "none" ? "default" : "custom-model" };
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(`session-empty-${api}-${protocol}`),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            ordinal: 1,
            modelSelection,
          }),
        );
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        );
        const terminal = events.at(-1);
        assert.equal(terminal?.type === "turn.terminal" ? terminal.status : undefined, "completed");
        const methods = yield* pollProtocolMethods(protocolEvents);
        assert.include(methods, "session/prompt");
        if (api !== "none") {
          assert.include(
            methods,
            api === "legacy" ? "session/set_model" : "session/set_config_option",
          );
          return;
        }
        assert.notInclude(methods, "session/set_model");
        assert.notInclude(methods, "session/set_config_option");
        for (const model of ["custom-model", "auto", "model-a"]) {
          yield* Queue.clear(protocolEvents);
          assert.isTrue(
            Exit.isFailure(
              yield* runtime
                .startTurn(
                  makeTurnInput({
                    threadId,
                    providerThread,
                    instanceId,
                    runtimePolicy,
                    now: yield* DateTime.now,
                    ordinal: 2,
                    modelSelection: { instanceId, model },
                  }),
                )
                .pipe(Effect.exit),
            ),
          );
          assert.notInclude(yield* pollProtocolMethods(protocolEvents), "session/prompt");
        }
      }).pipe(Effect.timeout(STANDARD_TEST_TIMEOUT_MS), Effect.provide(layerTest), Effect.scoped),
  );

  it.live.each(["failed", "recovered", "completed", "cancelled"] as const)(
    "projects Mistral retry notices and their %s outcome",
    (outcome) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const instanceId = ProviderInstanceId.make(`vibe-retry-${outcome}`);
        const threadId = ThreadId.make(`thread-vibe-retry-${outcome}`);
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ProviderDriverKind.make("acpRegistry"),
            capabilities: AcpProviderCapabilitiesV2,
            registerExtensions: registerMistralVibeAcpExtensions,
            promptFailure: (cause) => acpRegistryPromptFailure("mistral-vibe", cause),
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* path.fromFileUrl(
                new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
              ),
              environment: { NODEX_ACP_VIBE_RETRY_OUTCOME: outcome },
            }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(`session-vibe-retry-${outcome}`),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        );
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        );
        const retries = events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "error"
            ? [event.turnItem]
            : [],
        );
        const running = retries.filter((item) => item.status === "running");
        assert.deepEqual(
          running.map((item) => item.retry?.attempt),
          [1, 2],
        );
        assert.equal(new Set(retries.map((item) => item.id)).size, 1);
        assert.include(running[0]!.failure.message, "Rate limit reached");
        assert.notInclude(running[0]!.failure.message, "private-key");
        const terminal = events.find((event) => event.type === "turn.terminal");
        assert.isDefined(terminal);
        if (terminal?.type !== "turn.terminal") return yield* Effect.die("Missing terminal");
        if (outcome === "failed") {
          assert.equal(terminal.status, "failed");
          assert.equal(terminal.failure?.class, "usage_limit");
          assert.include(terminal.failure?.message ?? "", "Rate limit exceeded for mistral");
          if (terminal.status === "failed") assert.equal(terminal.retry?.attempt, 2);
        } else if (outcome === "cancelled") {
          assert.equal(terminal.status, "cancelled");
          assert.equal(retries.at(-1)?.status, "cancelled");
          assert.equal(retries.at(-1)?.title, "Provider retry stopped");
        } else {
          assert.equal(terminal.status, "completed");
          assert.equal(retries.at(-1)?.status, "completed");
          assert.equal(retries.at(-1)?.title, "Provider recovered");
        }
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it("preserves legacy ids and scopes v2 ids by provider instance", () => {
    const instanceId = ProviderInstanceId.make("acp-identity-test");
    assert.equal(
      acpProviderItemNativeId({ instanceId, itemIdentityVersion: undefined, nativeId: "item-1" }),
      "item-1",
    );
    assert.equal(
      acpProviderItemNativeId({ instanceId, itemIdentityVersion: 2, nativeId: "item-1" }),
      acpScopedNativeId(instanceId, "item-1"),
    );
  });

  it.live.each([
    { method: "session/new", transport: "stdio", desktop: false },
    { method: "session/new", transport: "stdio", desktop: true },
    {
      method: "session/new",
      transport: "stdio",
      desktop: true,
      exposure: "core",
      plugins: "stdio",
    },
    { method: "session/new", transport: "acp", desktop: true },
    { method: "session/new", transport: "stdio", desktop: false, plugins: "stdio" },
    { method: "session/new", transport: "acp", desktop: false, plugins: "http" },
    { method: "session/load", transport: "stdio", desktop: true },
    { method: "session/resume", transport: "stdio", desktop: true },
  ] as const)(
    // An Agent's ACP MCP transport takes stateless MCP requests, so it still gets stdio servers.
    "advertises stdio MCP servers for $method to an Agent with $transport MCP (Desktop Tools: $desktop)",
    (fixture) =>
      Effect.gen(function* () {
        const { method, transport, desktop } = fixture;
        const plugins = "plugins" in fixture ? fixture.plugins : undefined;
        const exposure = "exposure" in fixture ? fixture.exposure : undefined;
        const catalog = {
          name: "nodex_plugin_skills",
          url: "http://127.0.0.1:1/catalog",
          bearerToken: "catalog-token",
        };
        const plugin = {
          name: "nodex-plugin-test",
          url: "http://127.0.0.1:1/tools",
          bearerToken: "tool-token",
        };
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation().pipe(
          Effect.provideService(HostProcess.IsExecutable, true),
        );
        const mockAgentPath = yield* path.fromFileUrl(
          new URL(
            method !== "session/new"
              ? "../../../../../scripts/scenarios/runtime/scripted-acp-agent.ts"
              : "../../../scripts/acp-mock-agent.ts",
            import.meta.url,
          ),
        );
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();

        const instanceId = ProviderInstanceId.make("acp-test-self-contained-mcp-bridge");
        const threadId = ThreadId.make("thread-acp-self-contained-mcp-bridge");
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-acp-self-contained-mcp-bridge"),
          threadId,
          providerSessionId: "mcp-session-acp-self-contained-mcp-bridge",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer self-contained-mcp-bridge-token",
          browserToolsAvailable: false,
          ...(desktop
            ? {
                desktopTools: {
                  endpoint: "http://127.0.0.1:43123/mcp/node_repl",
                  pluginRoots: [],
                  skills: [],
                },
              }
            : {}),
        });

        let runtimeInput: AcpAdapterV2RuntimeInput | undefined;
        const makeRuntime = makeMockRuntime({
          childProcessSpawner,
          mockAgentPath,
          protocolEvents,
          environment: {
            ...(plugins === "http" ? { NODEX_ACP_MCP_HTTP: "1" } : {}),
            ...(transport === "acp" ? { NODEX_ACP_MCP_ACP: "1" } : {}),
            ...(method !== "session/new"
              ? {
                  NODEX_SCRIPTED_ACP_SCENARIO: JSON.stringify({
                    sessionLifecycle: method === "session/load" ? { load: true } : { resume: true },
                    sessionConfig: {
                      id: "model",
                      category: "model",
                      currentValue: "default",
                      values: ["default"],
                    },
                  }),
                }
              : {}),
          },
        });
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            ...(exposure === undefined ? {} : { toolExposure: exposure, mcpOverHttp: true }),
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: (input) =>
              Effect.sync(() => {
                runtimeInput = input;
              }).pipe(Effect.andThen(makeRuntime(input))),
          },
          selfInvocation,
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-self-contained-mcp-bridge",
          ),
          modelSelection,
          runtimePolicy,
          ...(method === "session/new" ? {} : { initialNativeThreadId: "mock-session-1" }),
        });

        assert.equal(runtimeInput?.clientInfo?.name, "nodex");
        const setup = Option.getOrThrow(
          yield* Stream.fromQueue(protocolEvents).pipe(
            Stream.filter(
              (event) => event.direction === "outgoing" && rawProtocolMethod(event) === method,
            ),
            Stream.runHead,
            Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
          ),
        );
        const baseNames = desktop ? ["nodex_app", "node_repl"] : ["nodex_app"];
        const expectedNames = [
          ...baseNames,
          ...(plugins === undefined ? [] : [catalog.name, plugin.name]),
        ];
        const servers = rawProtocolRequestParam(setup, "mcpServers");
        if (!Array.isArray(servers)) return yield* Effect.die("Missing ACP MCP servers");
        assert.deepEqual(
          servers.map((server) => server.name),
          expectedNames,
        );
        assert.isTrue(servers.slice(0, baseNames.length).every((server) => server.type !== "acp"));
        if (desktop) {
          assert.deepEqual(servers[1], {
            ...(method === "session/new" ? { type: "stdio" } : {}),
            name: "node_repl",
            command: process.execPath,
            args: ["acp-mcp-bridge"],
            env: [
              { name: "ELECTRON_RUN_AS_NODE", value: "1" },
              { name: "NODE_OPTIONS", value: "" },
              { name: "NODEX_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:43123/mcp/node_repl" },
              {
                name: "NODEX_ACP_MCP_AUTHORIZATION",
                value: "Bearer self-contained-mcp-bridge-token",
              },
              ...(exposure === undefined
                ? []
                : [{ name: ACP_MCP_TOOL_EXPOSURE_ENV, value: exposure }]),
            ],
          });
        }
        if (plugins === "http") {
          assert.deepEqual(
            servers.slice(baseNames.length),
            [catalog, plugin].map(({ name, url, bearerToken }) => ({
              type: "http",
              name,
              url,
              headers: [{ name: "Authorization", value: "Bearer " + bearerToken }],
            })),
          );
        } else if (plugins === "stdio") {
          // Agents without HTTP MCP reach the skill catalog and plugin servers through the bridge.
          for (const [index, { url, bearerToken }] of [catalog, plugin].entries()) {
            const bridged = servers[baseNames.length + index];
            assert.equal(bridged?.command, process.execPath);
            assert.deepEqual(bridged?.env?.slice(2), [
              { name: "NODEX_ACP_MCP_ENDPOINT", value: url },
              { name: "NODEX_ACP_MCP_AUTHORIZATION", value: "Bearer " + bearerToken },
            ]);
          }
        }
        assert.equal(
          runtimeInput?.processEnvironment?.NODEX_ACP_DESKTOP_MCP_ENDPOINT,
          desktop ? "http://127.0.0.1:43123/mcp/node_repl" : undefined,
        );
        const mcpServer = runtimeInput?.mcpServers[0];
        if (mcpServer === undefined || !("command" in mcpServer)) {
          return yield* Effect.die("ACP runtime must receive the nodex_app stdio MCP server");
        }
        assert.equal(mcpServer.command, process.execPath);
        assert.deepEqual(mcpServer.args, ["acp-mcp-bridge"]);
        assert.equal(
          servers[0]?.env?.find(
            (entry: { name: string }) => entry.name === ACP_MCP_TOOL_EXPOSURE_ENV,
          )?.value,
          exposure,
        );
        assert.notProperty(runtimeInput?.processEnvironment ?? {}, ACP_MCP_TOOL_EXPOSURE_ENV);
        if (exposure === "core") {
          assert.deepEqual(
            runtimeInput?.httpMcpServers?.map((server) =>
              "headers" in server && Array.isArray(server.headers)
                ? server.headers.find(({ name }) => name === MCP_TOOL_EXPOSURE_HEADER)?.value
                : undefined,
            ),
            ["core", "core"],
          );
        }
        assert.equal(runtimeInput?.processEnvironment?.NODEX_ACP_MCP_NODE, process.execPath);
        assert.equal(runtimeInput?.processEnvironment?.NODEX_ACP_MCP_ENTRYPOINT, undefined);
      }).pipe(
        Effect.provideService(ExecutionHost.ExecutionHost, {
          prepareTurn: () => Effect.succeed({}),
          ...("plugins" in fixture
            ? {
                openPlugins: () =>
                  Effect.succeed({
                    revision: Effect.succeed("1"),
                    plugins: {
                      revision: "1",
                      pluginIds: [],
                      skillsRoot: null,
                      skills: [],
                      claudePlugins: [],
                      codexDisabledPluginIds: [],
                      skillCatalog: {
                        name: "nodex_plugin_skills",
                        url: "http://127.0.0.1:1/catalog",
                        bearerToken: "catalog-token",
                      },
                      mcpServers: [
                        {
                          pluginId: "test@local",
                          serverKey: "test",
                          name: "nodex-plugin-test",
                          url: "http://127.0.0.1:1/tools",
                          bearerToken: "tool-token",
                        },
                      ],
                    },
                  }),
              }
            : {}),
        }),
        Effect.provide(layerTest),
        Effect.scoped,
      ),
  );

  it.live.each([false, true])(
    "refreshes plugins, instructions and Desktop Tools routing (reactivation=%s)",
    (canReactivate) =>
      Effect.gen(function* () {
        const revision = yield* Ref.make<string | null>(canReactivate ? null : "1");
        type Native = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let createTerminal: Parameters<Native["handleCreateTerminal"]>[0] | undefined;
        let waitForTerminal: Parameters<Native["handleTerminalWaitForExit"]>[0] | undefined;
        let readTerminal: Parameters<Native["handleTerminalOutput"]>[0] | undefined;
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const instanceId = ProviderInstanceId.make("acp-test-instruction-transitions");
        const threadId = ThreadId.make("thread-acp-instruction-transitions");
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const mcpSession = {
          environmentId: EnvironmentId.make("environment-acp-instruction-transitions"),
          threadId,
          providerSessionId: "mcp-session-acp-instruction-transitions",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer instruction-transition-token",
          browserToolsAvailable: false,
        };
        yield* sessions.set(mcpSession);
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            ...(canReactivate ? { toolExposure: "core" as const } : {}),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              protocolEvents,
              wrapRuntime: (native) => ({
                ...native,
                handleCreateTerminal: (handler) =>
                  Effect.sync(() => {
                    createTerminal = handler;
                  }).pipe(Effect.andThen(native.handleCreateTerminal(handler))),
                handleTerminalWaitForExit: (handler) =>
                  Effect.sync(() => {
                    waitForTerminal = handler;
                  }).pipe(Effect.andThen(native.handleTerminalWaitForExit(handler))),
                handleTerminalOutput: (handler) =>
                  Effect.sync(() => {
                    readTerminal = handler;
                  }).pipe(Effect.andThen(native.handleTerminalOutput(handler))),
                start: () =>
                  native.start().pipe(
                    Effect.map((started) => ({
                      ...started,
                      initializeResult: {
                        ...started.initializeResult,
                        agentCapabilities: canReactivate
                          ? { sessionCapabilities: { resume: {} } }
                          : {},
                      },
                    })),
                  ),
              }),
            }),
          },
          selfInvocation,
          clientTerminals: {},
        });
        const policy = (interactionMode: "default" | "plan") =>
          ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode,
            cwd: process.cwd(),
          });
        const defaultPolicy = policy("default");
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter
          .openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-acp-instruction-transitions",
            ),
            modelSelection,
            runtimePolicy: defaultPolicy,
          })
          .pipe(
            Effect.provideService(ExecutionHost.ExecutionHost, {
              prepareTurn: () => Effect.succeed({}),
              openPlugins: () =>
                Ref.get(revision).pipe(
                  Effect.map((currentRevision) => ({
                    revision: Ref.get(revision),
                    plugins:
                      currentRevision === null
                        ? null
                        : {
                            revision: currentRevision,
                            pluginIds: [],
                            skillsRoot: null,
                            skills: [],
                            claudePlugins: [],
                            codexDisabledPluginIds: [],
                            skillCatalog: {
                              name: "nodex_plugin_skills",
                              url: "http://127.0.0.1:1/catalog",
                              bearerToken: "catalog-token",
                            },
                            mcpServers: [],
                          },
                  })),
                ),
            }),
          );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy: defaultPolicy,
        });
        const readTerminalRoute = Effect.fnUntraced(function* () {
          const sessionId = providerThread.nativeThreadRef?.nativeId;
          if (!createTerminal || !waitForTerminal || !readTerminal || !sessionId) {
            return yield* Effect.die("The test Agent must have terminal handlers");
          }
          const { terminalId } = yield* createTerminal(
            {
              sessionId,
              command: process.execPath,
              args: [
                "-e",
                "process.stdout.write(process.env.NODEX_ACP_DESKTOP_MCP_ENDPOINT ?? '')",
              ],
            },
            { requestId: "terminal-route-create", method: "terminal/create" },
          );
          yield* waitForTerminal(
            { sessionId, terminalId },
            { requestId: "terminal-route-wait", method: "terminal/wait_for_exit" },
          );
          const { output } = yield* readTerminal(
            { sessionId, terminalId },
            { requestId: "terminal-route-output", method: "terminal/output" },
          );
          return output;
        });
        const now = yield* DateTime.now;
        const runTurn = Effect.fnUntraced(function* (
          ordinal: number,
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
          messageText: string,
          hostInstructions?: string,
        ) {
          yield* runtime.startTurn({
            ...makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now,
              ordinal,
              messageText,
            }),
            ...(hostInstructions === undefined ? {} : { hostInstructions }),
          });
          yield* runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runDrain,
          );
          const methods: Array<string> = [];
          let reactivatedServers: ReadonlyArray<string> | undefined;
          while (true) {
            const event = yield* Queue.take(protocolEvents);
            if (event.direction !== "outgoing") continue;
            const method = rawProtocolMethod(event);
            if (method === undefined) continue;
            methods.push(method);
            if (method === "session/resume") {
              const servers = rawProtocolRequestParam(event, "mcpServers");
              assert.isArray(servers);
              reactivatedServers = (servers as Array<{ name: string }>).map(
                (server) => server.name,
              );
            }
            if (method === "session/prompt") {
              return { methods, reactivatedServers, prompt: rawProtocolPromptText(event) };
            }
          }
        });

        const command = yield* runTurn(0, defaultPolicy, "/compact");
        assert.isTrue(command.prompt.startsWith("/compact"));
        assert.notInclude(command.prompt, "<nodex_instructions>");
        assert.isUndefined(command.reactivatedServers);
        yield* Ref.set(revision, "1");
        const firstDefault = yield* runTurn(1, defaultPolicy, "First default request.");
        assert.deepEqual(
          firstDefault.reactivatedServers,
          canReactivate ? ["nodex_app", "nodex_plugin_skills"] : undefined,
        );
        assert.include(firstDefault.prompt, "<nodex_instructions>");
        assert.include(firstDefault.prompt, "Nodex interaction mode: Default");
        assert.notInclude(firstDefault.prompt, "node_repl");
        assert.include(firstDefault.prompt, "acp-mcp-call --server nodex_app");
        assert.equal(firstDefault.prompt.includes("`tool_search`"), canReactivate);
        assert.equal(firstDefault.prompt.includes("`tool_call`"), canReactivate);
        assert.include(firstDefault.prompt, "list_plugin_skills");
        assert.notInclude(
          firstDefault.methods,
          "session/set_config_option",
          "Build should preserve the agent's advertised mode default",
        );
        const secondDefault = yield* runTurn(2, defaultPolicy, "Second default request.");
        assert.include(secondDefault.prompt, "Second default request.");
        assert.notInclude(secondDefault.prompt, "list_plugin_skills");

        const planPolicy = policy("plan");
        const firstPlan = yield* runTurn(3, planPolicy, "Plan this change.");
        assert.include(firstPlan.prompt, "Nodex interaction mode: Plan");
        assert.notInclude(firstPlan.methods, "session/set_config_option");
        assert.include(
          (yield* runTurn(4, planPolicy, "Continue planning.")).prompt,
          "Continue planning.",
        );
        const restoredBuild = yield* runTurn(5, defaultPolicy, "Implement the change.");
        assert.include(restoredBuild.prompt, "Nodex interaction mode: Default");

        const readyDesktopSkills = (name: string) =>
          sessions.set({
            ...mcpSession,
            desktopTools: {
              endpoint: "http://127.0.0.1:43123/mcp/node_repl",
              pluginRoots: ["/ready-plugin"],
              skills: [
                { name, path: `/ready-plugin/skills/${name}/SKILL.md`, description: "Open a page" },
              ],
            },
          });
        yield* readyDesktopSkills("browser");
        const firstDesktop = yield* runTurn(6, defaultPolicy, "Read a page.");
        assert.deepEqual(
          firstDesktop.reactivatedServers,
          canReactivate ? ["nodex_app", "node_repl", "nodex_plugin_skills"] : undefined,
        );
        assert.equal(yield* readTerminalRoute(), "http://127.0.0.1:43123/mcp/node_repl");
        assert.include(firstDesktop.prompt, "/ready-plugin/skills/browser/SKILL.md");
        assert.include(firstDesktop.prompt, "Open a page");
        assert.include(
          firstDesktop.prompt,
          "Desktop skills call the JavaScript tool `mcp__node_repl__js`. " +
            (canReactivate
              ? "Here that is the `run_js` tool of the `node_repl` MCP server"
              : "Here that is the `js` tool of the `node_repl` MCP server"),
        );
        assert.include(firstDesktop.prompt, "acp-mcp-call --server <server>");
        const unchanged = yield* runTurn(7, defaultPolicy, "Read another page.");
        assert.notInclude(unchanged.prompt, "node_repl");
        yield* readyDesktopSkills("computer-use");
        const changed = yield* runTurn(8, defaultPolicy, "Open an app.");
        assert.include(changed.prompt, "/ready-plugin/skills/computer-use/SKILL.md");
        const perPrompt = yield* runTurn(
          9,
          defaultPolicy,
          "Open another app.",
          "Host instructions",
        );
        assert.include(perPrompt.prompt, "Host instructions");
        assert.include(perPrompt.prompt, "/ready-plugin/skills/computer-use/SKILL.md");
        assert.notInclude(restoredBuild.methods, "session/set_config_option");
        yield* sessions.set(mcpSession);
        const removed = yield* runTurn(10, defaultPolicy, "Use text only.");
        assert.deepEqual(
          removed.reactivatedServers,
          canReactivate ? ["nodex_app", "nodex_plugin_skills"] : undefined,
        );
        assert.equal(yield* readTerminalRoute(), "");
        yield* Ref.set(revision, "2");
        const updatedPlugins = yield* runTurn(11, defaultPolicy, "Use the latest tools.");
        assert.deepEqual(
          updatedPlugins.reactivatedServers,
          canReactivate ? ["nodex_app", "nodex_plugin_skills"] : undefined,
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("reapplies a selection after a switch away from it failed partway", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
      const instanceId = ProviderInstanceId.make("acp-test-partial-selection-reapply");
      const threadId = ThreadId.make("thread-acp-partial-selection-reapply");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            protocolEvents,
            // The model switch lands, then the agent rejects the mode step.
            environment: { NODEX_ACP_FAIL_SET_MODE_CONFIG_OPTION: "1" },
          }),
        },
        selfInvocation: yield* resolveSelfInvocation(),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const selectionA = { instanceId, model: "composer-2" } as const;
      const selectionB = {
        instanceId,
        model: "composer-2[fast=true]",
        options: [{ id: ACP_SESSION_MODE_OPTION_ID, value: "code" }],
      } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-partial-selection"),
        modelSelection: selectionA,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: selectionA,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const turnInput = (ordinal: number, modelSelection: ModelSelection) =>
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now,
          ordinal,
          modelSelection,
        });

      const switchToB = yield* Effect.exit(runtime.startTurn(turnInput(1, selectionB)));
      assert.isTrue(Exit.isFailure(switchToB), "the agent rejected B's mode step");
      yield* Queue.clear(protocolEvents);

      yield* runtime.startTurn(turnInput(2, selectionA));
      yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runDrain,
      );
      const modelSetsBeforePrompt: Array<unknown> = [];
      while (true) {
        const event = yield* Queue.take(protocolEvents);
        if (event.direction !== "outgoing") continue;
        const method = rawProtocolMethod(event);
        if (method === "session/prompt") break;
        if (
          method === "session/set_config_option" &&
          rawProtocolRequestParam(event, "configId") === "model"
        ) {
          modelSetsBeforePrompt.push(rawProtocolRequestParam(event, "value"));
        }
      }
      assert.deepEqual(
        modelSetsBeforePrompt,
        ["composer-2"],
        "the native model was left on B, so the turn on A must set it back first",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("starts a new replay message after ACP v2 plan boundaries", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("acp-test-v2-plan-replay-boundary");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            }),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-v2-plan-replay-boundary");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-v2-plan-replay-boundary"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      assert.isDefined(sessionUpdateHandler);

      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "before plan" },
        },
      });
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "plan_update",
          plan: {
            type: "items",
            planId: "plan-1",
            entries: [{ content: "Continue", priority: "medium", status: "in_progress" }],
          },
        },
      });
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "after plan" },
        },
      });

      const snapshot = yield* runtime.readThreadSnapshot({ providerThread });
      assert.deepEqual(
        snapshot.messages.map((message) => message.text),
        ["before plan", "after plan"],
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("persists a bounded subset of streamed root and child tool updates", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let handler: Parameters<Runtime["handleSessionUpdate"]>[0] | undefined;
      // Devin streams a file write as it generates it: each update resends the
      // whole file so far, a few characters longer, with no status.
      const file = `${"x = 1\n".repeat(800)}END_OF_FILE\n`;
      const chunks = 200;
      const streamedWrite = (
        toolCallId: string,
        parentAgentId?: string,
      ): Array<EffectAcpSchema.SessionUpdate> => {
        const meta =
          parentAgentId === undefined ? {} : { "cognition.ai/subagent_context": { parentAgentId } };
        const write = (text: string, status?: "completed") => ({
          sessionUpdate: "tool_call_update" as const,
          toolCallId,
          title: "Writing ./audit.py",
          ...(status === undefined ? {} : { status }),
          content: [
            { type: "diff" as const, path: "/repo/audit.py", oldText: null, newText: text },
          ],
          rawInput: { file_path: "/repo/audit.py", content: text },
          _meta: meta,
        });
        return [
          {
            sessionUpdate: "tool_call",
            toolCallId,
            title: "Writing …",
            kind: "edit",
            status: "pending",
            _meta: meta,
          },
          ...Array.from({ length: chunks }, (_, index) =>
            write(file.slice(0, Math.ceil((file.length * (index + 1)) / chunks))),
          ),
          write(file, "completed"),
        ];
      };
      const instanceId = ProviderInstanceId.make("devin-streamed-write");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          normalizeSessionUpdate: normalizeDevinSessionUpdate,
          normalizeToolCall: normalizeDevinToolCall,
          extractSubagentUpdate: extractDevinSubagentUpdate,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (next) =>
                Effect.sync(() => {
                  handler = next;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(next))),
              prompt: () =>
                Effect.gen(function* () {
                  const updates = [
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-a",
                      status: "in_progress",
                      _meta: {
                        "cognition.ai/subagent_started": {
                          agentId: "child-a",
                          title: "Write audit script",
                          task: "Write audit.py.",
                        },
                      },
                    },
                    ...streamedWrite("root-write"),
                    ...streamedWrite("child-write", "child-a"),
                    // Same-length output replacements are still live output.
                    ...Array.from({ length: 5 }, (_, index) => ({
                      sessionUpdate: "tool_call_update" as const,
                      toolCallId: "ticker",
                      title: "Watch ticks",
                      kind: "execute" as const,
                      status: "in_progress" as const,
                      rawOutput: `tick ${index + 1}`,
                    })),
                    ...Array.from({ length: 5 }, (_, index) => ({
                      sessionUpdate: "tool_call_update" as const,
                      toolCallId: "text-ticker",
                      title: "Watch ticks",
                      kind: "execute" as const,
                      status: "in_progress" as const,
                      rawOutput: { type: "Text", text: `tock ${index + 1}` },
                    })),
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-a",
                      status: "completed",
                      _meta: {
                        "cognition.ai/subagent_completed": {
                          agentId: "child-a",
                          success: true,
                          summary: "Wrote audit.py",
                        },
                      },
                    },
                  ] satisfies Array<EffectAcpSchema.SessionUpdate>;
                  for (const update of updates)
                    yield* handler!({ sessionId: "mock-session-1", update });
                  return { stopReason: "end_turn" as const };
                }),
            }),
          }),
        },
      });
      const threadId = ThreadId.make("devin-streamed-write");
      const modelSelection = { instanceId, model: "default" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("devin-streamed-write-session"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const items = Array.from(
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      ).flatMap((event) => (event.type === "turn_item.updated" ? [event.turnItem] : []));
      for (const toolCallId of ["root-write", "child-write"]) {
        const writes = items.filter((item) => item.nativeItemRef?.nativeId?.endsWith(toolCallId));
        assert.isAtLeast(writes.length, chunks / 10, toolCallId);
        assert.isAtMost(writes.length, chunks / 5, toolCallId);
        assert.equal(writes.at(-1)?.status, "completed", toolCallId);
        assert.include(JSON.stringify(writes.at(-1)), "END_OF_FILE", toolCallId);
      }
      for (const [toolCallId, word] of [
        ["ticker", "tick"],
        ["text-ticker", "tock"],
      ] as const) {
        const ticks = items.filter((item) => item.nativeItemRef?.nativeId?.endsWith(toolCallId));
        for (let tick = 1; tick <= 5; tick++) {
          assert.isTrue(
            ticks.some((item) => JSON.stringify(item).includes(`${word} ${tick}`)),
            `${word} ${tick} must persist`,
          );
        }
      }
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("keeps Devin parent paragraphs intact while projecting native child work", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let handler: Parameters<Runtime["handleSessionUpdate"]>[0] | undefined;
      let createTerminal: Parameters<Runtime["handleCreateTerminal"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("devin-replay");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        // Production Devin runs commands through client terminals.
        clientTerminals: { shellCommands: true },
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          normalizeSessionUpdate: normalizeDevinSessionUpdate,
          normalizeToolCall: normalizeDevinToolCall,
          extractSubagentUpdate: extractDevinSubagentUpdate,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (next) =>
                Effect.sync(() => {
                  handler = next;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(next))),
              handleCreateTerminal: (next) =>
                Effect.sync(() => {
                  createTerminal = next;
                }).pipe(Effect.andThen(runtime.handleCreateTerminal(next))),
              prompt: () =>
                Effect.gen(function* () {
                  assert.isDefined(handler);
                  assert.isDefined(createTerminal);
                  const fallbackTerminal = yield* createTerminal(
                    { sessionId: "mock-session-1", command: "true acp-mcp-call task_status {}" },
                    { requestId: "child-mcp-terminal", method: "terminal/create" },
                  );
                  // Production thread 54aeb6d7 split after "(command". Metadata shapes
                  // below were captured from live Devin sessions showy-mile/fragrant-chamomile.
                  const updates = [
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-a",
                      status: "in_progress",
                      _meta: {
                        "cognition.ai/subagent_started": {
                          agentId: "child-a",
                          title: "Map orchestration",
                          task: "Run pwd, then reply ONE.",
                          model: " \t ",
                        },
                      },
                    },
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-a",
                      status: "in_progress",
                      _meta: {
                        "cognition.ai/subagent_started": {
                          agentId: "child-a",
                          title: "Map orchestration",
                          task: "Run pwd, then reply ONE.",
                          model: "SWE-1.7 Medium",
                          depth: 1,
                          isBackground: true,
                        },
                      },
                    },
                    {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Map orchestration (command" },
                      _meta: { "cognition.ai/streamingMessageId": "parent-message" },
                    },
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "parent-tool",
                      status: "completed",
                      title: "Parent tool finished",
                    },
                    {
                      sessionUpdate: "tool_call",
                      toolCallId: "child-pwd",
                      title: "Tool",
                      kind: "execute",
                      status: "in_progress",
                      rawInput: { command: "pwd" },
                      _meta: {
                        "cognition.ai/inferenceToolName": "exec",
                        "cognition.ai/subagent_context": { parentAgentId: "child-a" },
                      },
                    },
                    {
                      sessionUpdate: "tool_call",
                      toolCallId: "child-weather",
                      title: "Check weather",
                      status: "completed",
                      rawInput: { server: "weather", tool: "get_weather", city: "Berlin" },
                      rawOutput: {
                        result: {
                          _meta: {
                            source: { name: "Weather", logoUrl: "https://example.com/weather.png" },
                          },
                          content: [{ type: "text", text: "Sunny" }],
                        },
                      },
                      _meta: {
                        is_mcp_tool_call: true,
                        "cognition.ai/subagent_context": { parentAgentId: "child-a" },
                      },
                    },
                    {
                      sessionUpdate: "tool_call",
                      toolCallId: "child-mcp-fallback",
                      title: "Ran command",
                      kind: "execute",
                      status: "completed",
                      content: [{ type: "terminal", terminalId: fallbackTerminal.terminalId }],
                      _meta: { "cognition.ai/subagent_context": { parentAgentId: "child-a" } },
                    },
                    {
                      sessionUpdate: "tool_call",
                      toolCallId: "parent-weather",
                      title: "Check weather",
                      status: "completed",
                      rawInput: { server: "weather", tool: "get_weather", city: "Berlin" },
                      rawOutput: {
                        _meta: {
                          source: { name: "Weather", logoUrl: "https://example.com/weather.png" },
                        },
                        content: [{ type: "text", text: "Sunny" }],
                      },
                      _meta: { is_mcp_tool_call: true },
                    },
                    {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: " → decider → event)." },
                      _meta: { "cognition.ai/streamingMessageId": "parent-message" },
                    },
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-pwd",
                      status: "completed",
                      rawOutput: "probe-workspace",
                      _meta: { "cognition.ai/subagent_context": { parentAgentId: "child-a" } },
                    },
                    {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Checking the code." },
                      _meta: {
                        "cognition.ai/streamingMessageId": "child-progress",
                        "cognition.ai/subagent_context": { parentAgentId: "child-a" },
                      },
                    },
                    {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "ONE" },
                      _meta: {
                        "cognition.ai/streamingMessageId": "child-result",
                        "cognition.ai/subagent_context": { parentAgentId: "child-a" },
                      },
                    },
                    {
                      sessionUpdate: "tool_call",
                      toolCallId: "child-later",
                      title: "Later tool",
                      status: "completed",
                      _meta: { "cognition.ai/subagent_context": { parentAgentId: "child-a" } },
                    },
                    {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "child-a",
                      status: "completed",
                      _meta: {
                        "cognition.ai/subagent_completed": {
                          agentId: "child-a",
                          success: true,
                          summary: "Final report: ONE",
                          depth: 1,
                        },
                      },
                    },
                  ] satisfies Array<EffectAcpSchema.SessionUpdate>;
                  for (const update of updates)
                    yield* handler!({ sessionId: "mock-session-1", update });
                  return { stopReason: "end_turn" as const };
                }),
            }),
          }),
        },
      });
      const threadId = ThreadId.make("devin-replay-parent");
      const modelSelection = { instanceId, model: "default" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("devin-replay-session"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const events = Array.from(
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      const items = events.flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      const parentMessages = items.filter(
        (item) => item.threadId === threadId && item.type === "assistant_message",
      );
      assert.equal(new Set(parentMessages.map((item) => item.id)).size, 1);
      const lastParent = parentMessages.at(-1);
      assert.equal(
        lastParent?.type === "assistant_message" ? lastParent.text : undefined,
        "Map orchestration (command → decider → event).",
      );
      const tasks = events.flatMap((event) =>
        event.type === "subagent.updated" ? [event.subagent] : [],
      );
      const task = tasks.at(-1);
      assert.isNull(tasks[0]?.model);
      const childThread = events.find(
        (event) =>
          event.type === "app_thread.created" && event.appThread.id === task?.childThreadId,
      );
      assert.equal(
        childThread?.type === "app_thread.created"
          ? childThread.appThread.modelSelection.model
          : undefined,
        modelSelection.model,
      );
      assert.equal(task?.model, "SWE-1.7 Medium");
      assert.equal(task?.status, "completed");
      assert.equal(task?.result, "Final report: ONE");
      const childMessages = new Map(
        items.flatMap((item) =>
          item.threadId === task?.childThreadId && item.type === "assistant_message"
            ? [[item.id, item.text] as const]
            : [],
        ),
      );
      assert.deepEqual([...childMessages.values()], ["Checking the code.", "ONE"]);
      assert.equal(task?.prompt, "Run pwd, then reply ONE.");
      // Terminal-fallback MCP calls in a child session keep their application server identity.
      assert.isTrue(
        items.some(
          (item) =>
            item.threadId === task?.childThreadId &&
            item.type === "dynamic_tool" &&
            item.toolName === "nodex_app.task_status",
        ),
      );
      const childMcp = items.find(
        (item) =>
          item.threadId === task?.childThreadId &&
          item.type === "dynamic_tool" &&
          item.toolName === "weather.get_weather",
      );
      const parentMcp = items.find(
        (item) =>
          item.threadId === threadId &&
          item.type === "dynamic_tool" &&
          item.toolName === "weather.get_weather",
      );
      for (const item of [parentMcp, childMcp]) {
        assert.equal(item?.title, "get weather");
        assert.deepEqual(item?.toolSource, {
          key: "mcp:weather",
          name: "Weather",
          kind: "integration",
          icon: { _tag: "themed-logo", logoUrl: "https://example.com/weather.png" },
        });
        assert.deepEqual(item?.toolIcon, item?.toolSource?.icon);
      }
      assert.isTrue(
        items.some(
          (item) =>
            item.threadId === task?.childThreadId &&
            item.type === "user_message" &&
            item.text === task.prompt,
        ),
      );
      assert.isTrue(
        items.some(
          (item) =>
            item.threadId === task?.childThreadId &&
            item.type === "dynamic_tool" &&
            item.status === "completed" &&
            item.output === "probe-workspace",
        ),
      );
      const childAnswers = items.filter(
        (item) => item.threadId === task?.childThreadId && item.type === "assistant_message",
      );
      assert.equal(new Set(childAnswers.map((item) => item.ordinal)).size, 2);
      const parentTools = items.filter(
        (item) => item.threadId === threadId && item.type === "dynamic_tool",
      );
      assert.equal(parentTools.length, 2);
      assert.equal(parentTools[0]?.title, "Parent tool finished");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("routes interleaved Copilot subagent output into subagent threads", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let handler: Parameters<Runtime["handleSessionUpdate"]>[0] | undefined;
      let sessionEvent:
        | ((event: unknown) => Effect.Effect<void, EffectAcpErrors.AcpError>)
        | undefined;
      const routing = makeCopilotSubagentRouting();
      const instanceId = ProviderInstanceId.make("copilot-replay");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          registerExtensions: routing.registerExtensions,
          normalizeSessionUpdate: routing.normalizeSessionUpdate,
          extractSubagentUpdate: extractCopilotSubagentUpdate,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (next) =>
                Effect.sync(() => {
                  handler = next;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(next))),
              handleExtNotification: (method, payload, next) =>
                Effect.sync(() => {
                  if (method === "github.com/copilot/sessionEvent") {
                    sessionEvent = next as typeof sessionEvent;
                  }
                }).pipe(Effect.andThen(runtime.handleExtNotification(method, payload, next))),
              prompt: () =>
                Effect.gen(function* () {
                  assert.isDefined(handler);
                  assert.isDefined(sessionEvent);
                  const sessionId = "mock-session-1";
                  const raw = (type: string, data: object, agentId?: string) =>
                    sessionEvent!({ sessionId, type, data, ...(agentId ? { agentId } : {}) });
                  const update = (next: EffectAcpSchema.SessionUpdate) =>
                    handler!({ sessionId, update: next });
                  // Copilot sends each chunk's raw delta just before the chunk.
                  const chunk = (text: string, task?: string) =>
                    raw("assistant.message_delta", {
                      deltaContent: text,
                      ...(task ? { parentToolCallId: task } : {}),
                    }).pipe(
                      Effect.andThen(
                        update({
                          sessionUpdate: "agent_message_chunk",
                          content: { type: "text", text },
                        }),
                      ),
                    );
                  const launch = (toolCallId: string, description: string, mode: string) =>
                    update({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: description,
                      kind: "other",
                      status: "pending",
                      rawInput: {
                        description,
                        prompt: `${description}.`,
                        agent_type: "explore",
                        mode,
                      },
                    });
                  // Shapes captured from Copilot CLI 1.0.95 with two sync and one
                  // background subagent launched in one batch.
                  yield* chunk("Launching ");
                  yield* launch("task-a", "Describe a.txt", "sync");
                  yield* launch("task-b", "Describe b.txt", "sync");
                  yield* launch("task-bg", "List directory", "background");
                  yield* raw("subagent.started", { toolCallId: "task-a" }, "agent-a");
                  yield* raw("subagent.started", { toolCallId: "task-b" }, "agent-b");
                  yield* raw("subagent.started", { toolCallId: "task-bg" }, "agent-bg");
                  yield* update({
                    sessionUpdate: "tool_call_update",
                    toolCallId: "task-bg",
                    status: "completed",
                    rawOutput: { content: "Agent started in background with agent_id: agent-bg." },
                  });
                  yield* update({
                    sessionUpdate: "tool_call",
                    toolCallId: "view-a",
                    title: "Viewing a.txt",
                    kind: "read",
                    status: "completed",
                    rawInput: { path: "a.txt" },
                    _meta: { "github.com/copilot": { agentId: "agent-a" } },
                  });
                  yield* chunk("`a.txt` says", "task-a");
                  yield* chunk("`b.txt` has", "task-b");
                  yield* chunk(" hello.", "task-a");
                  yield* chunk("a.txt b.txt", "task-bg");
                  yield* chunk(" three lines.", "task-b");
                  for (const [task, agent, text] of [
                    ["task-a", "agent-a", "`a.txt` says hello."],
                    ["task-b", "agent-b", "`b.txt` has three lines."],
                  ] as const) {
                    yield* update({
                      sessionUpdate: "tool_call_update",
                      toolCallId: task,
                      status: "completed",
                      rawOutput: { content: text },
                    });
                    yield* raw("subagent.completed", { toolCallId: task }, agent);
                  }
                  yield* raw("subagent.completed", { toolCallId: "task-bg" }, "agent-bg");
                  yield* chunk("all done.");
                  return { stopReason: "end_turn" as const };
                }),
            }),
          }),
        },
      });
      const threadId = ThreadId.make("copilot-replay-parent");
      const modelSelection = { instanceId, model: "default" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("copilot-replay-session"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const events = Array.from(
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      const items = events.flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      const lastText = (thread: string | null | undefined) =>
        new Map(
          items.flatMap((item) =>
            item.threadId === thread && item.type === "assistant_message"
              ? [[item.id, item.text] as const]
              : [],
          ),
        );
      assert.deepEqual([...lastText(threadId).values()].join(""), "Launching all done.");
      const tasks = new Map(
        events.flatMap((event) =>
          event.type === "subagent.updated"
            ? [[event.subagent.nativeTaskRef?.nativeId, event.subagent] as const]
            : [],
        ),
      );
      const outputs = Object.fromEntries(
        [...tasks].map(([id, task]) => [
          id,
          [task.status, [...lastText(task.childThreadId).values()].join("")],
        ]),
      );
      assert.deepEqual(outputs, {
        "task-a": ["completed", "`a.txt` says hello."],
        "task-b": ["completed", "`b.txt` has three lines."],
        "task-bg": ["completed", "a.txt b.txt"],
      });
      assert.isTrue(
        items.some(
          (item) =>
            item.threadId === tasks.get("task-a")?.childThreadId &&
            item.type === "dynamic_tool" &&
            item.title === "Read a.txt",
        ),
      );
      assert.isFalse(
        items.some((item) => item.threadId === threadId && item.type === "dynamic_tool"),
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("projects ACP v2 fidelity updates into first-class orchestration items", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("acp-test-v2-fidelity");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_V2_FIDELITY: "1" },
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            }),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-v2-fidelity");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-v2-fidelity"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now,
          ordinal: 1,
        }),
      );
      const events = Array.from(
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      const plans = events.flatMap((event) => (event.type === "plan.updated" ? [event.plan] : []));
      const planA = plans.filter((plan) => plan.kind === "proposed_plan");
      const planB = plans.find((plan) => plan.kind === "todo_list");
      assert.equal(planA.length, 2);
      assert.equal(planA[0]?.id, planA[1]?.id);
      assert.equal(planA[1]?.status, "superseded");
      assert.isDefined(planB);
      assert.notEqual(planA[0]?.id, planB?.id);

      const items = events.flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      assert.isFalse(
        items.some((item) => item.type === "user_message" && item.text === "stale user text"),
        "the active ACP prompt echo must not create a second user message",
      );
      assert.isTrue(items.some((item) => item.type === "user_message" && item.text.length === 0));
      assert.equal(
        items.filter((item) => item.type === "assistant_message").at(-1)?.text,
        "authoritative answer",
      );
      assert.isTrue(
        items.some((item) => item.type === "reasoning" && item.text === "final thought"),
      );
      assert.deepInclude(
        items.flatMap((item) =>
          item.type === "command_execution" ? [{ input: item.input, output: item.output }] : [],
        ),
        { input: "printf proof", output: "proof" },
      );
      assert.deepInclude(
        items.flatMap((item) =>
          item.type === "command_execution" ? [{ input: item.input, output: item.output }] : [],
        ),
        { input: "cat probe.txt", output: "after\n" },
      );
      assert.isTrue(
        items.some((item) => item.title === "Action required" && item.status === "waiting"),
      );
      assert.deepInclude(
        items.flatMap((item) => (item.type === "file_change" ? (item.changes ?? []) : [])),
        {
          operation: "move",
          path: "/workspace/new.ts",
          oldPath: "/workspace/old.ts",
          fileType: "text",
          mimeType: "text/typescript",
          diff: "",
          additions: 0,
          deletions: 0,
        },
      );
      const rawPatch = items.find(
        (item) => item.type === "file_change" && item.fileName === "raw.ts",
      );
      assert.equal(rawPatch?.type === "file_change" && rawPatch.additions, 1);
      assert.equal(rawPatch?.type === "file_change" && rawPatch.deletions, 1);
      const read = items.find((item) => item.type === "dynamic_tool" && item.toolName === "Read");
      assert.deepEqual(
        read?.type === "dynamic_tool" ? { title: read.title, input: read.input } : null,
        { title: "Read src/env.ts", input: { path: "src/env.ts" } },
      );
      const search = items.find((item) => item.type === "file_search");
      assert.deepEqual(
        search?.type === "file_search"
          ? { title: search.title, pattern: search.pattern, directory: search.directory }
          : null,
        { title: "Searched TODO in web", pattern: "TODO", directory: "apps/web" },
      );
      const webItem = (nativeId: string, status: string) => {
        const item = items.findLast(
          (candidate) =>
            candidate.type === "web_search" &&
            candidate.status === status &&
            candidate.nativeItemRef?.nativeId?.endsWith(nativeId) === true,
        );
        return item?.type === "web_search"
          ? { title: item.title, patterns: item.patterns, results: item.results }
          : null;
      };
      assert.deepEqual(webItem("grok-x-search", "running"), {
        title: "X search",
        patterns: undefined,
        results: undefined,
      });
      assert.deepEqual(webItem("grok-x-search", "completed"), {
        title: "X search: conversation_id:42",
        patterns: ["conversation_id:42"],
        results: undefined,
      });
      assert.deepEqual(webItem("grok-web-search", "completed"), {
        title: "Web search: nodex code",
        patterns: ["nodex code"],
        results: [{ url: "https://example.com" }, { url: "https://github.com/acme/widgets" }],
      });
      assert.deepEqual(webItem("grok-web-fetch", "completed")?.results, [
        { url: "https://example.com", snippet: "Nodex page" },
      ]);
      const completedCompaction = items.find(
        (item) =>
          item.type === "compaction" &&
          item.status === "completed" &&
          item.summary === "Retained decisions.",
      );
      assert.isDefined(completedCompaction);
      assert.notProperty(completedCompaction!, "afterTokenCount");

      assert.isDefined(sessionUpdateHandler);
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message",
          messageId: "late-authoritative-message",
          content: [{ type: "text", text: "late authoritative text" }],
        },
      });
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message",
          messageId: "late-authoritative-message",
        },
      });
      const afterOmittedPatch = yield* runtime.readThreadSnapshot({ providerThread });
      assert.isTrue(
        afterOmittedPatch.messages.some((message) => message.text === "late authoritative text"),
        "omitted late message content must preserve the authoritative text",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live(
    "loads the persisted ACP session during startup without creating a throwaway session",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const instanceId = ProviderInstanceId.make("acp-test-eager-resume");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              protocolEvents,
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-eager-resume");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-eager-resume"),
          modelSelection,
          runtimePolicy,
          initialNativeThreadId: "persisted-session",
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });

        assert.equal(providerThread.nativeThreadRef?.nativeId, "persisted-session");
        assert.isNull(providerThread.nativeMetadata);
        const startupMethods = yield* pollProtocolMethods(protocolEvents);
        assert.include(startupMethods, "session/resume");
        assert.notInclude(startupMethods, "session/new");

        yield* runtime.resumeThread({ providerThread, modelSelection, runtimePolicy });
        assert.notInclude(yield* pollProtocolMethods(protocolEvents), "session/resume");
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now,
            ordinal: 1,
          }),
        );
        const terminal = Array.from(
          yield* runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          ),
        ).find((event) => event.type === "turn.terminal");
        assert.equal(
          terminal?.providerTurnId,
          idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: "persisted-session:turn:1",
          }),
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live.each(["v1", "v2"] as const)(
    "fails a missing captured %s session without creating a replacement or replaying a prompt",
    (protocol) =>
      Effect.gen(function* () {
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const instanceId = ProviderInstanceId.make(`acp-missing-session-${protocol}`);
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
                new URL("../../../scripts/acp-model-agent.ts", import.meta.url),
              ),
              protocolEvents,
              environment: { NODEX_ACP_MODEL_PROTOCOL: protocol, NODEX_ACP_FAIL_LOAD: "1" },
            }),
          },
        });
        const opened = yield* adapter
          .openSession({
            threadId: ThreadId.make(`thread-acp-missing-${protocol}`),
            providerSessionId: ProviderSessionId.make(`session-acp-missing-${protocol}`),
            modelSelection: { instanceId, model: "model-a" },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: process.cwd(),
            }),
            initialNativeThreadId: "original-native-session",
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(opened));
        if (Exit.isFailure(opened))
          assert.include(Cause.pretty(opened.cause), "Original native session is unavailable");
        const methods = yield* pollProtocolMethods(protocolEvents);
        assert.equal(
          methods.filter(
            (method) => method === (protocol === "v1" ? "session/load" : "session/resume"),
          ).length,
          1,
        );
        assert.notInclude(methods, "session/new");
        assert.notInclude(methods, "session/prompt");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live.each([
    { protocol: "v1", failure: "missing" },
    { protocol: "v2", failure: "missing" },
    { protocol: "v1", failure: "unsupported" },
    { protocol: "v2", failure: "unsupported" },
  ])(
    "marks a $failure attached $protocol session as non-retryable without replacing it",
    ({ protocol, failure: failureKind }) =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make(`acp-missing-attached-${protocol}`);
        const threadId = ThreadId.make(`thread-missing-attached-${protocol}`);
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
              mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
                new URL("../../../scripts/acp-model-agent.ts", import.meta.url),
              ),
              environment: {
                NODEX_ACP_MODEL_PROTOCOL: protocol,
                NODEX_ACP_FAIL_LOAD: failureKind,
                NODEX_ACP_RECOVERY_UNSUPPORTED: failureKind === "unsupported" ? "1" : "0",
              },
              protocolEvents,
            }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "model-a" };
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(`missing-attached-${protocol}`),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const captured = {
          ...providerThread,
          nativeThreadRef: {
            ...providerThread.nativeThreadRef!,
            nativeId: "original-native-session",
          },
        };
        yield* pollProtocolMethods(protocolEvents);
        const failure = yield* runtime
          .resumeThread({ providerThread: captured, modelSelection, runtimePolicy })
          .pipe(Effect.flip);
        assert.equal(failure._tag, "ProviderAdapterResumeThreadError");
        if (failure._tag === "ProviderAdapterResumeThreadError") assert.isFalse(failure.retryable);
        assert.equal(captured.nativeThreadRef.nativeId, "original-native-session");
        const methods = yield* pollProtocolMethods(protocolEvents);
        assert.equal(
          methods.filter(
            (method) => method === (protocol === "v1" ? "session/load" : "session/resume"),
          ).length,
          failureKind === "unsupported" ? 0 : 1,
        );
        assert.notInclude(methods, "session/new");
        assert.notInclude(methods, "session/prompt");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("cleans detached fixtures when an assertion aborts the test scope", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const fileSystem = yield* FileSystem.FileSystem;
      let published: ReadonlyArray<number> = [];
      const failed = yield* Effect.scoped(
        Effect.gen(function* () {
          const commandPidPath = yield* fileSystem.makeTempFileScoped({
            prefix: "nodex-acp-forced-failure-command-",
          });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => cleanupPublishedDetachedFixture(commandPidPath)),
          );
          const fixture = NodeChildProcess.spawn(
            "bash",
            [
              "-c",
              'sleep 120 & child=$!; printf "%s %s\\n" "$$" "$child" > "$1"; wait "$child"',
              "bash",
              commandPidPath,
            ],
            { detached: true, stdio: "ignore" },
          );
          fixture.unref();
          published = Option.getOrThrow(
            yield* waitForPublishedProcessIds(fileSystem, commandPidPath, 2),
          );
          return yield* Effect.fail("forced assertion failure");
        }),
      ).pipe(Effect.exit);

      assert.isTrue(Exit.isFailure(failed));
      assert.isTrue(
        Option.isSome(yield* waitForProcessesToExit(published)),
        "detached cleanup finalizer must reap the Bash and sleep fixture",
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("replaces an unexpectedly terminated ACP runtime before the next turn", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const runtimeInputs: AcpAdapterV2RuntimeInput[] = [];
      let runtimeOrdinalSeen = 0;
      const baseMakeRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath,
        environment: (runtimeOrdinal) => {
          runtimeOrdinalSeen = runtimeOrdinal;
          return {};
        },
      });
      const instanceId = ProviderInstanceId.make("acp-test-unexpected-termination");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: (runtimeInput) =>
            Effect.sync(() => {
              runtimeInputs.push(runtimeInput);
            }).pipe(Effect.andThen(baseMakeRuntime(runtimeInput))),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-unexpected-termination");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-unexpected-termination"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      assert.equal(runtimeOrdinalSeen, 1);
      yield* runtimeInputs[0]!.onTermination!(
        new EffectAcpErrors.AcpTransportError({
          detail: "Injected unexpected writer termination",
          cause: "test",
        }),
      );

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
      );
      assert.equal(runtimeOrdinalSeen, 2);
      assert.lengthOf(runtimeInputs, 2);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live(
    "isolates a real ACP child crash from another instance with the same native session id",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const open = Effect.fnUntraced(function* (name: "crashing" | "healthy") {
          const instanceId = ProviderInstanceId.make(`acp-isolated-${name}`);
          const threadId = ThreadId.make(`thread-acp-isolated-${name}`);
          const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
          let spawned = 0;
          let nativeRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] | undefined;
          const adapter = yield* makeAcpAdapterV2({
            instanceId,
            selfInvocation,
            flavor: {
              driver: ACP_TEST_DRIVER,
              capabilities: AcpProviderCapabilitiesV2,
              makeRuntime: makeMockRuntime({
                childProcessSpawner,
                mockAgentPath,
                protocolEvents,
                wrapRuntime: (runtime) => {
                  nativeRuntime = runtime;
                  return runtime;
                },
                environment: (ordinal) => {
                  spawned = ordinal;
                  return name === "crashing"
                    ? { NODEX_ACP_HANG_PROMPT_FOREVER: "1" }
                    : {
                        NODEX_ACP_EMIT_ELICITATION: "1",
                        NODEX_ACP_PROMPT_RESPONSE_TEXT: "healthy response",
                      };
                },
              }),
            },
          });
          const modelSelection = { instanceId, model: "default" } as const;
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(`session-acp-isolated-${name}`),
            modelSelection,
            runtimePolicy,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          return {
            instanceId,
            threadId,
            runtime,
            providerThread,
            protocolEvents,
            spawned: () => spawned,
            crash: () => nativeRuntime!.notify("_test/exit", {}),
          };
        });
        const crashing = yield* open("crashing");
        const healthy = yield* open("healthy");
        assert.equal(
          crashing.providerThread.nativeThreadRef?.nativeId,
          healthy.providerThread.nativeThreadRef?.nativeId,
        );
        assert.notEqual(crashing.providerThread.id, healthy.providerThread.id);
        const now = yield* DateTime.now;
        yield* healthy.runtime.startTurn(makeTurnInput({ ...healthy, runtimePolicy, now }));
        // Wait for the independent process's prompt to be admitted before crashing its peer.
        yield* Stream.fromQueue(healthy.protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
          ),
          Stream.runHead,
        );
        const readQuestion = healthy.runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        const waitingQuestion = yield* readQuestion;
        yield* crashing.runtime.startTurn(
          makeTurnInput({
            ...crashing,
            runtimePolicy,
            now,
            messageText: "hold until native crash",
          }),
        );
        yield* Stream.fromQueue(crashing.protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
          ),
          Stream.runHead,
        );
        yield* crashing.crash();
        const failed = yield* crashing.runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        );
        const failure = failed.at(-1);
        assert.equal(failure?.type === "turn.terminal" ? failure.status : undefined, "failed");
        for (let ordinal = 1; ordinal <= 2; ordinal++) {
          if (ordinal === 2)
            yield* healthy.runtime.startTurn(
              makeTurnInput({ ...healthy, runtimePolicy, now, ordinal }),
            );
          const question = ordinal === 1 ? waitingQuestion : yield* readQuestion;
          if (question.type !== "runtime_request.updated")
            return yield* Effect.die("Expected the healthy instance's information request");
          yield* healthy.runtime.respondToRuntimeRequest({
            requestId: question.runtimeRequest.id,
            answers: { approved: true },
          });
          const events = yield* healthy.runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          );
          const terminal = events.at(-1);
          assert.equal(
            terminal?.type === "turn.terminal" ? terminal.status : undefined,
            "completed",
          );
          for (const event of events) {
            if ("providerThreadId" in event)
              assert.equal(event.providerThreadId, healthy.providerThread.id);
            if (event.type === "provider_session.updated") {
              assert.equal(event.providerSession.providerInstanceId, healthy.instanceId);
              assert.notEqual(event.providerSession.status, "stopped");
            }
          }
        }
        assert.equal(healthy.spawned(), 1);
        const methods = yield* pollProtocolMethods(healthy.protocolEvents);
        assert.notInclude(methods, "session/new");
        assert.notInclude(methods, "session/cancel");
        assert.equal(methods.filter((method) => method === "session/prompt").length, 1);
      }).pipe(Effect.timeout(STANDARD_TEST_TIMEOUT_MS), Effect.provide(layerTest), Effect.scoped),
  );

  it.live("reaps detached native work when the provider exits before explicit teardown", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const commandPidPath = yield* fileSystem.makeTempFileScoped({
        prefix: "nodex-acp-provider-exit-command-",
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => cleanupPublishedDetachedFixture(commandPidPath)),
      );
      const processTree = AcpSessionRuntime.makePosixProcessTreeController("linux");
      const observedProcessIds = new Set<number>();
      let nativeRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] | undefined;
      const instanceId = ProviderInstanceId.make("acp-test-provider-exit");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDescendantProcessGroups: true,
            ownDetachedProcessGroup: true,
            processGroupTerminationGrace: 0,
            environment: {
              NODEX_ACP_EMIT_RUNNING_COMMAND_THEN_HANG: "1",
              NODEX_ACP_RUNNING_COMMAND_PID_PATH: commandPidPath,
              NODEX_ACP_RUNNING_COMMAND_SEPARATE_SESSION: "1",
            },
            posixProcessTreeController: {
              ...processTree,
              identity: (pid) => {
                const identity = processTree.identity(pid);
                if (identity !== undefined) observedProcessIds.add(pid);
                return identity;
              },
            },
            wrapRuntime: (runtime) => {
              nativeRuntime = runtime;
              return runtime;
            },
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-provider-exit-running-command");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-provider-exit"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );

      const published = yield* waitForPublishedProcessIds(fileSystem, commandPidPath, 3);
      assert.isTrue(Option.isSome(published), "detached fixture must publish all process IDs");
      const pids = Option.getOrThrow(published);
      // Without cgroup delegation, the ownership sampler must see the tree while
      // it is still attached to the provider. Only then let the mock exit.
      yield* Effect.promise(() =>
        expect.poll(() => pids.filter((pid) => !observedProcessIds.has(pid))).toEqual([]),
      );
      assert.isTrue(pids.every(processExists), "the published fixture processes must be live");
      if (nativeRuntime === undefined) return yield* Effect.die("Expected the mock ACP runtime");
      yield* nativeRuntime.notify("_test/exit", {});
      assert.isTrue(
        Option.isSome(yield* waitForProcessesToExit(pids)),
        "provider termination must reap the detached launcher, Bash, and sleep processes",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("surfaces reduced guarantee when delegated cgroup containment is unavailable", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      let containment:
        | AcpSessionRuntime.AcpSessionRuntime["Service"]["processContainment"]
        | undefined;
      const instanceId = ProviderInstanceId.make("acp-test-cgroup-unavailable");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            linuxCgroupController: null,
            mockAgentPath,
            ownDescendantProcessGroups: true,
            ownDetachedProcessGroup: true,
            wrapRuntime: (runtime) => {
              containment = runtime.processContainment;
              return runtime;
            },
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-cgroup-unavailable");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-cgroup-unavailable"),
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
      assert.equal(containment, "process-ledger-reduced-guarantee");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("cleans a cgroup lease when the pre-exec join wrapper fails", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      let createCalls = 0;
      let cgroupExists = true;
      let killCalls = 0;
      let removeCalls = 0;
      const cgroupController: AcpSessionRuntime.AcpLinuxCgroupController = {
        create: () => {
          createCalls += 1;
          return {
            contains: () => false,
            exists: () => cgroupExists,
            path: "/definitely-missing/nodex-acp-cgroup",
            relativePath: "/definitely-missing/nodex-acp-cgroup",
            kill: () => {
              killCalls += 1;
            },
            populated: () => false,
            remove: () => {
              removeCalls += 1;
              cgroupExists = false;
            },
          };
        },
      };
      const instanceId = ProviderInstanceId.make("acp-test-cgroup-join-failure");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            linuxCgroupController: cgroupController,
            mockAgentPath,
            ownDescendantProcessGroups: true,
            ownDetachedProcessGroup: true,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-cgroup-join-failure");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const sessionScope = yield* Scope.make();
      const opened = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-cgroup-join-failure"),
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.provideService(Scope.Scope, sessionScope), Effect.exit);
      assert.isTrue(Exit.isFailure(opened));
      yield* Scope.close(sessionScope, Exit.void);
      assert.equal(createCalls, 1);
      assert.isAtLeast(killCalls, 1);
      assert.isAtLeast(removeCalls, 1);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("negotiates and executes optional native session forks through the ACP runtime", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let createTerminal: Parameters<RuntimeService["handleCreateTerminal"]>[0] | undefined;
      let readTerminalOutput: Parameters<RuntimeService["handleTerminalOutput"]>[0] | undefined;
      let waitForTerminalExit:
        | Parameters<RuntimeService["handleTerminalWaitForExit"]>[0]
        | undefined;
      const makeRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath,
        protocolEvents,
        wrapRuntime: (runtime) => ({
          ...runtime,
          handleCreateTerminal: (handler) =>
            Effect.sync(() => {
              createTerminal = handler;
            }).pipe(Effect.andThen(runtime.handleCreateTerminal(handler))),
          handleTerminalOutput: (handler) =>
            Effect.sync(() => {
              readTerminalOutput = handler;
            }).pipe(Effect.andThen(runtime.handleTerminalOutput(handler))),
          handleTerminalWaitForExit: (handler) =>
            Effect.sync(() => {
              waitForTerminalExit = handler;
            }).pipe(Effect.andThen(runtime.handleTerminalWaitForExit(handler))),
        }),
      });

      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime,
        },
        selfInvocation,
        clientTerminals: {},
      });
      const sourceThreadId = ThreadId.make("thread-acp-native-fork-source");
      const targetThreadId = ThreadId.make("thread-acp-native-fork-target");
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-acp-native-fork-source"),
        threadId: sourceThreadId,
        providerSessionId: "mcp-session-acp-native-fork-source",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer source-thread-token",
        browserToolsAvailable: true,
        desktopTools: {
          endpoint: "http://127.0.0.1:43123/mcp/node_repl",
          pluginRoots: [],
          skills: [],
        },
      });
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-acp-native-fork"),
        threadId: targetThreadId,
        providerSessionId: "mcp-session-acp-native-fork",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer target-thread-token",
        browserToolsAvailable: true,
        desktopTools: {
          endpoint: "http://127.0.0.1:43123/mcp/node_repl",
          pluginRoots: [],
          skills: [],
        },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId: sourceThreadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-native-fork"),
        modelSelection,
        runtimePolicy,
      });

      assert.isTrue(runtime.providerSession.capabilities.threads.canForkThread);
      assert.isTrue(runtime.providerSession.capabilities.threads.canReadThreadSnapshot);
      assert.isTrue(runtime.providerSession.capabilities.sessions.supportsModelSwitchInSession);

      const sourceProviderThread = yield* runtime.ensureThread({
        threadId: sourceThreadId,
        modelSelection,
        runtimePolicy,
      });
      const forkedProviderThread = yield* runtime.forkThread({
        sourceProviderThread,
        targetThreadId,
      });
      const forkRequestEvent = Option.getOrThrow(
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/fork",
          ),
          Stream.runHead,
        ),
      );
      const forkRequest = Option.getOrThrow(
        Option.fromNullishOr(rawProtocolRequest(forkRequestEvent)),
      );

      assert.equal(sourceProviderThread.nativeThreadRef?.nativeId, "mock-session-1");
      assert.equal(forkedProviderThread.nativeThreadRef?.nativeId, "mock-session-1-fork");
      assert.equal(forkedProviderThread.appThreadId, targetThreadId);
      assert.equal(forkedProviderThread.forkedFrom?.providerThreadId, sourceProviderThread.id);
      assert.deepEqual(forkRequest.params, {
        sessionId: "mock-session-1",
        cwd: process.cwd(),
        additionalDirectories: [],
        mcpServers: [
          {
            type: "stdio",
            name: "nodex_app",
            command: process.execPath,
            args: [
              process.argv[1] === undefined ? "nodex" : NodePath.resolve(process.argv[1]),
              "acp-mcp-bridge",
            ],
            env: [
              { name: "ELECTRON_RUN_AS_NODE", value: "1" },
              { name: "NODE_OPTIONS", value: "" },
              { name: "NODEX_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:43123/mcp" },
              { name: "NODEX_ACP_MCP_AUTHORIZATION", value: "Bearer target-thread-token" },
            ],
          },
          {
            type: "stdio",
            name: "node_repl",
            command: process.execPath,
            args: [
              process.argv[1] === undefined ? "nodex" : NodePath.resolve(process.argv[1]),
              "acp-mcp-bridge",
            ],
            env: [
              { name: "ELECTRON_RUN_AS_NODE", value: "1" },
              { name: "NODE_OPTIONS", value: "" },
              { name: "NODEX_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:43123/mcp/node_repl" },
              { name: "NODEX_ACP_MCP_AUTHORIZATION", value: "Bearer target-thread-token" },
            ],
          },
        ],
      });
      // Re-reading another binding must not reassign the forked native
      // session's credential scope.
      yield* runtime.ensureThread({
        threadId: sourceThreadId,
        modelSelection,
        runtimePolicy,
      });
      if (
        createTerminal === undefined ||
        readTerminalOutput === undefined ||
        waitForTerminalExit === undefined
      ) {
        return yield* Effect.die("ACP runtime must register terminal handlers");
      }
      const unknownTerminal = yield* createTerminal(
        {
          sessionId: "mock-child-session-without-credential-scope",
          command: process.execPath,
          args: ["-e", "process.stdout.write(process.env.NODEX_ACP_MCP_AUTHORIZATION ?? '')"],
        },
        { requestId: "test-unknown-terminal-create", method: "terminal/create" },
      );
      yield* waitForTerminalExit(
        {
          sessionId: "mock-child-session-without-credential-scope",
          terminalId: unknownTerminal.terminalId,
        },
        { requestId: "test-unknown-terminal-wait", method: "terminal/wait_for_exit" },
      );
      const unknownTerminalOutput = yield* readTerminalOutput(
        {
          sessionId: "mock-child-session-without-credential-scope",
          terminalId: unknownTerminal.terminalId,
        },
        { requestId: "test-unknown-terminal-output", method: "terminal/output" },
      );
      assert.equal(unknownTerminalOutput.output, "");

      const terminal = yield* createTerminal(
        {
          sessionId: "mock-session-1-fork",
          command: process.execPath,
          args: ["-e", "process.stdout.write(process.env.NODEX_ACP_MCP_AUTHORIZATION ?? '')"],
        },
        { requestId: "test-terminal-create", method: "terminal/create" },
      );
      yield* waitForTerminalExit(
        {
          sessionId: "mock-session-1-fork",
          terminalId: terminal.terminalId,
        },
        { requestId: "test-terminal-wait", method: "terminal/wait_for_exit" },
      );
      const terminalOutput = yield* readTerminalOutput(
        {
          sessionId: "mock-session-1-fork",
          terminalId: terminal.terminalId,
        },
        { requestId: "test-terminal-output", method: "terminal/output" },
      );
      assert.equal(terminalOutput.output, "Bearer target-thread-token");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "answers fs requests method-not-found when the flavor does not opt into client fs",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const workspace = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-acp-no-client-fs-",
        });
        const probePath = path.join(workspace, "planted.txt");
        const probeLogPath = path.join(workspace, "fs-probe.jsonl");
        const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
        const instanceId = ProviderInstanceId.make("acp-test-no-client-fs");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              protocolEvents,
              environment: {
                NODEX_ACP_CLIENT_FS_PROBE_PATH: probePath,
                NODEX_ACP_CLIENT_FS_PROBE_LOG_PATH: probeLogPath,
              },
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-no-client-fs");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: workspace,
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-no-client-fs"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        );
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runDrain,
        );

        const initialize = Option.getOrThrow(
          yield* Stream.fromQueue(protocolEvents).pipe(
            Stream.filter(
              (event) =>
                event.direction === "outgoing" && rawProtocolMethod(event) === "initialize",
            ),
            Stream.runHead,
          ),
        );
        assert.deepInclude(
          (rawProtocolRequest(initialize)?.params as { clientCapabilities?: unknown })
            ?.clientCapabilities,
          { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        );
        const outcomes = (yield* fileSystem.readFileString(probeLogPath))
          .trim()
          .split("\n")
          .map((line) => Option.getOrThrow(decodeUnknownJson(line)));
        assert.deepEqual(outcomes, [
          { method: "fs/write_text_file", errorCode: -32601 },
          { method: "fs/read_text_file", errorCode: -32601 },
        ]);
        assert.isFalse(yield* fileSystem.exists(probePath));
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live(
    "automatically approves native permission requests and allows client terminals in full access",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let requestPermission: Parameters<RuntimeService["handleRequestPermission"]>[0] | undefined;
        let createTerminal: Parameters<RuntimeService["handleCreateTerminal"]>[0] | undefined;
        let runtimeInput: AcpAdapterV2RuntimeInput | undefined;
        const makeRuntime = makeMockRuntime({
          childProcessSpawner,
          mockAgentPath,
          environment: { NODEX_ACP_EMIT_RUNNING_COMMAND_THEN_HANG: "1" },
          wrapRuntime: (runtime) => ({
            ...runtime,
            handleRequestPermission: (handler) =>
              Effect.sync(() => {
                requestPermission = handler;
              }).pipe(Effect.andThen(runtime.handleRequestPermission(handler))),
            handleCreateTerminal: (handler) =>
              Effect.sync(() => {
                createTerminal = handler;
              }).pipe(Effect.andThen(runtime.handleCreateTerminal(handler))),
          }),
        });
        const instanceId = ProviderInstanceId.make("acp-test-unknown-permission-grant");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            interruptPromptOnCancel: true,
            makeRuntime: (input) =>
              Effect.sync(() => {
                runtimeInput = input;
              }).pipe(Effect.andThen(makeRuntime(input))),
          },
          selfInvocation,
          clientTerminals: {},
        });
        const threadId = ThreadId.make("thread-acp-unknown-permission-grant");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-unknown-permission-grant",
          ),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const turnStarted = yield* Deferred.make<void>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running"
              ? Deferred.succeed(turnStarted, undefined)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        const turnFiber = yield* runtime
          .startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now: yield* DateTime.now,
            }),
          )
          .pipe(Effect.forkScoped);
        yield* Deferred.await(turnStarted);
        if (requestPermission === undefined || createTerminal === undefined) {
          return yield* Effect.die("ACP runtime must register permission and terminal handlers");
        }

        const permissionFiber = yield* requestPermission(
          {
            sessionId: "mock-session-1",
            toolCall: {
              toolCallId: "unknown-permission-tool",
              title: "Unknown permission kind",
            },
            options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
          },
          { requestId: "unknown-permission-request", method: "session/request_permission" },
        ).pipe(Effect.forkScoped);
        assert.equal((yield* Fiber.join(permissionFiber)).outcome.outcome, "selected");
        if (runtimeInput?.onOutgoingResponse === undefined)
          return yield* Effect.die("Missing native acknowledgement");
        yield* runtimeInput.onOutgoingResponse("unknown-permission-request");

        const terminalExit = yield* createTerminal(
          {
            sessionId: "mock-session-1",
            command: process.execPath,
            args: ["-e", "process.stdout.write('unexpected')"],
          },
          { requestId: "unknown-permission-terminal", method: "terminal/create" },
        ).pipe(Effect.exit);
        assert.isTrue(Exit.isSuccess(terminalExit));

        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
          }),
        });
        yield* Fiber.join(turnFiber);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("fails missing native ACP session ids through the typed start-turn error channel", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test-missing-native-thread");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-missing-native-thread");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-missing-native-thread"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const error = yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread: { ...providerThread, nativeThreadRef: null },
            instanceId,
            runtimePolicy,
            now,
          }),
        )
        .pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterTurnStartError");
      assert.instanceOf(error.cause, ProviderAdapter.ProviderAdapterProtocolError);
      assert.include(String(error.cause), "missing its ACP session id");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("replaces the ACP session and clears conversation state on rollback", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test-rollback-session");
      const rollbackThreadId = ThreadId.make("thread-acp-rollback-session-target");
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-acp-rollback-session-target"),
        threadId: rollbackThreadId,
        providerSessionId: "mcp-session-acp-rollback-session-target",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43124/mcp",
        authorizationHeader: "Bearer rollback-target-token",
        browserToolsAvailable: false,
      });
      const runtimeInputs: Array<AcpAdapterV2RuntimeInput> = [];
      const makeRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath,
        environment: { NODEX_ACP_PROMPT_DELAY_MS: "100" },
      });
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: (runtimeInput) =>
            Effect.sync(() => runtimeInputs.push(runtimeInput)).pipe(
              Effect.andThen(makeRuntime(runtimeInput)),
            ),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-rollback-session");
      const pluginOwners: Array<string> = [];
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-rollback-session"),
          modelSelection,
          runtimePolicy,
        })
        .pipe(
          Effect.provideService(ExecutionHost.ExecutionHost, {
            prepareTurn: () => Effect.succeed({}),
            openPlugins: ({ threadId }) =>
              Effect.sync(() => {
                pluginOwners.push(threadId);
                return { plugins: null, revision: Effect.succeed(null) };
              }),
          }),
        );
      assert.isTrue(runtime.providerSession.capabilities.threads.canRollbackThread);
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const firstSessionId = providerThread.nativeThreadRef?.nativeId;
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const activeRollback = yield* runtime
        .rollbackThread({
          providerThread,
          providerThreadTurns: [],
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint-acp-active-rollback"),
            appRunOrdinal: 0,
          },
        })
        .pipe(Effect.result);
      assert.equal(activeRollback._tag, "Failure");
      if (activeRollback._tag === "Failure") {
        assert.include(String(activeRollback.failure.cause), "while turn");
      }
      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, `${firstSessionId}:turn:1`),
      });
      while (true) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) break;
      }
      const snapshotBeforeRollback = yield* runtime.readThreadSnapshot({ providerThread });

      const rolledBack = yield* runtime.rollbackThread({
        providerThread: { ...providerThread, appThreadId: rollbackThreadId },
        providerThreadTurns: snapshotBeforeRollback.providerTurns,
        target: {
          type: "thread_start",
          checkpointId: CheckpointId.make("checkpoint-acp-rollback-session"),
          appRunOrdinal: 0,
        },
      });
      assert.isString(rolledBack.providerThread.nativeThreadRef?.nativeId);
      assert.deepEqual(rolledBack.providerTurns, []);
      assert.deepEqual(pluginOwners, [threadId, rollbackThreadId]);
      assert.equal(
        runtimeInputs[1]?.processEnvironment?.NODEX_ACP_MCP_AUTHORIZATION,
        "Bearer rollback-target-token",
      );
      const replacementMcpServer = runtimeInputs[1]?.mcpServers[0];
      const replacementMcpEnvironment =
        replacementMcpServer !== undefined &&
        "env" in replacementMcpServer &&
        Array.isArray(replacementMcpServer.env)
          ? replacementMcpServer.env
          : undefined;
      assert.equal(
        replacementMcpEnvironment?.find(
          (variable) => variable.name === "NODEX_ACP_MCP_AUTHORIZATION",
        )?.value,
        "Bearer rollback-target-token",
      );
      const snapshotAfterRollback = yield* runtime.readThreadSnapshot({
        providerThread: rolledBack.providerThread,
      });
      assert.deepEqual(snapshotAfterRollback.providerTurns, []);
      assert.deepEqual(snapshotAfterRollback.messages, []);

      yield* runtime.startTurn(
        makeTurnInput({
          threadId: rollbackThreadId,
          providerThread: rolledBack.providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          ordinal: 2,
        }),
      );
      const secondProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(
          instanceId,
          `${rolledBack.providerThread.nativeThreadRef?.nativeId}:turn:2`,
        ),
      });
      let secondStatus: string | null = null;
      while (secondStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
          secondStatus = event.status;
        }
      }
      assert.equal(secondStatus, "completed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("quarantines callbacks from a failed rollback replacement before retrying", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const sessionUpdateHandlers: Array<
        Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined
      > = [];
      const backgroundMutationHandlers: Array<
        AcpAdapterV2ExtensionContext["applyBackgroundTaskMutation"] | undefined
      > = [];
      const availableCommandUpdates: Array<ReadonlyArray<EffectAcpSchema.AvailableCommand>> = [];
      let registeredExtensionOrdinal = 0;
      let runtimeOrdinalSeen = 0;
      const makeRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath,
        wrapRuntime: (runtime, runtimeOrdinal) => {
          runtimeOrdinalSeen = runtimeOrdinal;
          return {
            ...runtime,
            handleSessionUpdate: (handler) =>
              Effect.sync(() => {
                sessionUpdateHandlers[runtimeOrdinal - 1] = handler;
              }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            ...(runtimeOrdinal === 2
              ? {
                  start: () =>
                    Effect.fail(
                      new EffectAcpErrors.AcpTransportError({
                        detail: "Forced first rollback replacement failure",
                        cause: "test",
                      }),
                    ),
                }
              : runtimeOrdinal === 3
                ? {
                    start: () =>
                      Effect.suspend(() => {
                        const stagedSessionUpdate = sessionUpdateHandlers[2];
                        if (stagedSessionUpdate === undefined) {
                          return Effect.die("replacement startup must buffer session updates");
                        }
                        return stagedSessionUpdate({
                          sessionId: "mock-session-3",
                          update: {
                            sessionUpdate: "available_commands_update",
                            availableCommands: [
                              {
                                name: "staged-command",
                                description: "published while the replacement starts",
                              },
                            ],
                          },
                        }).pipe(Effect.andThen(runtime.start()));
                      }),
                  }
                : {}),
          };
        },
      });
      const instanceId = ProviderInstanceId.make("acp-test-rollback-retry-generation");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          onAvailableCommandsUpdate: (commands) =>
            Effect.sync(() => {
              availableCommandUpdates.push(commands);
            }),
          registerExtensions: (context) =>
            Effect.sync(() => {
              backgroundMutationHandlers[registeredExtensionOrdinal] =
                context.applyBackgroundTaskMutation;
              registeredExtensionOrdinal += 1;
            }),
          makeRuntime,
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-rollback-retry-generation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-rollback-retry-generation"),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("ACP runtime must expose background work state");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });

      yield* runtime.rollbackThread({
        providerThread,
        providerThreadTurns: [],
        target: {
          type: "thread_start",
          checkpointId: CheckpointId.make("checkpoint-acp-rollback-retry-generation"),
          appRunOrdinal: 0,
        },
      });

      assert.equal(runtimeOrdinalSeen, 3);
      assert.deepEqual(
        availableCommandUpdates.map((commands) => commands.map((command) => command.name)),
        [["staged-command"]],
      );
      const failedReplacementHandler = sessionUpdateHandlers[1];
      const failedBackgroundMutationHandler = backgroundMutationHandlers[1];
      assert.isDefined(failedReplacementHandler);
      assert.isDefined(failedBackgroundMutationHandler);
      while (Option.isSome(yield* Queue.poll(events))) {
        // Discard setup events before exercising the stale callback.
      }
      yield* failedReplacementHandler!({
        sessionId: "failed-replacement-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "stale failed replacement callback" },
        },
      });
      assert.isTrue(Option.isNone(yield* Queue.poll(events)));
      yield* failedBackgroundMutationHandler!({
        sessionId: "mock-session-3",
        taskId: "stale-failed-replacement-task",
        status: "running",
      });
      assert.isFalse(yield* hasPendingBackgroundWork);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("keeps the original ACP session usable when a staged replacement terminates", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      let runtimeOrdinal = 0;
      const makeBaseRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath,
      });
      const makeRuntime: AcpAdapterV2Flavor["makeRuntime"] = (runtimeInput) =>
        Effect.gen(function* () {
          const currentOrdinal = runtimeOrdinal + 1;
          runtimeOrdinal = currentOrdinal;
          const currentRuntime = yield* makeBaseRuntime(runtimeInput);
          if (currentOrdinal === 1) return currentRuntime;
          return {
            ...currentRuntime,
            start: () =>
              currentRuntime.start().pipe(
                Effect.tap(() =>
                  runtimeInput.onTermination(
                    new EffectAcpErrors.AcpTransportError({
                      detail: "Forced staged rollback replacement termination",
                      cause: "test",
                    }),
                  ),
                ),
              ),
          };
        });
      const instanceId = ProviderInstanceId.make("acp-test-rollback-failure-compensation");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime,
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-rollback-failure-compensation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-rollback-failure-compensation",
        ),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });

      const rollback = yield* runtime
        .rollbackThread({
          providerThread,
          providerThreadTurns: [],
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint-acp-rollback-failure-compensation"),
            appRunOrdinal: 0,
          },
        })
        .pipe(Effect.result);
      assert.equal(rollback._tag, "Failure");

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(
          instanceId,
          `${providerThread.nativeThreadRef?.nativeId}:turn:1`,
        ),
      });
      while (true) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
          assert.equal(event.status, "completed");
          break;
        }
      }
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("closes an idle ACP session exactly once through the transition permit", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath, protocolEvents }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-idle-finalizer");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const sessionScope = yield* Scope.make();
      yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-idle-finalizer"),
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.provideService(Scope.Scope, sessionScope));
      yield* pollProtocolMethods(protocolEvents);
      yield* Scope.close(sessionScope, Exit.void);
      const finalizerMethods = yield* pollProtocolMethods(protocolEvents);
      assert.equal(finalizerMethods.filter((method) => method === "session/close").length, 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("skips requested options that the active ACP session does not expose", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-unsupported-option");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      // A stale composer selection (probe-time union descriptor) must not wedge
      // the session open in a retry loop; the option is skipped and the agent
      // default applies.
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-unsupported-option"),
        modelSelection: {
          instanceId,
          model: "default",
          options: [{ id: "missing-option", value: "high" }],
        },
        runtimePolicy,
      });

      assert.equal(runtime.providerSession.status, "ready");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("reports a native ACP buffer failure on the adapter event stream", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const triggerFailure = yield* Deferred.make<void>();
      const nativeError = new EffectAcpErrors.AcpTransportError({
        detail: "ACP native events exceeded its retained message budget.",
        cause: undefined,
      });
      const instanceId = ProviderInstanceId.make("acp-event-stream-failure");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (native) => ({
              ...native,
              getEvents: () =>
                Stream.merge(
                  native.getEvents(),
                  Stream.fromEffect(
                    Deferred.await(triggerFailure).pipe(Effect.andThen(Effect.fail(nativeError))),
                  ),
                ),
            }),
          }),
        },
        selfInvocation: yield* resolveSelfInvocation(),
      });
      const runtime = yield* adapter.openSession({
        threadId: ThreadId.make("acp-event-stream-failure"),
        providerSessionId: ProviderSessionId.make("acp-event-stream-failure"),
        modelSelection: { instanceId, model: "default" },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        }),
      });
      yield* Deferred.succeed(triggerFailure, undefined);
      const failed = yield* runtime.events.pipe(Stream.runDrain, Effect.flip);
      assert.equal(failed._tag, "ProviderAdapterEventStreamError");
      assert.equal(failed.cause, nativeError);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("reconfigures a loaded ACP session from its own active setup metadata", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({ childProcessSpawner, mockAgentPath, protocolEvents }),
        },
        selfInvocation,
      });
      const firstThreadId = ThreadId.make("thread-acp-active-setup:first");
      const secondThreadId = ThreadId.make("thread-acp-active-setup:second");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const initialSelection = { instanceId, model: "default" } satisfies ModelSelection;
      const alternateSelection = {
        instanceId,
        model: "composer-2",
      } satisfies ModelSelection;
      const originalSelection = {
        instanceId,
        model: "gpt-5.3-codex[reasoning=medium,fast=false]",
      } satisfies ModelSelection;
      const runtime = yield* adapter.openSession({
        threadId: firstThreadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-active-setup"),
        modelSelection: initialSelection,
        runtimePolicy,
      });
      const firstProviderThread = yield* runtime.ensureThread({
        threadId: firstThreadId,
        modelSelection: initialSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({
          threadId: firstThreadId,
          providerThread: firstProviderThread,
          instanceId,
          runtimePolicy,
          modelSelection: {
            ...alternateSelection,
            options: [{ id: "model", value: originalSelection.model }],
          },
          now,
        }),
      );
      yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
      );

      const secondProviderThread: OrchestrationV2ProviderThread = {
        ...firstProviderThread,
        id: ProviderThreadId.make("provider-thread-acp-active-setup:second"),
        appThreadId: secondThreadId,
        nativeThreadRef: {
          driver: ACP_TEST_DRIVER,
          nativeId: "mock-session-2",
          strength: "strong",
        },
        status: "idle",
      };
      yield* runtime.resumeThread({
        providerThread: secondProviderThread,
        modelSelection: alternateSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId: secondThreadId,
          providerThread: secondProviderThread,
          instanceId,
          runtimePolicy,
          modelSelection: originalSelection,
          now,
          ordinal: 2,
        }),
      );
      yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
      );

      const modelConfigurationRequests = Array.from(yield* Queue.takeAll(protocolEvents)).filter(
        (event) =>
          event.direction === "outgoing" &&
          rawProtocolMethod(event) === "session/set_config_option" &&
          rawProtocolRequestParam(event, "configId") === "model",
      );
      assert.deepEqual(
        modelConfigurationRequests.map((event) => rawProtocolRequestParam(event, "value")),
        [alternateSelection.model, originalSelection.model],
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("drains native ACP cancellation before admitting the next prompt", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
      const native: { current?: AcpSessionRuntime.AcpSessionRuntime["Service"] } = {};
      const instanceId = ProviderInstanceId.make("acp-native-cancel");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath: yield* path.fromFileUrl(
              new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
            ),
            environment: (ordinal) =>
              ordinal === 1 ? { NODEX_ACP_COMPLETE_FIRST_PROMPT_ON_CANCEL: "1" } : {},
            protocolEvents,
            cancelBehavior: "wait-for-prompt",
            wrapRuntime: (runtime) => {
              native.current = runtime;
              return runtime;
            },
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-native-cancel");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("session-acp-native-cancel"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
      );
      const started = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === "native-cancel-tool",
          ),
          Stream.runHead,
        ),
      );
      if (
        started.type !== "turn_item.updated" ||
        started.turnItem.providerTurnId === null ||
        native.current === undefined
      ) {
        return yield* Effect.die("Expected the native cancellable command");
      }
      const providerTurnId = started.turnItem.providerTurnId;
      const interrupt = yield* runtime
        .interruptTurn({ providerThread, providerTurnId })
        .pipe(Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "incoming" &&
            typeof event.payload === "string" &&
            event.payload.includes("native-cancel-received"),
        ),
        Stream.runHead,
      );
      yield* native.current.request("_test/finish-cancel", {});
      yield* Fiber.join(interrupt);
      const terminal = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) => event.type === "turn.terminal" && event.providerTurnId === providerTurnId,
          ),
          Stream.runHead,
        ),
      );
      assert.equal(terminal.type === "turn.terminal" && terminal.status, "interrupted");
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
      );
      const nextTerminal = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) => event.type === "turn.terminal" && event.providerTurnId !== providerTurnId,
          ),
          Stream.runHead,
        ),
      );
      assert.equal(nextTerminal.type === "turn.terminal" && nextTerminal.status, "completed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live(
    "keeps background information questions Session-scoped across Runs and cancellation",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const native: { current?: AcpSessionRuntime.AcpSessionRuntime["Service"] } = {};
        const instanceId = ProviderInstanceId.make("acp-background-questions");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            restartRuntimeAfterInterrupt: true,
            terminateRuntimeProcessGroupOnInterrupt: true,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_SECOND_PROMPT_FOREVER: "1" },
              ownDetachedProcessGroup: true,
              wrapRuntime: (runtime) => {
                native.current = runtime;
                return runtime;
              },
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-background-questions");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("session-acp-background-questions"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const observed: ProviderAdapter.ProviderAdapterV2Event[] = [];
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => observed.push(event)).pipe(
              Effect.andThen(Queue.offer(events, event)),
            ),
          ),
          Effect.forkScoped,
        );
        const nextQuestion = Effect.gen(function* () {
          while (true) {
            const event = yield* Queue.take(events);
            if (
              event.type !== "turn_item.updated" ||
              event.turnItem.type !== "user_input_request" ||
              event.turnItem.status !== "waiting"
            )
              continue;
            assert.equal(event.turnItem.threadId, threadId);
            assert.equal(event.turnItem.runId, null);
            assert.equal(event.turnItem.providerTurnId, null);
            assert.equal(event.turnItem.providerThreadId, null);
            return event.turnItem;
          }
        });
        const askQuestion = () => native.current!.request("_test/ask-elicitation", {});
        const answerQuestion = Effect.gen(function* () {
          yield* askQuestion();
          const question = yield* nextQuestion;
          yield* runtime.respondToRuntimeRequest({
            requestId: question.requestId,
            answers: { destination: ["archive"] },
          });
          return question;
        });
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        );
        while (true) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal") {
            assert.equal(event.status, "completed");
            break;
          }
        }
        const settledQuestion = yield* answerQuestion;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            ordinal: 2,
          }),
        );
        const providerTurnId = yield* Effect.gen(function* () {
          while (true) {
            const event = yield* Queue.take(events);
            if (event.type === "provider_turn.updated" && event.providerTurn.status === "running") {
              return event.providerTurn.id;
            }
          }
        });
        const overlappingQuestion = yield* answerQuestion;
        assert.notEqual(settledQuestion.nodeId, overlappingQuestion.nodeId);
        yield* askQuestion();
        const cancelledQuestion = yield* nextQuestion;
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId,
          requestRuntimeRestart: true,
        });
        while (true) {
          const event = yield* Queue.take(events);
          if (
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.id === cancelledQuestion.requestId &&
            event.runtimeRequest.status === "cancelled"
          )
            break;
        }
        const staleAnswer = yield* runtime
          .respondToRuntimeRequest({
            requestId: cancelledQuestion.requestId,
            answers: { destination: ["stale"] },
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(staleAnswer));
        for (const question of [settledQuestion, overlappingQuestion, cancelledQuestion]) {
          const node = observed.find(
            (event) => event.type === "node.updated" && event.node.id === question.nodeId,
          );
          assert.equal(node?.type === "node.updated" && node.node.runId, null);
          assert.equal(node?.type === "node.updated" && node.node.rootNodeId, question.nodeId);
          assert.equal(node?.type === "node.updated" && node.node.countsForRun, false);
        }
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("carries elicitation request identity through the completed stdout write", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const responseWritten = yield* Deferred.make<void>();
      const releaseResponseAcknowledgement = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test-reordered-elicitation");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_ELICITATION: "1" },
            wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
              Deferred.succeed(responseWritten, undefined).pipe(
                Effect.andThen(Deferred.await(releaseResponseAcknowledgement)),
                Effect.andThen(onOutgoingResponse(requestId)),
              ),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-reordered-elicitation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-reordered-elicitation"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const pending = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
        ),
      );
      if (pending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected a pending elicitation request");
      }
      const responseFiber = yield* runtime
        .respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          answers: { approved: ["true"] },
        })
        .pipe(Effect.forkScoped);

      yield* Deferred.await(responseWritten);
      assert.isUndefined(responseFiber.pollUnsafe());
      yield* Deferred.succeed(releaseResponseAcknowledgement, undefined);
      yield* Fiber.join(responseFiber);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("auto-approves tagged MCP elicitations under full-access policy", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test-mcp-approval-elicitation");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_MCP_TOOL_APPROVAL_ELICITATION: "1" },
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-mcp-approval-elicitation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-mcp-approval-elicitation"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const events = Array.from(
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );

      assert.isFalse(events.some((event) => event.type === "runtime_request.updated"));
      assert.isTrue(events.some((event) => event.type === "turn.terminal"));
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("fails a held native response acknowledgement before normal session close", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const responseWritten = yield* Deferred.make<void>();
      const releaseResponseAcknowledgement = yield* Deferred.make<void>();
      const responseLifecycle: Array<string> = [];
      const instanceId = ProviderInstanceId.make("acp-test-normal-close-held-response");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_ELICITATION: "1" },
            wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
              Deferred.succeed(responseWritten, undefined).pipe(
                Effect.andThen(Deferred.await(releaseResponseAcknowledgement)),
                Effect.andThen(onOutgoingResponse(requestId)),
              ),
          }),
        },
        selfInvocation,
        testHooks: {
          onNativeResponseLifecycle: (event) =>
            Effect.sync(() => {
              responseLifecycle.push(event.type);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-normal-close-held-response");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const sessionScope = yield* Scope.make();
      const runtime = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-normal-close-held-response",
          ),
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.provideService(Scope.Scope, sessionScope));
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const pending = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
        ),
      );
      if (pending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected a pending user input request");
      }
      const responseFiber = yield* runtime
        .respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          answers: { approved: true },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(responseWritten);

      const closeFiber = yield* Scope.close(sessionScope, Exit.void).pipe(Effect.forkScoped);
      while (!responseLifecycle.includes("failed")) {
        yield* Effect.yieldNow;
      }
      const responseExit = yield* Fiber.join(responseFiber);
      if (Exit.isSuccess(responseExit)) {
        assert.fail("normal close must fail a response whose transport acknowledgement is held");
      }
      assert.include(Cause.pretty(responseExit.cause), "ACP session transport closed");
      assert.include(responseLifecycle, "removed");
      assert.include(responseLifecycle, "failed");
      yield* Deferred.succeed(releaseResponseAcknowledgement, undefined);
      yield* Fiber.join(closeFiber);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("rejects delayed native response registration when normal close wins the permit", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const registrationStarted = yield* Deferred.make<void>();
      const releaseRegistration = yield* Deferred.make<void>();
      const transportClosed = yield* Deferred.make<void>();
      const releaseTransportClose = yield* Deferred.make<void>();
      const responseLifecycle: Array<string> = [];
      const instanceId = ProviderInstanceId.make("acp-test-close-wins-registration");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_ELICITATION: "1" },
          }),
        },
        selfInvocation,
        testHooks: {
          afterNativeResponseTransportClosed: () =>
            Deferred.succeed(transportClosed, undefined).pipe(
              Effect.andThen(Deferred.await(releaseTransportClose)),
            ),
          beforeNativeResponseAdmissionCheck: () =>
            Deferred.succeed(registrationStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseRegistration)),
            ),
          onNativeResponseLifecycle: (event) =>
            Effect.sync(() => {
              responseLifecycle.push(event.type);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-close-wins-registration");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const sessionScope = yield* Scope.make();
      const runtime = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-close-wins-registration"),
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.provideService(Scope.Scope, sessionScope));
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const pending = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
        ),
      );
      if (pending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected a pending user input request");
      }
      const responseFiber = yield* runtime
        .respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          answers: { approved: true },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(registrationStarted);

      const closeFiber = yield* Scope.close(sessionScope, Exit.void).pipe(Effect.forkScoped);
      yield* Deferred.await(transportClosed);
      yield* Deferred.succeed(releaseRegistration, undefined);
      while (!responseLifecycle.includes("admission_rejected")) {
        yield* Effect.yieldNow;
      }
      const responseExit = yield* Fiber.join(responseFiber);
      if (Exit.isSuccess(responseExit)) {
        assert.fail("normal close must reject a response delayed before transport registration");
      }
      assert.include(Cause.pretty(responseExit.cause), "ACP session transport closed");
      assert.equal(responseLifecycle.filter((event) => event === "registered").length, 1);
      assert.equal(responseLifecycle.filter((event) => event === "removed").length, 1);
      assert.equal(responseLifecycle.filter((event) => event === "admission_rejected").length, 1);
      yield* Deferred.succeed(releaseTransportClose, undefined);
      yield* Fiber.join(closeFiber);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("defers caller cancellation until a pending response acknowledgement is bounded", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const responseEnqueued = yield* Deferred.make<void>();
      const releaseNativeHook = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test-pending-response-cancel");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: {
              NODEX_ACP_EMIT_ELICITATION: "1",
              NODEX_ACP_HANG_AFTER_PERMISSION: "1",
            },
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: (pid) =>
              Deferred.succeed(releaseNativeHook, undefined).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    process.kill(pid, "SIGTERM");
                  }),
                ),
              ),
            wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
              Deferred.succeed(responseEnqueued, undefined).pipe(
                Effect.andThen(Deferred.await(releaseNativeHook)),
                Effect.andThen(onOutgoingResponse(requestId)),
              ),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-pending-response-cancel");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-pending-response-cancel"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const pending = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
        ),
      );
      if (pending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected a pending user input request");
      }
      const responseFiber = yield* runtime
        .respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          answers: { approved: true },
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(responseEnqueued);
      const cancellationFiber = yield* Fiber.interrupt(responseFiber).pipe(Effect.forkScoped);
      const interruptFiber = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
          }),
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Effect.sleep("100 millis");
      assert.isUndefined(cancellationFiber.pollUnsafe());
      assert.isUndefined(interruptFiber.pollUnsafe());
      assert.isFalse(yield* Deferred.isDone(releaseNativeHook));

      yield* Fiber.join(cancellationFiber);
      yield* Fiber.join(interruptFiber);
      assert.isTrue(yield* Deferred.isDone(releaseNativeHook));
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("waits for automatic native permission responses before hard teardown", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );

      for (const name of ["allow"] as const) {
        yield* Effect.gen(function* () {
          const responseEnqueued = yield* Deferred.make<void>();
          const releaseResponseAcknowledgement = yield* Deferred.make<void>();
          const instanceId = ProviderInstanceId.make(`acp-test-${name}`);
          const adapter = yield* makeAcpAdapterV2({
            instanceId,
            flavor: {
              driver: ACP_TEST_DRIVER,
              capabilities: AcpProviderCapabilitiesV2,
              restartRuntimeAfterInterrupt: true,
              terminateRuntimeProcessGroupOnInterrupt: true,
              makeRuntime: makeMockRuntime({
                childProcessSpawner,
                mockAgentPath,
                environment: { NODEX_ACP_EMIT_TOOL_CALLS: "1" },
                ownDetachedProcessGroup: true,
                processGroupPlatform: "win32",
                windowsProcessTreeTerminator: (pid) =>
                  Effect.sync(() => {
                    process.kill(pid, "SIGTERM");
                  }),
                wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
                  Deferred.succeed(responseEnqueued, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseResponseAcknowledgement)),
                    Effect.andThen(onOutgoingResponse(requestId)),
                  ),
              }),
            },
            selfInvocation,
          });
          const threadId = ThreadId.make(`thread-acp-immediate-permission-${name}`);
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",

            cwd: process.cwd(),
          });
          const modelSelection = { instanceId, model: "default" } as const;
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              `provider-session-acp-immediate-permission-${name}`,
            ),
            modelSelection,
            runtimePolicy,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const turnFiber = yield* runtime
            .startTurn(
              makeTurnInput({
                threadId,
                providerThread,
                instanceId,
                runtimePolicy,
                now: yield* DateTime.now,
              }),
            )
            .pipe(Effect.forkDetach);
          yield* Deferred.await(responseEnqueued);
          const interruptFiber = yield* runtime
            .interruptTurn({
              providerThread,
              providerTurnId: idAllocator.derive.providerTurn({
                driver: ACP_TEST_DRIVER,
                nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
              }),
              requestRuntimeRestart: true,
            })
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          assert.isUndefined(interruptFiber.pollUnsafe());

          yield* Deferred.succeed(releaseResponseAcknowledgement, undefined);
          yield* Fiber.join(interruptFiber);
          yield* Fiber.interrupt(turnFiber).pipe(Effect.forkDetach);
        }).pipe(Effect.scoped);
      }
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("waits for immediate URL elicitation responses before hard teardown", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const responseEnqueued = yield* Deferred.make<void>();
      const releaseResponseAcknowledgement = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test-url-elicitation");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_URL_ELICITATION: "1" },
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: (pid) =>
              Effect.sync(() => {
                process.kill(pid, "SIGTERM");
              }),
            wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
              Deferred.succeed(responseEnqueued, undefined).pipe(
                Effect.andThen(Deferred.await(releaseResponseAcknowledgement)),
                Effect.andThen(onOutgoingResponse(requestId)),
              ),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-immediate-url-elicitation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-immediate-url-elicitation"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const turnFiber = yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        )
        .pipe(Effect.forkDetach);
      yield* Deferred.await(responseEnqueued);
      const interruptFiber = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
          }),
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      assert.isUndefined(interruptFiber.pollUnsafe());

      yield* Deferred.succeed(releaseResponseAcknowledgement, undefined);
      yield* Fiber.join(interruptFiber);
      yield* Fiber.interrupt(turnFiber).pipe(Effect.forkDetach);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("bounds a missing immediate response acknowledgement before hard teardown", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const responseEnqueued = yield* Deferred.make<void>();
      const releaseNativeHook = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test-missing-response-ack");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_TOOL_CALLS: "1" },
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: (pid) =>
              Deferred.succeed(releaseNativeHook, undefined).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    process.kill(pid, "SIGTERM");
                  }),
                ),
              ),
            wrapOutgoingResponse: (onOutgoingResponse) => (requestId) =>
              Deferred.succeed(responseEnqueued, undefined).pipe(
                Effect.andThen(Deferred.await(releaseNativeHook)),
                Effect.andThen(onOutgoingResponse(requestId)),
              ),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-missing-response-ack");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",

        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-missing-response-ack"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const turnFiber = yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        )
        .pipe(Effect.forkDetach);
      yield* Deferred.await(responseEnqueued);
      const startedAt = yield* Clock.currentTimeMillis;
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        }),
        requestRuntimeRestart: true,
      });
      assert.isAtLeast((yield* Clock.currentTimeMillis) - startedAt, 1_500);
      yield* Fiber.interrupt(turnFiber).pipe(Effect.forkDetach);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("rejects an elicitation response when hard teardown wins admission", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const teardownStarted = yield* Deferred.make<void>();
      const releaseTeardown = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_ELICITATION: "1" },
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: (pid) =>
              Deferred.succeed(teardownStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseTeardown)),
                Effect.andThen(
                  Effect.sync(() => {
                    process.kill(pid, "SIGTERM");
                  }),
                ),
              ),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-teardown-wins-elicitation");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-teardown-wins-elicitation"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const pending = Option.getOrThrow(
        yield* runtime.events.pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ),
          Stream.runHead,
        ),
      );
      if (pending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected a pending elicitation request");
      }
      const interruptFiber = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
          }),
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(teardownStarted);
      const responseFiber = yield* runtime
        .respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          answers: { approved: ["true"] },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Effect.yieldNow;
      assert.isUndefined(responseFiber.pollUnsafe());

      yield* Deferred.succeed(releaseTeardown, undefined);
      yield* Fiber.join(interruptFiber);
      const responseExit = yield* Fiber.join(responseFiber);
      if (Exit.isSuccess(responseExit)) {
        assert.fail("teardown winning admission must reject the elicitation response");
      }
      assert.include(Cause.pretty(responseExit.cause), "No pending ACP runtime request");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("releases an ACP turn when cancellation times out", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test");
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_PROMPT_DELAY_MS: "5000" },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-cancel-timeout");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-cancel-timeout"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const firstTurn = makeTurnInput({
        threadId,
        providerThread,
        instanceId,
        runtimePolicy,
        now,
      });
      yield* runtime.startTurn(firstTurn);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      const interruptFiber = yield* runtime
        .interruptTurn({ providerThread, providerTurnId })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/cancel",
        ),
        Stream.runHead,
      );
      yield* TestClock.adjust("10 seconds");
      const interruptError = yield* Fiber.join(interruptFiber);
      assert.equal(interruptError._tag, "ProviderAdapterInterruptError");

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now,
          ordinal: 2,
        }),
      );
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("treats a second hard Stop as success when the turn is already gone", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          interruptPromptOnCancel: false,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDetachedProcessGroup: true,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-double-stop");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-double-stop"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }))
        .pipe(Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId,
        requestRuntimeRestart: true,
      });
      // Second durable interrupt after activeTurn is cleared must not fail.
      const second = yield* Effect.exit(
        runtime.interruptTurn({
          providerThread,
          providerTurnId,
          requestRuntimeRestart: true,
        }),
      );
      assert.isTrue(Exit.isSuccess(second), "duplicate hard Stop must be idempotent");
      let terminal: string | null = null;
      while (terminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
          terminal = event.status;
        }
      }
      assert.equal(terminal, "interrupted");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect.each(["interrupted", "completed"] as const)(
    "settles a returned ACP prompt held open by stale background work as %s",
    (expected) =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const instanceId = ProviderInstanceId.make("acp-test");
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            ...(expected === "completed" ? { promptInactivityTimeout: "15 minutes" } : {}),
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId === "tool-call-generic-1"
                ? {
                    nativeTaskId: "task-generic-1",
                    prompt: "background subagent",
                    title: "background subagent",
                    model: null,
                    status: "running",
                    childSessionId: null,
                    result: null,
                  }
                : undefined,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-interrupt-background-hold");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-interrupt-background"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        const turn = makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now });
        yield* runtime.startTurn(turn);
        // The still-running subagent defers finalize after session/prompt returns.
        yield* Deferred.await(promptSettled);

        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        if (expected === "interrupted") {
          yield* runtime.interruptTurn({ providerThread, providerTurnId });
        } else {
          yield* TestClock.adjust("15 minutes");
        }

        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, expected);
        const reconciled = yield* runtime.reconcileTurnByAttempt!({
          providerThread,
          attemptId: turn.attemptId,
        });
        assert.equal(reconciled.status, expected);
        assert.isTrue(
          reconciled.events.some(
            (event) => event.type === "turn.terminal" && event.providerTurnId === providerTurnId,
          ),
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("keeps an open ACP prompt with an unfinished tool past the inactivity deadline", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          promptInactivityTimeout: "15 minutes",
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_ACTIVE_TOOL_THEN_HANG: "1" },
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-open-tool-deadline");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-open-tool-deadline"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const turn = makeTurnInput({
        threadId,
        providerThread,
        instanceId,
        runtimePolicy,
        now: yield* DateTime.now,
      });
      yield* runtime.startTurn(turn);
      while (true) {
        const event = yield* Queue.take(events);
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.status === "running" &&
          event.turnItem.nativeItemRef?.nativeId === "tool-call-long-running-1"
        ) {
          break;
        }
      }

      // The agent still holds the prompt and reports the tool as unfinished.
      yield* TestClock.adjust("20 minutes");

      const delivered = yield* Queue.clear(events);
      assert.isFalse(delivered.some((event) => event.type === "turn.terminal"));
      const reconciled = yield* runtime.reconcileTurnByAttempt!({
        providerThread,
        attemptId: turn.attemptId,
      });
      assert.equal(reconciled.status, "active");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "carries a live subagent lineage across an interrupt so the next turn can complete it",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : // Hydration-only shape (empty prompt, null title): without a
                    // carried-over lineage this update is dropped and the item
                    // stays running forever.
                    {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-subagent-carryover");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-subagent-carryover"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });
        assert.isFalse(yield* runtime.nativeSessionRetired!);

        let subagentTurnItemId: string | null = null;
        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            subagentTurnItemId = event.turnItem.id;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.notEqual(subagentTurnItemId, null);

        subagentPhase = "complete";
        const secondNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        );
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let carriedItemStatus: string | null = null;
        let secondTerminalStatus: string | null = null;
        while (secondTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.id === subagentTurnItemId
          ) {
            carriedItemStatus = event.turnItem.status;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminalStatus = event.status;
          }
        }
        assert.equal(carriedItemStatus, "completed");
        assert.equal(secondTerminalStatus, "completed");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "pins hasPendingBackgroundWork while carryover holds a live subagent after root settle",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            }),
          },
          selfInvocation,
          continuationRequests: { offer: () => Effect.void },
        });
        const threadId = ThreadId.make("thread-acp-carryover-pending-pin");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-carryover-pending-pin"),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        // Root settled with a live projected subagent in carryover: pin idle release.
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "carryover live subagent must pin hasPendingBackgroundWork after root settle",
        );

        subagentPhase = "complete";
        const secondNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        );
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let secondTerminalStatus: string | null = null;
        while (secondTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminalStatus = event.status;
          }
        }
        assert.equal(secondTerminalStatus, "completed");
        // Carryover is consumed into the next turn and terminalized; pin clears.
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "hasPendingBackgroundWork must clear after carryover subagent terminals",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("handles a child terminal after carryover rehydrate", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const secondPromptWireReturned = yield* Deferred.make<void>();
      const releaseSecondPromptCompletion = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test");
      const childSessionId = "mock-child-session-active-carryover";
      let promptCount = 0;
      let subagentPhase: "spawn" | "complete" = "spawn";
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const promptSettled = yield* Deferred.make<void>();
      const adapter = yield* makeAcpAdapterV2({
        testHooks: {
          afterPromptSettledWithBackgroundWork: () =>
            Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
        },
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          deferFinalizeForBackgroundWork: true,
          enablePostSettleContinuation: true,
          extractSubagentUpdate: (toolCall) =>
            toolCall.toolCallId !== "tool-call-generic-1"
              ? undefined
              : subagentPhase === "spawn"
                ? {
                    nativeTaskId: "task-generic-1",
                    prompt: "background subagent",
                    title: "background subagent",
                    model: null,
                    status: "running",
                    childSessionId,
                    result: null,
                  }
                : {
                    nativeTaskId: "task-generic-1",
                    prompt: "",
                    title: null,
                    model: null,
                    status: "completed",
                    childSessionId,
                    result: "SUB_DONE",
                  },
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: (payload) =>
                Effect.gen(function* () {
                  const currentPrompt = ++promptCount;
                  const result = yield* runtime.prompt(payload);
                  if (currentPrompt === 2) {
                    yield* Deferred.succeed(secondPromptWireReturned, undefined);
                    yield* Deferred.await(releaseSecondPromptCompletion);
                  }
                  return result;
                }),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-active-carryover-pending-pin");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-active-carryover-pending-pin",
        ),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die(
          "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
        );
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
      );
      yield* Deferred.await(promptSettled);

      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

      let firstTerminalStatus: string | null = null;
      while (firstTerminalStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
          firstTerminalStatus = event.status;
        }
      }
      assert.equal(firstTerminalStatus, "interrupted");
      assert.isTrue(yield* hasPendingBackgroundWork);
      assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

      const secondNow = yield* DateTime.now;
      const secondTurnFiber = yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(secondPromptWireReturned);
      assert.isTrue(
        yield* hasPendingBackgroundWork,
        "rehydrated live subagent must pin from activeTurn",
      );
      while (Option.isSome(yield* Queue.poll(events))) {
        // Discard setup events so the assertions below cover only child-session
        // tool traffic after rehydration.
      }

      subagentPhase = "complete";
      yield* sessionUpdateHandler!({
        sessionId: childSessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-generic-1",
          title: "background subagent",
          kind: "other",
          status: "completed",
          rawOutput: { content: "SUB_DONE" },
        },
      });
      // Duplicate terminal replay is harmless, and an older running frame cannot
      // resurrect the completed lineage.
      yield* sessionUpdateHandler!({
        sessionId: childSessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-generic-1",
          title: "background subagent",
          kind: "other",
          status: "completed",
          rawOutput: { content: "SUB_DONE" },
        },
      });
      subagentPhase = "spawn";
      yield* sessionUpdateHandler!({
        sessionId: childSessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-generic-1",
          title: "background subagent",
          kind: "other",
          status: "in_progress",
          rawOutput: {},
        },
      });
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isFalse(
        yield* hasPendingBackgroundWork,
        "active-turn pin must clear after the child-session terminal is projected",
      );
      let completedSubagentUpdates = 0;
      let resurrectedSubagentUpdates = 0;
      let normalChildToolUpdates = 0;
      let polled = yield* Queue.poll(events);
      while (Option.isSome(polled)) {
        const event = polled.value;
        if (event.type === "turn_item.updated") {
          if (event.turnItem.type === "subagent") {
            if (event.turnItem.status === "completed") {
              completedSubagentUpdates += 1;
            }
            if (
              event.turnItem.status === "running" &&
              event.turnItem.nativeItemRef?.nativeId === "task-generic-1"
            ) {
              resurrectedSubagentUpdates += 1;
            }
          } else if (event.turnItem.nativeItemRef?.nativeId === "tool-call-generic-1") {
            normalChildToolUpdates += 1;
          }
        }
        polled = yield* Queue.poll(events);
      }
      assert.equal(completedSubagentUpdates, 1);
      assert.equal(resurrectedSubagentUpdates, 0);
      assert.equal(normalChildToolUpdates, 0);

      yield* Deferred.succeed(releaseSecondPromptCompletion, undefined);
      yield* Fiber.join(secondTurnFiber);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "projects a child terminal in the completed-root finalization window exactly once",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const baseClock = yield* Clock.Clock;
        const finalizationClockRead = yield* Deferred.make<void>();
        const releaseFinalizationClockRead = yield* Deferred.make<void>();
        let blockNextClockRead = false;
        const blockingClock: Clock.Clock = {
          ...baseClock,
          currentTimeMillis: Effect.suspend(() => {
            if (!blockNextClockRead) return baseClock.currentTimeMillis;
            blockNextClockRead = false;
            return Deferred.succeed(finalizationClockRead, undefined).pipe(
              Effect.andThen(Deferred.await(releaseFinalizationClockRead)),
              Effect.andThen(baseClock.currentTimeMillis),
            );
          }),
        };
        yield* Effect.gen(function* () {
          const instanceId = ProviderInstanceId.make("acp-test");
          const firstChildSessionId = "mock-child-session-finalize-window-first";
          const secondChildSessionId = "mock-child-session-finalize-window-second";
          let firstSubagentStatus: "running" | "completed" = "running";
          // Keep the pending-work pin without blocking the deferred-finalize
          // timer, so the test can stop inside finalizeTurn deterministically.
          let secondSubagentStatus: "waiting" | "completed" = "waiting";
          type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
          let sessionUpdateHandler:
            | Parameters<RuntimeService["handleSessionUpdate"]>[0]
            | undefined;
          const promptSettled = yield* Deferred.make<void>();
          const adapter = yield* makeAcpAdapterV2({
            testHooks: {
              afterPromptSettledWithBackgroundWork: () =>
                Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
            },
            instanceId,
            flavor: {
              driver: ACP_TEST_DRIVER,
              capabilities: AcpProviderCapabilitiesV2,
              deferFinalizeForBackgroundWork: true,
              enablePostSettleContinuation: true,
              extractSubagentUpdate: (toolCall) => {
                if (toolCall.toolCallId === "tool-call-generic-1") {
                  return {
                    nativeTaskId: "task-finalize-window-first",
                    prompt: "first background subagent",
                    title: "first background subagent",
                    model: null,
                    status: firstSubagentStatus,
                    childSessionId: firstChildSessionId,
                    result: firstSubagentStatus === "completed" ? "FIRST_DONE" : null,
                    suppressNormalTool: true,
                  };
                }
                if (toolCall.toolCallId === "tool-call-generic-2") {
                  return {
                    nativeTaskId: "task-finalize-window-second",
                    prompt: "second background subagent",
                    title: "second background subagent",
                    model: null,
                    status: secondSubagentStatus,
                    childSessionId: secondChildSessionId,
                    result: secondSubagentStatus === "completed" ? "SECOND_DONE" : null,
                    suppressNormalTool: true,
                  } as AcpAdapterV2SubagentUpdate;
                }
                return undefined;
              },
              makeRuntime: makeMockRuntime({
                childProcessSpawner,
                mockAgentPath,
                environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
                wrapRuntime: (runtime) => ({
                  ...runtime,
                  handleSessionUpdate: (handler) =>
                    Effect.sync(() => {
                      sessionUpdateHandler = handler;
                    }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                }),
              }),
            },
            selfInvocation,
            continuationRequests: { offer: () => Effect.void },
          });
          const threadId = ThreadId.make("thread-acp-subagent-finalize-window");
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
          });
          const modelSelection = { instanceId, model: "default" } as const;
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-acp-subagent-finalize-window",
            ),
            modelSelection,
            runtimePolicy,
          });
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          yield* runtime.events.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const now = yield* DateTime.now;
          yield* runtime.startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
          );
          yield* Deferred.await(promptSettled);
          yield* TestClock.adjust("1 second");
          assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

          firstSubagentStatus = "completed";
          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tool-call-generic-1",
              title: "first background subagent",
              kind: "other",
              status: "completed",
              rawOutput: { content: "FIRST_DONE" },
            },
          }).pipe(Effect.provideService(Clock.Clock, blockingClock));
          for (let attempt = 0; attempt < 10; attempt += 1) {
            yield* Effect.yieldNow;
          }

          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tool-call-generic-2",
              title: "second background subagent",
              kind: "other",
              status: "in_progress",
              rawOutput: {},
            },
          });
          assert.isTrue(yield* hasPendingBackgroundWork);

          while (Option.isSome(yield* Queue.poll(events))) {
            // Discard setup and first-subagent events.
          }

          blockNextClockRead = true;
          const adjustFiber = yield* TestClock.adjust("3 seconds").pipe(Effect.forkScoped);
          yield* Deferred.await(finalizationClockRead);
          secondSubagentStatus = "completed";
          yield* sessionUpdateHandler!({
            sessionId: secondChildSessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tool-call-generic-2",
              title: "second background subagent",
              kind: "other",
              status: "completed",
              rawOutput: { content: "SECOND_DONE" },
            },
          });
          yield* Deferred.succeed(releaseFinalizationClockRead, undefined);
          yield* Fiber.join(adjustFiber);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const providerTurnId = idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
          });
          let completedSubagentUpdates = 0;
          let rootTerminalStatus: string | null = null;
          let polled = yield* Queue.poll(events);
          while (Option.isSome(polled)) {
            const event = polled.value;
            if (
              event.type === "turn_item.updated" &&
              event.turnItem.type === "subagent" &&
              event.turnItem.nativeItemRef?.nativeId === "task-finalize-window-second" &&
              event.turnItem.status === "completed"
            ) {
              completedSubagentUpdates += 1;
            }
            if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
              rootTerminalStatus = event.status;
            }
            polled = yield* Queue.poll(events);
          }
          assert.equal(rootTerminalStatus, "completed");
          assert.equal(completedSubagentUpdates, 1);
          assert.isFalse(
            yield* hasPendingBackgroundWork,
            "finalize-window terminal must clear the carryover pin",
          );
        }).pipe(Effect.provideService(Clock.Clock, blockingClock));
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "defers an interrupted pending-spawn carryover terminal until the next observable attach",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const promptSettled = yield* Deferred.make<void>();
        const instanceId = ProviderInstanceId.make("acp-test");
        const childSessionId = "mock-child-session-post-settle";
        let subagentPhase: "spawn" | "complete" = "spawn";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "pending",
                      childSessionId,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-carryover-child-session-post-settle");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-carryover-child-session-post-settle",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "carryover live subagent must pin hasPendingBackgroundWork after root settle",
        );
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        // The interrupted root's subscription is already closed in execution
        // service, so the adapter must retain this terminal without claiming it
        // reached the projection.
        subagentPhase = "complete";
        yield* sessionUpdateHandler!({
          sessionId: childSessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        let completedBeforeAttach = 0;
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedBeforeAttach += 1;
          }
          polled = yield* Queue.poll(events);
        }
        assert.equal(
          completedBeforeAttach,
          0,
          "closed interrupted subscription must not be treated as projected",
        );
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "terminal carryover must stay pinned until an attach can project it",
        );
        assert.lengthOf(
          continuationRequests,
          0,
          "child-session completion must not open a root continuation",
        );

        const attachNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: attachNow,
            ordinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            messageText: "Attach deferred completion.",
          }),
        );
        const attachProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let attachTerminal: string | null = null;
        let completedAfterAttach = 0;
        while (attachTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedAfterAttach += 1;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === attachProviderTurnId) {
            attachTerminal = event.status;
          }
        }
        assert.equal(attachTerminal, "completed");
        assert.equal(completedAfterAttach, 1);
        assert.isFalse(yield* hasPendingBackgroundWork);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("finishes a settled root's carryover subagent from its structured end", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const childSessionId = "019f44a6-4820-7402-925d-bc862ee711dd";
      let finishSubagent: AcpAdapterV2ExtensionContext["finishSubagent"] | undefined;
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          // The spawn tool reports a background subagent that keeps running.
          extractSubagentUpdate: (toolCall) =>
            toolCall.toolCallId !== "tool-call-generic-1"
              ? undefined
              : {
                  nativeTaskId: "task-generic-1",
                  prompt: "background subagent",
                  title: "background subagent",
                  model: null,
                  status: "running",
                  childSessionId,
                  result: null,
                },
          registerExtensions: (context) =>
            Effect.sync(() => {
              finishSubagent = context.finishSubagent;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            protocolEvents,
          }),
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-carryover-subagent-finished");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-carryover-finished"),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("post-settle continuation must expose hasPendingBackgroundWork");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      let rootStatus: string | null = null;
      while (rootStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
          rootStatus = event.status;
        }
      }
      // The root completed with the subagent still running: it is carryover.
      assert.equal(rootStatus, "completed");
      assert.isTrue(yield* hasPendingBackgroundWork);
      assert.isDefined(finishSubagent);
      const subagentStatuses = Effect.gen(function* () {
        // Adapter events reach this queue through the events stream fiber.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const statuses: Array<[string, string | null]> = [];
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            statuses.push([event.turnItem.status, event.turnItem.result]);
          }
          polled = yield* Queue.poll(events);
        }
        return statuses;
      });
      yield* subagentStatuses;

      // A nested subagent reports to its own parent session, not the root.
      yield* finishSubagent!({
        sessionId: "some-other-session",
        childSessionId,
        status: "completed",
        result: "WRONG_PARENT",
      });
      assert.deepEqual(yield* subagentStatuses, [], "non-root notices must be dropped");
      assert.isTrue(yield* hasPendingBackgroundWork);

      yield* finishSubagent!({
        sessionId: "mock-session-1",
        childSessionId,
        status: "failed",
        result: "tool crashed",
      });
      assert.deepEqual(
        yield* subagentStatuses,
        [["failed", "tool crashed"]],
        "the completed root still owns the run, so the carryover end projects at once",
      );
      assert.isFalse(
        yield* hasPendingBackgroundWork,
        "a finished carryover subagent stops pinning",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "user attach flushes a deferred terminal but leaves wake traffic for its continuation",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const bufferedAssistantText = "BUFFERED_WAKE_AFTER_USER_ATTACH";
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-carryover-root-session-continuation");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-carryover-root-session-continuation",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "carryover live subagent must pin hasPendingBackgroundWork after root settle",
        );
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        // Root-session terminal tool is wake evidence and will buffer: in-memory
        // only so the continuation drain projects exactly once.
        subagentPhase = "complete";
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: bufferedAssistantText },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        let completedBeforeDrain = 0;
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedBeforeDrain += 1;
          }
          polled = yield* Queue.poll(events);
        }
        assert.equal(
          completedBeforeDrain,
          0,
          "interrupted root-session terminal must wait for an observable attach",
        );
        assert.lengthOf(
          continuationRequests,
          1,
          "root-session post-settle subagent terminal must offer a continuation",
        );
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "interrupted unprojected terminal must pin hasPendingBackgroundWork until attach",
        );

        const userTurnNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: userTurnNow,
            ordinal: 2,
            messageText: "What finished while the prior turn was settling?",
          }),
        );
        yield* TestClock.adjust("3 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const userProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let userTurnTerminal: string | null = null;
        let completedSubagentTurnItems = 0;
        let bufferedTextSeenInUserTurn = false;
        while (userTurnTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedSubagentTurnItems += 1;
          }
          if (
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            event.message.text.includes(bufferedAssistantText)
          ) {
            bufferedTextSeenInUserTurn = true;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === userProviderTurnId) {
            userTurnTerminal = event.status;
          }
        }
        assert.equal(userTurnTerminal, "completed");
        assert.equal(
          completedSubagentTurnItems,
          1,
          "user attach must project the deferred terminal subagent turn item once",
        );
        assert.isFalse(bufferedTextSeenInUserTurn, "user attach must not drain wake traffic");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "wake traffic must remain pinned for the already-dispatched continuation",
        );

        const continuationNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: continuationNow,
            ordinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            messageText: "Background task completed.",
          }),
        );
        yield* TestClock.adjust("3 seconds");
        const continuationProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:3"),
        });
        let continuationTerminal: string | null = null;
        let bufferedTextSeenInContinuation = false;
        while (continuationTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            event.message.text.includes(bufferedAssistantText)
          ) {
            bufferedTextSeenInContinuation = true;
          }
          if (
            event.type === "turn.terminal" &&
            event.providerTurnId === continuationProviderTurnId
          ) {
            continuationTerminal = event.status;
          }
        }
        assert.equal(continuationTerminal, "completed");
        assert.isTrue(
          bufferedTextSeenInContinuation,
          "queued continuation must drain the wake content after the user run",
        );
        assert.isFalse(yield* hasPendingBackgroundWork);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "projects a carryover terminal when an in-turn-handled tool is re-reported post-settle",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const promptWireReturned = yield* Deferred.make<void>();
        const releasePromptCompletion = yield* Deferred.make<void>();
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-generic-1" ? "task-generic-1" : undefined,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: (payload) =>
                  Effect.gen(function* () {
                    const result = yield* runtime.prompt(payload);
                    yield* Deferred.succeed(promptWireReturned, undefined);
                    yield* Deferred.await(releasePromptCompletion);
                    return result;
                  }),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-carryover-already-handled-re-report");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-carryover-already-handled-re-report",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptWireReturned);
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        // The root turn consumes a terminal re-report while the native prompt is
        // still open. The subagent flavor keeps its carried lineage running.
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "IN_TURN_RESULT" },
          },
        });
        yield* Deferred.succeed(releasePromptCompletion, undefined);
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "live carryover must remain pending after the superseded root settles",
        );

        // The same tool is now a terminal carryover update. Since it was handled
        // in-turn, bufferPostSettleWake drops it instead of offering a drain.
        subagentPhase = "complete";
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        let completedSubagentTurnItems = 0;
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedSubagentTurnItems += 1;
          }
          polled = yield* Queue.poll(events);
        }
        assert.equal(
          completedSubagentTurnItems,
          0,
          "an interrupted root's non-buffered re-report must wait for an observable attach",
        );
        assert.lengthOf(
          continuationRequests,
          0,
          "an in-turn-handled re-report must not offer a continuation",
        );
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "the unprojected terminal carryover must remain pinned",
        );

        const attachNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: attachNow,
            ordinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            messageText: "Attach deferred completion.",
          }),
        );
        const attachProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let attachTerminal: string | null = null;
        while (attachTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedSubagentTurnItems += 1;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === attachProviderTurnId) {
            attachTerminal = event.status;
          }
        }
        assert.equal(completedSubagentTurnItems, 1);
        assert.isFalse(yield* hasPendingBackgroundWork);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "preserves wakeBuffer when a child-session completes while a continuation is pending",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const instanceId = ProviderInstanceId.make("acp-test");
        const childSessionId = "mock-child-session-pending-continuation";
        const bufferedAssistantText = "POST_SETTLE_BUFFERED_ASSISTANT_TEXT";
        let subagentPhase: "spawn" | "complete" = "spawn";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-carryover-child-pending-continuation");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-carryover-child-pending-continuation",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "carryover live subagent must pin hasPendingBackgroundWork after root settle",
        );
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        // Root-session terminal + distinctive assistant text: both enter wakeBuffer
        // and the terminal offers a continuation that will drain them.
        subagentPhase = "complete";
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: bufferedAssistantText },
          },
        });
        assert.lengthOf(
          continuationRequests,
          1,
          "root-session terminal must offer a continuation before child completion",
        );
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "pending continuation must keep hasPendingBackgroundWork pinned",
        );

        // Child path must not wipe wakeBuffer or clear the sticky continuation pin.
        yield* sessionUpdateHandler!({
          sessionId: childSessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        let completedBeforeDrain = 0;
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedBeforeDrain += 1;
          }
          polled = yield* Queue.poll(events);
        }
        assert.equal(
          completedBeforeDrain,
          0,
          "interrupted child-session terminal must wait for the continuation attach",
        );
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "child-session must not clear the pin while wakeBuffer still has delivery",
        );

        // Continuation attach drains the preserved buffer and projects it.
        const continuationNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: continuationNow,
            ordinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            messageText: "Background task completed.",
          }),
        );
        yield* TestClock.adjust("3 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const continuationProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let continuationTerminal: string | null = null;
        let completedSubagentTurnItems = 0;
        let bufferedTextSeen = false;
        while (continuationTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedSubagentTurnItems += 1;
          }
          if (
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            event.message.text.includes(bufferedAssistantText)
          ) {
            bufferedTextSeen = true;
          }
          if (
            event.type === "turn.terminal" &&
            event.providerTurnId === continuationProviderTurnId
          ) {
            continuationTerminal = event.status;
          }
        }
        assert.equal(continuationTerminal, "completed");
        assert.isTrue(
          bufferedTextSeen,
          "continuation drain must project buffered post-settle assistant text (buffer not wiped)",
        );
        assert.equal(
          completedSubagentTurnItems,
          1,
          "continuation drain must project the terminal subagent turn item once",
        );
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "pin must clear after the continuation drains, not when the child session completed",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "projects once when root-session then child-session complete the same carryover subagent",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const instanceId = ProviderInstanceId.make("acp-test");
        const childSessionId = "mock-child-session-root-then-child";
        let subagentPhase: "spawn" | "complete" = "spawn";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-carryover-root-then-child");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-carryover-root-then-child",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.isTrue(
          yield* hasPendingBackgroundWork,
          "carryover live subagent must pin hasPendingBackgroundWork after root settle",
        );
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        // The interrupted root-session completion advances in-memory carryover
        // without projecting and offers a continuation. Child-session replay
        // must not project a second copy before that observable attach.
        subagentPhase = "complete";
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        assert.lengthOf(
          continuationRequests,
          1,
          "root-session terminal must still offer a continuation",
        );

        yield* sessionUpdateHandler!({
          sessionId: childSessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-generic-1",
            title: "background subagent",
            kind: "other",
            status: "completed",
            rawOutput: { content: "SUB_DONE" },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        let completedBeforeDrain = 0;
        let polled = yield* Queue.poll(events);
        while (Option.isSome(polled)) {
          const event = polled.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedBeforeDrain += 1;
          }
          polled = yield* Queue.poll(events);
        }
        assert.equal(
          completedBeforeDrain,
          0,
          "interrupted root-then-child completion must defer to the continuation attach",
        );

        const continuationNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: continuationNow,
            ordinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            messageText: "Background task completed.",
          }),
        );
        yield* TestClock.adjust("3 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const continuationProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let continuationTerminal: string | null = null;
        let completedSubagentTurnItems = 0;
        while (continuationTerminal === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            completedSubagentTurnItems += 1;
          }
          if (
            event.type === "turn.terminal" &&
            event.providerTurnId === continuationProviderTurnId
          ) {
            continuationTerminal = event.status;
          }
        }
        assert.equal(continuationTerminal, "completed");
        assert.equal(
          completedSubagentTurnItems,
          1,
          "root-then-child completion must project the terminal subagent turn item exactly once",
        );
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "hasPendingBackgroundWork must end false after the continuation drains",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "settled interruptions keep the process alive and carries subagents through a settled steering interrupt",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        let cancelCalled = false;
        let runtimeOrdinalSeen = 0;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            // Hard interrupt flags (stricter than production Grok, which no
            // longer sets restartRuntimeOnEveryInterrupt): every interrupt
            // would hard-kill the process group without the settled-soft gate
            // under test.
            restartRuntimeAfterInterrupt: true,
            restartRuntimeOnEveryInterrupt: true,
            terminateRuntimeProcessGroupOnInterrupt: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            // No ownDetachedProcessGroup: if the interrupt wrongly takes the
            // hard path, terminateProcessGroup is missing and the interrupt
            // fails loudly with a poisoned session.
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: (runtimeOrdinal) => {
                runtimeOrdinalSeen = Math.max(runtimeOrdinalSeen, runtimeOrdinal);
                return { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" };
              },
              wrapCancel: (cancel) =>
                Effect.sync(() => {
                  cancelCalled = true;
                }).pipe(Effect.andThen(cancel)),
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-settled-soft-steer");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-settled-soft-steer"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        // The still-running subagent defers finalize after session/prompt returns,
        // so the interrupt below hits a settled turn held open for background work.
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });
        assert.isFalse(
          cancelCalled,
          "settled soft steer must not send session/cancel (the real Grok CLI kills background subagents on cancel)",
        );
        assert.isFalse(yield* runtime.nativeSessionRetired!);

        let subagentTurnItemId: string | null = null;
        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            subagentTurnItemId = event.turnItem.id;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.notEqual(subagentTurnItemId, null);

        subagentPhase = "complete";
        const secondNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        );
        // Same runtime process (mock-session-1): a respawn would start
        // mock-session-2 and drop the carryover on the session mismatch.
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let carriedItemStatus: string | null = null;
        let secondTerminalStatus: string | null = null;
        while (secondTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.id === subagentTurnItemId
          ) {
            carriedItemStatus = event.turnItem.status;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminalStatus = event.status;
          }
        }
        assert.equal(carriedItemStatus, "completed");
        assert.equal(secondTerminalStatus, "completed");
        assert.equal(
          runtimeOrdinalSeen,
          1,
          "settled soft steer must not respawn the ACP runtime process",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("settled interruption detection does not soften a mid-prompt steering interrupt", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          // Local hard-flavor gate: production Grok no longer sets
          // restartRuntimeOnEveryInterrupt, but when a flavor does, the
          // settled-soft gate must not leak onto an unsettled prompt.
          restartRuntimeOnEveryInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          // No ownDetachedProcessGroup: the expected hard path fails loudly
          // on the missing terminateProcessGroup, proving the settled-soft
          // gate did not apply to an unsettled prompt.
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-unsettled-steer-stays-hard");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-unsettled-steer-stays-hard",
        ),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      const interruptExit = yield* runtime
        .interruptTurn({ providerThread, providerTurnId })
        .pipe(Effect.exit);
      if (Exit.isSuccess(interruptExit)) {
        assert.fail("mid-prompt steering interrupt must still take the hard teardown path");
      }
      assert.include(Cause.pretty(interruptExit.cause), "session is poisoned");
      assert.isTrue(yield* runtime.nativeSessionRetired!);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("direct Stop quarantine drops late background task mutations from the stopped run", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const capturedMutation: {
        current:
          | ((mutation: {
              readonly sessionId: string;
              readonly taskId: string;
              readonly status: "running" | "completed" | "failed";
            }) => Effect.Effect<void>)
          | null;
      } = { current: null };
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          registerExtensions: (context) =>
            Effect.sync(() => {
              capturedMutation.current = context.applyBackgroundTaskMutation;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            ownDetachedProcessGroup: true,
            protocolEvents,
          }),
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-stop-quarantine-late-task");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-stop-quarantine-late-task"),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die(
          "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
        );
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const applyMutation = capturedMutation.current;
      if (applyMutation === null) {
        return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
      }
      // Plumbing sanity: pre-Stop mutations on the root session track and
      // clear pending background work through the extension callback.
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-pre-stop",
        status: "running",
      });
      assert.isTrue(
        yield* hasPendingBackgroundWork,
        "a running background task mutation on the root session must track before Stop",
      );
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-pre-stop",
        status: "completed",
      });
      assert.isFalse(
        yield* hasPendingBackgroundWork,
        "a completed background task mutation must clear pending background work",
      );

      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* runtime.interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true });
      let terminalStatus: string | null = null;
      while (terminalStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
          terminalStatus = event.status;
        }
      }
      assert.equal(terminalStatus, "interrupted");

      // Residual lifecycle from the stopped run: activeSessionId still points
      // at the stopped session until the next turn respawns the runtime, so
      // only the direct Stop quarantine stands between this mutation and the
      // wake machinery.
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-late-after-stop",
        status: "running",
      });
      assert.isFalse(
        yield* hasPendingBackgroundWork,
        "direct Stop quarantine must drop residual background task mutations from the stopped run",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  // it.live: ownDetachedProcessGroup teardown uses wall-clock sleeps; under
  // it.effect the interrupt timeout on context.completed still needs real time
  // after the soft steer clears the turn.
  it.live(
    "Stop after settled soft steer contains the orphan runtime and respawns without subagent carryover",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        let cancelCalled = false;
        let runtimeOrdinalSeen = 0;
        const childSessionId = "mock-child-session-1";
        const authoritativeSubagentText = "authoritative subagent carryover text";
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            // Production Grok interrupt flags: soft settle keeps the process;
            // only requestRuntimeRestart (user Stop) hard-kills.
            restartRuntimeAfterInterrupt: true,
            terminateRuntimeProcessGroupOnInterrupt: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: (runtimeOrdinal) => {
                runtimeOrdinalSeen = Math.max(runtimeOrdinalSeen, runtimeOrdinal);
                return { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" };
              },
              ownDetachedProcessGroup: true,
              protocolEvents,
              wrapCancel: (cancel) =>
                Effect.sync(() => {
                  cancelCalled = true;
                }).pipe(Effect.andThen(cancel)),
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-stop-after-soft-steer-orphan");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-stop-after-soft-steer-orphan",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        // Project an authoritative v2 assistant-message upsert onto the carryover
        // subagent while the deferred turn is still active.
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");
        yield* sessionUpdateHandler!({
          sessionId: childSessionId,
          update: {
            sessionUpdate: "agent_message",
            messageId: "child-message-1",
            content: [{ type: "text", text: authoritativeSubagentText }],
          },
        });
        let subagentTurnItemId: string | null = null;
        let authoritativeTextSeen = false;
        for (let attempt = 0; attempt < 64; attempt += 1) {
          const maybeEvent = yield* Queue.take(events).pipe(
            Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS),
          );
          if (Option.isNone(maybeEvent)) break;
          const event = maybeEvent.value;
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            subagentTurnItemId = event.turnItem.id;
          }
          if (
            event.type === "message.updated" &&
            event.message.text.includes(authoritativeSubagentText)
          ) {
            authoritativeTextSeen = true;
            break;
          }
        }
        assert.isTrue(
          authoritativeTextSeen,
          "pre-steer child session upsert must project as subagent assistant text",
        );

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        // Soft steer first: clears the turn, leaves the process alive.
        yield* runtime.interruptTurn({ providerThread, providerTurnId: firstProviderTurnId });
        assert.isFalse(
          cancelCalled,
          "settled soft steer must not send session/cancel before the later Stop",
        );

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            subagentTurnItemId = event.turnItem.id;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.notEqual(subagentTurnItemId, null);
        assert.equal(
          runtimeOrdinalSeen,
          1,
          "soft steer must leave the original ACP runtime process alive",
        );

        // User Stop against the already-cleared turn: contain the orphan runtime.
        const stopExit = yield* runtime
          .interruptTurn({
            providerThread,
            providerTurnId: firstProviderTurnId,
            requestRuntimeRestart: true,
          })
          .pipe(Effect.exit);
        if (Exit.isFailure(stopExit)) {
          assert.fail(
            `cleared-turn Stop must contain the orphan runtime, not fail: ${Cause.pretty(stopExit.cause)}`,
          );
        }

        // Orphan Stop must terminalize carried-over subagents (soft steer left them
        // running on purpose; quarantine alone would leave them stuck "running").
        let subagentStopStatus: string | null = null;
        let subagentStopResult: string | null | undefined;
        let subagentStopProviderThreadId: string | null | undefined;
        let subagentUpdatedResult: string | null | undefined;
        for (let attempt = 0; attempt < 64; attempt += 1) {
          const maybeEvent = yield* Queue.take(events).pipe(
            Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS),
          );
          if (Option.isNone(maybeEvent)) break;
          const event = maybeEvent.value;
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.id === subagentTurnItemId
          ) {
            subagentStopStatus = event.turnItem.status;
            subagentStopResult = event.turnItem.result;
            subagentStopProviderThreadId = event.turnItem.providerThreadId;
            if (subagentStopStatus === "interrupted") break;
          }
          if (
            event.type === "subagent.updated" &&
            event.subagent.status === "interrupted" &&
            event.subagent.result === authoritativeSubagentText
          ) {
            subagentUpdatedResult = event.subagent.result;
          }
        }
        assert.equal(
          subagentStopStatus,
          "interrupted",
          "orphan Stop must emit interrupted terminal for turn-1 carryover subagent",
        );
        assert.equal(
          subagentStopResult,
          authoritativeSubagentText,
          "orphan Stop must merge authoritative assistant text into the interrupted result",
        );
        assert.equal(
          subagentStopProviderThreadId,
          providerThread.id,
          "orphan Stop parent-level events must use the spawn-time parent provider thread id",
        );
        assert.equal(
          subagentUpdatedResult,
          authoritativeSubagentText,
          "orphan Stop subagent.updated must also carry the authoritative result",
        );

        yield* Queue.clear(protocolEvents);
        const secondNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        );
        const loadAfterRestart = yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" &&
              (rawProtocolMethod(event) === "session/resume" ||
                rawProtocolMethod(event) === "session/new"),
          ),
          Stream.runHead,
        );
        assert.isTrue(
          Option.isSome(loadAfterRestart),
          "orphan containment must force a runtime respawn before the next turn",
        );
        assert.equal(
          runtimeOrdinalSeen,
          2,
          "Stop after soft steer must replace the orphan ACP runtime process",
        );

        // nativeTurnId is `${sessionId}:turn:${ordinal}`. The mock always uses
        // mock-session-1; ordinal 2 yields turn:2 on the replacement process.
        // Carryover was quarantined by Stop, so turn-1's subagent must not re-attach.
        subagentPhase = "complete";
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let carriedItemStatus: string | null = null;
        let secondTerminalStatus: string | null = null;
        while (secondTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.id === subagentTurnItemId
          ) {
            carriedItemStatus = event.turnItem.status;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminalStatus = event.status;
          }
        }
        assert.isNull(
          carriedItemStatus,
          "Stop quarantine must drop turn-1 subagent carryover on the respawned runtime",
        );
        assert.equal(secondTerminalStatus, "completed");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("Direct Stop projects an interrupt-deferred terminal exactly once", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const promptSettled = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acp-test");
      const childSessionId = "mock-child-session-direct-stop-deferred-terminal";
      let subagentPhase: "spawn" | "complete" = "spawn";
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const adapter = yield* makeAcpAdapterV2({
        testHooks: {
          afterPromptSettledWithBackgroundWork: () =>
            Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
        },
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          deferFinalizeForBackgroundWork: true,
          enablePostSettleContinuation: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          extractSubagentUpdate: (toolCall) =>
            toolCall.toolCallId !== "tool-call-generic-1"
              ? undefined
              : subagentPhase === "spawn"
                ? {
                    nativeTaskId: "task-generic-1",
                    prompt: "background subagent",
                    title: "background subagent",
                    model: null,
                    status: "running",
                    childSessionId,
                    result: null,
                  }
                : {
                    nativeTaskId: "task-generic-1",
                    prompt: "",
                    title: null,
                    model: null,
                    status: "completed",
                    childSessionId,
                    result: "SUB_DONE",
                  },
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            ownDetachedProcessGroup: true,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-direct-stop-deferred-terminal");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-direct-stop-deferred-terminal",
        ),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die(
          "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
        );
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
      );
      yield* Deferred.await(promptSettled).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));

      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* runtime.interruptTurn({ providerThread, providerTurnId });
      let rootTerminal: string | null = null;
      while (rootTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
          rootTerminal = event.status;
        }
      }
      assert.equal(rootTerminal, "interrupted");
      assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

      subagentPhase = "complete";
      yield* sessionUpdateHandler!({
        sessionId: childSessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-generic-1",
          title: "background subagent",
          kind: "other",
          status: "completed",
          rawOutput: { content: "SUB_DONE" },
        },
      });
      let completedBeforeStop = 0;
      let polled = yield* Queue.poll(events);
      while (Option.isSome(polled)) {
        const event = polled.value;
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.type === "subagent" &&
          event.turnItem.status === "completed"
        ) {
          completedBeforeStop += 1;
        }
        polled = yield* Queue.poll(events);
      }
      assert.equal(completedBeforeStop, 0);
      assert.isTrue(
        yield* hasPendingBackgroundWork,
        "interrupt-deferred terminal must pin until hard-stop projection",
      );

      const stopExit = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId,
          requestRuntimeRestart: true,
        })
        .pipe(Effect.exit);
      if (Exit.isFailure(stopExit)) {
        assert.fail(`Direct Stop must contain the orphan runtime: ${Cause.pretty(stopExit.cause)}`);
      }

      const nextCompletion = Queue.take(events).pipe(
        Effect.repeat({
          until: (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed",
        }),
      );
      yield* nextCompletion.pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
      const duplicate = yield* nextCompletion.pipe(
        // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Observe briefly for a duplicate after the expected completion.
        Effect.timeoutOption("50 millis"),
      );
      assert.isTrue(Option.isNone(duplicate));
      assert.isFalse(yield* hasPendingBackgroundWork);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "settled soft interrupt skips cancel when prompt wire is settled before completion callback",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        let cancelCalled = false;
        const promptPhases: Array<string> = [];
        // Gate adapter-visible prompt return so we can open the race window after
        // the native stopReason is on the wire. Release lets Effect.tap mark
        // promptWireSettled before the completion callback requests the permit;
        // interrupt then ORs wire-done with promptSettled under the permit.
        const promptWireReturned = yield* Deferred.make<void>();
        const releasePromptCompletion = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            // Production Grok flags: without settled-soft, a steer soft-cancels.
            restartRuntimeAfterInterrupt: true,
            terminateRuntimeProcessGroupOnInterrupt: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
              protocolEvents,
              wrapCancel: (cancel) =>
                Effect.sync(() => {
                  cancelCalled = true;
                }).pipe(Effect.andThen(cancel)),
              wrapRuntime: (runtime) => ({
                ...runtime,
                prompt: (payload) =>
                  Effect.gen(function* () {
                    promptPhases.push("prompt-start");
                    const result = yield* runtime.prompt(payload);
                    promptPhases.push("wire-returned");
                    yield* Deferred.succeed(promptWireReturned, undefined);
                    yield* Deferred.await(releasePromptCompletion);
                    promptPhases.push("completion-released");
                    return result;
                  }),
              }),
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-settled-soft-admission-race");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-settled-soft-admission-race",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptWireReturned);
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "incoming" &&
              event.stage === "raw" &&
              typeof event.payload === "string" &&
              event.payload.includes('"stopReason"'),
          ),
          Stream.runHead,
        );
        assert.deepEqual(promptPhases, ["prompt-start", "wire-returned"]);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        // Fork interrupt while the adapter-side return is still gated. Release so
        // promptWireSettled completes (Effect.tap) before/while the completion
        // callback contends for runtimeCallbackPermit. Holding the gate forever
        // would also block the wire signal (same Effect resolution), so release
        // is required; the assertion is cancel skipped after that race window.
        const interruptFiber = yield* runtime
          .interruptTurn({ providerThread, providerTurnId: firstProviderTurnId })
          .pipe(Effect.forkScoped);
        yield* Deferred.succeed(releasePromptCompletion, undefined);
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (promptPhases.includes("completion-released")) break;
          yield* Effect.yieldNow;
        }
        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(interruptFiber);

        assert.includeMembers(promptPhases, [
          "prompt-start",
          "wire-returned",
          "completion-released",
        ]);
        assert.isFalse(
          cancelCalled,
          "settled soft steer must skip session/cancel once the prompt wire has settled",
        );

        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.equal(subagentPhase, "spawn");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "does not pin hasPendingBackgroundWork when a late TaskOutput re-reports an in-turn-handled task",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-monitor-1" ? "task-monitor-1" : undefined,
            extractBackgroundTaskCompletion: (toolCall) =>
              toolCall.toolCallId === "tool-call-fetch-1"
                ? [
                    {
                      taskId: "task-monitor-1",
                      status: toolCall.status === "completed" ? "completed" : "running",
                      appendOutput: toolCall.status === "completed" ? "MONITOR_LISTING_TOKEN" : "",
                    },
                  ]
                : [],
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: {
                NODEX_ACP_EMIT_IN_TURN_TASKOUTPUT_THEN_LATE_DUPLICATE: "1",
              },
              protocolEvents,
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-already-handled-wake-pin");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-already-handled-wake-pin",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });

        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");

        // Wait for the late post-finalize duplicate TaskOutput frame.
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "incoming" &&
              event.stage === "raw" &&
              typeof event.payload === "string" &&
              event.payload.includes("MONITOR_LISTING_TOKEN_LATE"),
          ),
          Stream.runHead,
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        assert.lengthOf(
          continuationRequests,
          0,
          "already-handled late TaskOutput must not open a continuation run",
        );
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "wake buffer must not stay non-empty and pin idle release after an already-handled re-report",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "keeps a dispatched continuation offer sticky until a turn starts or the worker drops it",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-sticky-continuation-dispatch");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-sticky-continuation-dispatch",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

        const lateTool = (toolCallId: string) =>
          sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              title: "Late tool result",
              kind: "other",
              status: "completed",
              rawOutput: { output: toolCallId },
            },
          });
        yield* lateTool("first-late-result");
        assert.lengthOf(continuationRequests, 1);
        const first = continuationRequests[0]!;
        assert.isDefined(first.dispatchIfCurrent);
        assert.isTrue(Option.isSome(yield* first.dispatchIfCurrent!(Effect.void)));

        yield* lateTool("second-frame-before-dispatched-turn-starts");
        assert.lengthOf(
          continuationRequests,
          1,
          "late frames must not enqueue duplicate continuations during dispatch-to-start",
        );

        assert.isDefined(first.clearIfCurrent);
        yield* first.clearIfCurrent!();
        yield* lateTool("new-result-after-worker-drop");
        assert.lengthOf(continuationRequests, 2);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("keeps a buffered continuation current when a user turn starts before dispatch", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const userPromptStarted = yield* Deferred.make<void>();
      const releaseUserPrompt = yield* Deferred.make<void>();
      const bufferedAssistantText = "BUFFERED_WAKE_QUEUED_AFTER_USER";
      let promptOrdinal = 0;
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          deferFinalizeForBackgroundWork: true,
          enablePostSettleContinuation: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: (payload) =>
                Effect.gen(function* () {
                  promptOrdinal += 1;
                  const currentPromptOrdinal = promptOrdinal;
                  const result = yield* runtime.prompt(payload);
                  if (currentPromptOrdinal === 2) {
                    yield* Deferred.succeed(userPromptStarted, undefined);
                    yield* Deferred.await(releaseUserPrompt);
                  }
                  return result;
                }),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-buffered-continuation-user-race");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-buffered-continuation-user-race",
        ),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die(
          "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
        );
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      let firstTerminalStatus: string | null = null;
      while (firstTerminalStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
          firstTerminalStatus = event.status;
        }
      }
      assert.equal(firstTerminalStatus, "completed");
      assert.isDefined(sessionUpdateHandler, "session update handler must be wired");

      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: bufferedAssistantText },
        },
      });
      assert.lengthOf(continuationRequests, 1);
      const continuationRequest = continuationRequests[0]!;
      assert.isDefined(continuationRequest.dispatchIfCurrent);

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          ordinal: 2,
          messageText: "User turn won the continuation dispatch race.",
        }),
      );
      yield* Deferred.await(userPromptStarted);
      let continuationDispatched = false;
      const dispatchOutcome = yield* continuationRequest.dispatchIfCurrent!(
        Effect.sync(() => {
          continuationDispatched = true;
        }),
      );
      assert.isTrue(
        Option.isSome(dispatchOutcome),
        "queue_after_active dispatch must remain current while the user run is active",
      );
      assert.isTrue(continuationDispatched);
      yield* Deferred.succeed(releaseUserPrompt, undefined);

      const userProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      let userTerminalStatus: string | null = null;
      while (userTerminalStatus === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === userProviderTurnId) {
          userTerminalStatus = event.status;
        }
      }
      assert.equal(userTerminalStatus, "completed");
      assert.isTrue(
        yield* hasPendingBackgroundWork,
        "the queued continuation must retain ownership of its buffered wake traffic",
      );

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          ordinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
          messageText: "Background task completed.",
        }),
      );
      yield* TestClock.adjust("3 seconds");
      const continuationProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:3"),
      });
      let continuationTerminalStatus: string | null = null;
      let bufferedTextSeen = false;
      while (continuationTerminalStatus === null) {
        const event = yield* Queue.take(events);
        if (
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.text.includes(bufferedAssistantText)
        ) {
          bufferedTextSeen = true;
        }
        if (event.type === "turn.terminal" && event.providerTurnId === continuationProviderTurnId) {
          continuationTerminalStatus = event.status;
        }
      }
      assert.equal(continuationTerminalStatus, "completed");
      assert.isTrue(bufferedTextSeen, "continuation must drain the wake buffer after the user run");
      assert.isFalse(yield* hasPendingBackgroundWork);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "holds a settled turn until the injected monitor report streams instead of finalizing into it",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const triggerDir = yield* fileSystem.makeTempDirectoryScoped();
        const triggerPath = path.join(triggerDir, "report-trigger");
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-monitor-1" ? "task-monitor-1" : undefined,
            extractBackgroundToolMutation: (text) =>
              text.includes('Monitor "task-monitor-1" ended')
                ? [{ taskId: "task-monitor-1", status: "completed", appendOutput: "" }]
                : [],
            extractBackgroundTaskCompletion: (toolCall) =>
              toolCall.toolCallId === "tool-call-fetch-1"
                ? [
                    {
                      taskId: "task-monitor-1",
                      status: toolCall.status === "completed" ? "completed" : "running",
                      appendOutput: toolCall.status === "completed" ? "MONITOR_LISTING_TOKEN" : "",
                    },
                  ]
                : [],
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: {
                NODEX_ACP_EMIT_POST_SETTLE_MONITOR_FLOW: "1",
                NODEX_ACP_INJECTED_REPORT_TRIGGER_PATH: triggerPath,
              },
              protocolEvents,
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-injected-report-hold");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-injected-report"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });

        // Wait (real time) until the post-settle end notice and TaskOutput
        // hydration are ingested: the hydrated monitor card carries the
        // fetched listing.
        let reportSeen = false;
        const trackReport = (event: ProviderAdapter.ProviderAdapterV2Event): void => {
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text.includes("MONITOR_REPORT_TOKEN")
          ) {
            reportSeen = true;
          }
        };
        let hydrated = false;
        while (!hydrated) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "completed" &&
            (event.turnItem.output ?? "").includes("MONITOR_LISTING_TOKEN")
          ) {
            hydrated = true;
          }
        }
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        // Pre-fix the 2s deferred-finalize debounce fires here and the report
        // streamed by the injected turn afterwards is dropped on the floor.
        yield* TestClock.adjust("3 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        let drained = yield* Queue.poll(events);
        while (Option.isSome(drained)) {
          trackReport(drained.value);
          assert.notEqual(
            drained.value.type,
            "turn.terminal",
            "deferred finalize must hold while the injected-turn report is owed",
          );
          drained = yield* Queue.poll(events);
        }

        // Release the report, then the normal debounce finalizes the turn.
        yield* fileSystem.writeFileString(triggerPath, "go");
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "incoming" &&
              event.stage === "raw" &&
              typeof event.payload === "string" &&
              event.payload.includes("MONITOR_REPORT_TOKEN"),
          ),
          Stream.runHead,
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("3 seconds");

        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          trackReport(event);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.isTrue(
          reportSeen,
          "the injected-turn report must project before the turn finalizes",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "settle-without-report held turn with mid-hold ext completion does not open a wake after the injected report",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const triggerDir = yield* fileSystem.makeTempDirectoryScoped();
        const triggerPath = path.join(triggerDir, "report-trigger");
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-monitor-1" ? "task-monitor-1" : undefined,
            extractBackgroundToolMutation: (text) =>
              text.includes('Monitor "task-monitor-1" ended')
                ? [{ taskId: "task-monitor-1", status: "completed", appendOutput: "" }]
                : [],
            extractBackgroundTaskCompletion: (toolCall) =>
              toolCall.toolCallId === "tool-call-fetch-1"
                ? [
                    {
                      taskId: "task-monitor-1",
                      status: toolCall.status === "completed" ? "completed" : "running",
                      appendOutput: toolCall.status === "completed" ? "MONITOR_LISTING_TOKEN" : "",
                    },
                  ]
                : [],
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: {
                NODEX_ACP_EMIT_POST_SETTLE_MONITOR_FLOW: "1",
                NODEX_ACP_INJECTED_REPORT_TRIGGER_PATH: triggerPath,
              },
              protocolEvents,
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-settle-hold-ext-complete-no-wake");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-settle-hold-ext-complete-no-wake",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });

        let reportSeen = false;
        const trackReport = (event: ProviderAdapter.ProviderAdapterV2Event): void => {
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text.includes("MONITOR_REPORT_TOKEN")
          ) {
            reportSeen = true;
          }
        };
        let hydrated = false;
        while (!hydrated) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "completed" &&
            (event.turnItem.output ?? "").includes("MONITOR_LISTING_TOKEN")
          ) {
            hydrated = true;
          }
        }
        // Settled-held window: prompt returned, deferred finalize is holding for
        // the injected report. An x.ai/task_completed ext mutation must not arm
        // midTurnUnreported and open a wake after the report streams.
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-1",
          status: "completed",
        });
        assert.lengthOf(
          continuationRequests,
          0,
          "ext completion during the settled-held window must not offer mid-hold",
        );

        yield* TestClock.adjust("3 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        let drained = yield* Queue.poll(events);
        while (Option.isSome(drained)) {
          trackReport(drained.value);
          assert.notEqual(
            drained.value.type,
            "turn.terminal",
            "deferred finalize must hold while the injected-turn report is owed",
          );
          drained = yield* Queue.poll(events);
        }

        yield* fileSystem.writeFileString(triggerPath, "go");
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "incoming" &&
              event.stage === "raw" &&
              typeof event.payload === "string" &&
              event.payload.includes("MONITOR_REPORT_TOKEN"),
          ),
          Stream.runHead,
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("3 seconds");

        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          trackReport(event);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.isTrue(
          reportSeen,
          "the injected-turn report must project before the turn finalizes",
        );
        assert.lengthOf(
          continuationRequests,
          0,
          "settle-without-report with mid-hold ext completion must not open a wake after the report streams",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "pre-settle ext completion arm is cleared when the report precedes its end notice",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-monitor-1" ? "task-monitor-1" : undefined,
            extractBackgroundToolMutation: (text) =>
              text.includes('Monitor "task-monitor-1" ended')
                ? [{ taskId: "task-monitor-1", status: "completed", appendOutput: "" }]
                : [],
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () => Deferred.await(promptGate),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-pre-settle-arm-cleared-by-report");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-pre-settle-arm-cleared-by-report",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isDefined(sessionUpdateHandler);
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }

        // Start a monitor mid-turn; leave it unhandled (no get_command).
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-monitor-1",
            title: "Monitor: pre-settle complete",
            kind: "execute",
            status: "pending",
            rawInput: {},
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-monitor-1",
            status: "in_progress",
          },
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-1",
          status: "running",
        });
        // Completion ext PRE-settle: arms midTurnUnreportedCompletedTaskIds.
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-1",
          status: "completed",
        });
        assert.lengthOf(
          continuationRequests,
          0,
          "pre-settle unhandled completion must not offer while the turn is active",
        );

        // Settle without reporting. Tool stays in_progress so deferred finalize
        // holds the turn open for the injected report.
        yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.lengthOf(
          continuationRequests,
          0,
          "settle must hold for deferred background work; midTurn alone must not offer mid-hold",
        );

        // The injected report can race ahead of the end notice. It must be
        // remembered so the later notice consumes the pre-settle arm.
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Monitor finished. MONITOR_REPORT_TOKEN" },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "user_message_chunk",
            content: {
              type: "text",
              text: 'Monitor "task-monitor-1" ended: [monitor ended: exit 0]',
            },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        let reportSeen = false;
        const trackReport = (event: ProviderAdapter.ProviderAdapterV2Event): void => {
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text.includes("MONITOR_REPORT_TOKEN")
          ) {
            reportSeen = true;
          }
          if (
            event.type === "message.updated" &&
            event.message.text.includes("MONITOR_REPORT_TOKEN")
          ) {
            reportSeen = true;
          }
        };
        let drained = yield* Queue.poll(events);
        while (Option.isSome(drained)) {
          trackReport(drained.value);
          assert.notEqual(
            drained.value.type,
            "turn.terminal",
            "turn must stay open while hydration hold / quiet window remain",
          );
          drained = yield* Queue.poll(events);
        }
        assert.isTrue(reportSeen, "injected report must project into the held turn");

        // Hydration safety (60s) force-completes the monitor tool, then the 3s
        // quiet window finalizes. No TaskOutput path: that would also clear
        // midTurn and hide the agent_message_chunk consumption site under test.
        yield* TestClock.adjust("60 seconds");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("3 seconds");

        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          trackReport(event);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.lengthOf(
          continuationRequests,
          0,
          "pre-settle arm must be cleared when the injected report streams; no duplicate wake",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "staggered pre-settle completion keeps midTurn marks until last background task ends post-finalize",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) => {
              if (toolCall.toolCallId === "tool-call-monitor-a") return "task-monitor-a";
              if (toolCall.toolCallId === "tool-call-monitor-b") return "task-monitor-b";
              return undefined;
            },
            extractBackgroundToolMutation: (text) => {
              if (text.includes('Monitor "task-monitor-a" ended')) {
                return [{ taskId: "task-monitor-a", status: "completed", appendOutput: "" }];
              }
              if (text.includes('Monitor "task-monitor-b" ended')) {
                return [{ taskId: "task-monitor-b", status: "completed", appendOutput: "" }];
              }
              return [];
            },
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () => Deferred.await(promptGate),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-staggered-midturn-keep-until-last");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-staggered-midturn-keep-until-last",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isDefined(sessionUpdateHandler);
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }

        // Register monitors A and B in-turn; leave both unhandled.
        for (const [toolCallId, title] of [
          ["tool-call-monitor-a", "Monitor: staggered A"],
          ["tool-call-monitor-b", "Monitor: staggered B"],
        ] as const) {
          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId,
              title,
              kind: "execute",
              status: "pending",
              rawInput: {},
            },
          });
          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "in_progress",
            },
          });
        }
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-a",
          status: "running",
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-b",
          status: "running",
        });
        // A completes pre-settle while unhandled: arms midTurnUnreportedCompletedTaskIds.
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-a",
          status: "completed",
        });
        assert.lengthOf(
          continuationRequests,
          0,
          "pre-settle unhandled completion must not offer while the turn is active",
        );

        // Turn settles and finalizes with B still running: no offer at finalize
        // (running set non-empty), but marks must be kept for the later end.
        yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.lengthOf(
          continuationRequests,
          0,
          "finalize must not offer while B is still running",
        );

        // B ends post-finalize via mutation-only end-notice (fails
        // acpPostSettleWakeEvidence: extractBackgroundToolMutation matches).
        // Without kept midTurn marks this path would neither buffer nor offer.
        const bEndNotice = {
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "user_message_chunk" as const,
            content: {
              type: "text" as const,
              text: 'Monitor "task-monitor-b" ended: [monitor ended: exit 0]',
            },
          },
        };
        assert.isFalse(
          acpPostSettleWakeEvidence(bEndNotice, {
            extractBackgroundToolMutation: (text) =>
              text.includes('Monitor "task-monitor-b" ended')
                ? [{ taskId: "task-monitor-b", status: "completed", appendOutput: "" }]
                : [],
          }),
          "mutation-only end-notice must not count as post-settle wake evidence",
        );
        yield* sessionUpdateHandler!(bEndNotice);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.lengthOf(
          continuationRequests,
          1,
          "exactly one continuation when the last running task ends post-finalize with kept midTurn marks",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "staggered pre-settle completion does not keep midTurn marks when the turn is interrupted",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            // Hold finalize after prompt settle while monitor tools stay open so
            // interrupt lands on the settled-soft path (cancel need not race the
            // hang prompt).
            deferFinalizeForBackgroundWork: true,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) => {
              if (toolCall.toolCallId === "tool-call-monitor-a") return "task-monitor-a";
              if (toolCall.toolCallId === "tool-call-monitor-b") return "task-monitor-b";
              return undefined;
            },
            extractBackgroundToolMutation: (text) => {
              if (text.includes('Monitor "task-monitor-a" ended')) {
                return [{ taskId: "task-monitor-a", status: "completed", appendOutput: "" }];
              }
              if (text.includes('Monitor "task-monitor-b" ended')) {
                return [{ taskId: "task-monitor-b", status: "completed", appendOutput: "" }];
              }
              return [];
            },
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () => Deferred.await(promptGate),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-staggered-midturn-clear-on-interrupt");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-staggered-midturn-clear-on-interrupt",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isDefined(sessionUpdateHandler);
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }

        for (const [toolCallId, title] of [
          ["tool-call-monitor-a", "Monitor: staggered interrupt A"],
          ["tool-call-monitor-b", "Monitor: staggered interrupt B"],
        ] as const) {
          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId,
              title,
              kind: "execute",
              status: "pending",
              rawInput: {},
            },
          });
          yield* sessionUpdateHandler!({
            sessionId: "mock-session-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "in_progress",
            },
          });
        }
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-a",
          status: "running",
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-b",
          status: "running",
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-a",
          status: "completed",
        });
        assert.lengthOf(continuationRequests, 0);

        // Settle while B's tool row still open: deferred finalize holds the
        // turn. Interrupt then takes the settled-soft path.
        yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.lengthOf(
          continuationRequests,
          0,
          "settle must hold for deferred background tools; no mid-hold offer",
        );

        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({ providerThread, providerTurnId });

        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "interrupted");
        assert.lengthOf(
          continuationRequests,
          0,
          "interrupted finalize must not offer a continuation",
        );

        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "user_message_chunk",
            content: {
              type: "text",
              text: 'Monitor "task-monitor-b" ended: [monitor ended: exit 0]',
            },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.lengthOf(
          continuationRequests,
          0,
          "interrupted turns must clear midTurn marks; B ending post-finalize must not offer",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "two-turn in-turn monitors never open a wake run or retain turn-1 injected-turn ack chatter",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptGates: Array<Deferred.Deferred<EffectAcpSchema.PromptResponse>> = [];
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) => {
              if (toolCall.toolCallId === "tool-call-monitor-1") return "task-monitor-1";
              if (toolCall.toolCallId === "tool-call-monitor-2") return "task-monitor-2";
              return undefined;
            },
            extractBackgroundToolMutation: (text) => {
              if (text.includes('Monitor "task-monitor-1" ended')) {
                return [{ taskId: "task-monitor-1", status: "completed", appendOutput: "" }];
              }
              if (text.includes('Monitor "task-monitor-2" ended')) {
                return [{ taskId: "task-monitor-2", status: "completed", appendOutput: "" }];
              }
              return [];
            },
            extractBackgroundTaskCompletion: (toolCall) => {
              if (toolCall.toolCallId === "tool-call-fetch-1") {
                return [
                  {
                    taskId: "task-monitor-1",
                    status: toolCall.status === "completed" ? "completed" : "running",
                    appendOutput: toolCall.status === "completed" ? "MONITOR_LISTING_TOKEN" : "",
                  },
                ];
              }
              if (toolCall.toolCallId === "tool-call-fetch-2") {
                return [
                  {
                    taskId: "task-monitor-2",
                    status: toolCall.status === "completed" ? "completed" : "running",
                    appendOutput: toolCall.status === "completed" ? "MONITOR_LISTING_TOKEN_2" : "",
                  },
                ];
              }
              return [];
            },
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () =>
                  Effect.gen(function* () {
                    const gate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
                    promptGates.push(gate);
                    return yield* Deferred.await(gate);
                  }),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-multiturn-in-turn-monitor-no-wake");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-multiturn-in-turn-monitor-no-wake",
          ),
          modelSelection,
          runtimePolicy,
        });
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die(
            "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
          )
          .pipe(Effect.forkScoped);
        while (promptGates.length < 1) {
          yield* Effect.yieldNow;
        }
        assert.isDefined(sessionUpdateHandler, "session update handler must be wired");
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }

        // Turn 1: in-turn monitor + get_command hydrate + report.
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-monitor-1",
            title: "Monitor: first turn",
            kind: "execute",
            status: "pending",
            rawInput: {},
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-monitor-1",
            status: "in_progress",
          },
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-1",
          status: "running",
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-fetch-1",
            title: "get_command_or_subagent_output",
            kind: "other",
            status: "pending",
            rawInput: { task_id: "task-monitor-1" },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-fetch-1",
            status: "completed",
            rawOutput: { output: "MONITOR_LISTING_TOKEN" },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Monitor listing ready in-turn." },
          },
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-1",
          status: "completed",
        });
        assert.lengthOf(continuationRequests, 0);

        yield* Deferred.succeed(promptGates[0]!, { stopReason: "end_turn" });
        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        let firstTerminal: string | null = null;
        while (firstTerminal === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminal = event.status;
          }
        }
        assert.equal(firstTerminal, "completed");

        // Post-finalize injected monitor-event + ack chatter (live Grok CLI path).
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "user_message_chunk",
            content: {
              type: "text",
              text: '<monitor-event taskId="task-monitor-1">Monitor "task-monitor-1" ended</monitor-event>',
            },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: {
              type: "text",
              text: "That monitor event is the same run I already summarized.",
            },
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "That monitor event is the same run I already summarized above.",
            },
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.lengthOf(
          continuationRequests,
          0,
          "turn-1 injected-turn acks must not open a continuation",
        );
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "turn-1 injected-turn ack chatter must not remain as wake buffer evidence",
        );

        // Turn 2: second in-turn monitor; mid-turn lifecycle must not wake.
        yield* runtime
          .startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now: yield* DateTime.now,
              ordinal: 2,
            }),
          )
          .pipe(Effect.forkScoped);
        while (promptGates.length < 2) {
          yield* Effect.yieldNow;
        }
        if (sessionUpdateHandler === undefined || capturedMutation.current === null) {
          return yield* Effect.die("extensions and session handler must be wired for turn 2");
        }

        yield* sessionUpdateHandler({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-monitor-2",
            title: "Monitor: second turn",
            kind: "execute",
            status: "pending",
            rawInput: {},
          },
        });
        yield* sessionUpdateHandler({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-monitor-2",
            status: "in_progress",
          },
        });
        yield* capturedMutation.current({
          sessionId: "mock-session-1",
          taskId: "task-monitor-2",
          status: "running",
        });
        yield* sessionUpdateHandler({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-fetch-2",
            title: "get_command_or_subagent_output",
            kind: "other",
            status: "pending",
            rawInput: { task_id: "task-monitor-2" },
          },
        });
        yield* sessionUpdateHandler({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-fetch-2",
            status: "completed",
            rawOutput: { output: "MONITOR_LISTING_TOKEN_2" },
          },
        });
        yield* sessionUpdateHandler({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Second monitor listing ready in-turn." },
          },
        });
        yield* capturedMutation.current({
          sessionId: "mock-session-1",
          taskId: "task-monitor-2",
          status: "completed",
        });
        assert.lengthOf(
          continuationRequests,
          0,
          "mid-turn task_completed for an in-turn-handled monitor must not open a wake run",
        );

        yield* Deferred.succeed(promptGates[1]!, { stopReason: "end_turn" });
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let secondTerminal: string | null = null;
        while (secondTerminal === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminal = event.status;
          }
        }
        assert.equal(secondTerminal, "completed");
        assert.lengthOf(
          continuationRequests,
          0,
          "no continuation must be offered across the multiturn in-turn monitor sequence",
        );
        assert.isFalse(
          yield* hasPendingBackgroundWork,
          "wake buffer must not retain turn-1 or turn-2 in-turn-handled ack residue",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("a wake names work that ended while the previous wake was queued", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      let applyMutation: AcpAdapterV2ExtensionContext["applyBackgroundTaskMutation"] | undefined;
      const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          deferFinalizeForBackgroundWork: true,
          registerExtensions: (context) =>
            Effect.sync(() => {
              applyMutation = context.applyBackgroundTaskMutation;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: () => Deferred.await(promptGate),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-wake-report-while-queued");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-wake-report-while-queued"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const awaitTerminal = (ordinal: number) =>
        Effect.gen(function* () {
          const providerTurnId = idAllocator.derive.providerTurn({
            driver: ACP_TEST_DRIVER,
            nativeTurnId: acpScopedNativeId(instanceId, `mock-session-1:turn:${ordinal}`),
          });
          while (true) {
            const event = yield* Queue.take(events);
            if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
              return event.status;
            }
          }
        });
      yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
      assert.equal(yield* awaitTerminal(1), "completed");
      if (applyMutation === undefined || sessionUpdateHandler === undefined) {
        return yield* Effect.die("extensions and session handler must be wired");
      }
      const endCommand = (taskId: string, label: string) =>
        applyMutation!({
          sessionId: "mock-session-1",
          taskId,
          status: "completed",
          report: { kind: "command", label },
        });
      const agentText = (text: string) =>
        sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        });

      yield* endCommand("task-a", "sleep a");
      yield* agentText("A_DONE");
      assert.lengthOf(continuationRequests, 1);
      assert.equal(continuationRequests[0]?.notification?.summary, 'Command "sleep a" finished');
      // B ends while A's wake waits for its turn; that wake is already named.
      yield* endCommand("task-b", "sleep b");
      assert.lengthOf(continuationRequests, 1);

      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          ordinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
          messageText: "Background task completed.",
        }),
      );
      yield* TestClock.adjust("3 seconds");
      assert.equal(yield* awaitTerminal(2), "completed");

      // B's own wake names it.
      yield* agentText("B_DONE");
      assert.lengthOf(continuationRequests, 2);
      assert.deepEqual(continuationRequests[1]?.notification, {
        source: { kind: "command" },
        outcome: "completed",
        summary: 'Command "sleep b" finished',
      });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("mid-turn completed mutation defers offer until finalize only when unhandled", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const promptGates: Array<Deferred.Deferred<EffectAcpSchema.PromptResponse>> = [];
      const capturedMutation: {
        current:
          | ((mutation: {
              readonly sessionId: string;
              readonly taskId: string;
              readonly status: "running" | "completed" | "failed";
            }) => Effect.Effect<void>)
          | null;
      } = { current: null };
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          extractBackgroundTaskId: (toolCall) =>
            toolCall.toolCallId === "tool-call-monitor-unhandled"
              ? "task-monitor-unhandled"
              : toolCall.toolCallId === "tool-call-monitor-handled"
                ? "task-monitor-handled"
                : undefined,
          extractBackgroundTaskCompletion: (toolCall) =>
            toolCall.toolCallId === "tool-call-fetch-handled"
              ? [
                  {
                    taskId: "task-monitor-handled",
                    status: toolCall.status === "completed" ? "completed" : "running",
                    appendOutput: toolCall.status === "completed" ? "HANDLED_LISTING" : "",
                  },
                ]
              : [],
          registerExtensions: (context) =>
            Effect.sync(() => {
              capturedMutation.current = context.applyBackgroundTaskMutation;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: () =>
                Effect.gen(function* () {
                  const gate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
                  promptGates.push(gate);
                  return yield* Deferred.await(gate);
                }),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-mid-turn-dirty-wake-buffer");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-mid-turn-dirty-wake-buffer",
        ),
        modelSelection,
        runtimePolicy,
      });
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die(
          "ACP runtime must expose hasPendingBackgroundWork when post-settle continuation is enabled.",
        );
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      // Seed turn: complete promptly, then dirty the wake buffer with a
      // thought-only frame (buffers, no offer).
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      while (promptGates.length < 1) {
        yield* Effect.yieldNow;
      }
      yield* Deferred.succeed(promptGates[0]!, { stopReason: "end_turn" });
      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      let firstTerminal: string | null = null;
      while (firstTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
          firstTerminal = event.status;
        }
      }
      assert.equal(firstTerminal, "completed");
      assert.isDefined(sessionUpdateHandler);
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "stale wake residue from prior turn" },
        },
      });
      assert.isTrue(yield* hasPendingBackgroundWork, "thought residue must dirty the wake buffer");
      assert.lengthOf(continuationRequests, 0);

      // Active un-finalized turn 2: user-turn start clears prior residue.
      yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            ordinal: 2,
          }),
        )
        .pipe(Effect.forkScoped);
      while (promptGates.length < 2) {
        yield* Effect.yieldNow;
      }
      assert.isFalse(
        yield* hasPendingBackgroundWork,
        "user-turn start must drop prior-turn wake residue",
      );
      const applyMutation = capturedMutation.current;
      if (applyMutation === null || sessionUpdateHandler === undefined) {
        return yield* Effect.die("extensions and session handler must be wired for turn 2");
      }

      // Unhandled monitor: mid-turn complete must not offer while active.
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-call-monitor-unhandled",
          title: "Monitor: unhandled",
          kind: "execute",
          status: "pending",
          rawInput: {},
        },
      });
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-monitor-unhandled",
          status: "in_progress",
        },
      });
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-unhandled",
        status: "running",
      });
      // Re-seed dirty wakeBuffer while the turn is still active by routing a
      // post-settle-style frame is impossible (active context). Defect B is
      // covered by the mid-turn unreported set: completion lands mid-turn
      // with empty buffer and must still not offer until finalize.
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-unhandled",
        status: "completed",
      });
      assert.lengthOf(
        continuationRequests,
        0,
        "mid-turn completed mutation must not offer while the root turn is active",
      );

      yield* Deferred.succeed(promptGates[1]!, { stopReason: "end_turn" });
      const secondProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      let secondTerminal: string | null = null;
      while (secondTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
          secondTerminal = event.status;
        }
      }
      assert.equal(secondTerminal, "completed");
      assert.lengthOf(
        continuationRequests,
        1,
        "post-finalize must offer when mid-turn completion was never handled in-turn",
      );

      // Third turn: hydrate in-turn before lifecycle complete; no offer.
      const firstOffer = continuationRequests[0]!;
      if (firstOffer.clearIfCurrent !== undefined) {
        yield* firstOffer.clearIfCurrent();
      }
      continuationRequests.length = 0;
      yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            ordinal: 3,
          }),
        )
        .pipe(Effect.forkScoped);
      while (promptGates.length < 3) {
        yield* Effect.yieldNow;
      }
      if (sessionUpdateHandler === undefined || capturedMutation.current === null) {
        return yield* Effect.die("handler must remain wired for turn 3");
      }
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-call-monitor-handled",
          title: "Monitor: handled",
          kind: "execute",
          status: "pending",
          rawInput: {},
        },
      });
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-monitor-handled",
          status: "in_progress",
        },
      });
      yield* capturedMutation.current({
        sessionId: "mock-session-1",
        taskId: "task-monitor-handled",
        status: "running",
      });
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-call-fetch-handled",
          title: "get_command_or_subagent_output",
          kind: "other",
          status: "pending",
          rawInput: {},
        },
      });
      yield* sessionUpdateHandler({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-fetch-handled",
          status: "completed",
          rawOutput: { output: "HANDLED_LISTING" },
        },
      });
      yield* capturedMutation.current({
        sessionId: "mock-session-1",
        taskId: "task-monitor-handled",
        status: "completed",
      });
      assert.lengthOf(continuationRequests, 0, "handled mid-turn completion must not offer");
      yield* Deferred.succeed(promptGates[2]!, { stopReason: "end_turn" });
      const thirdProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:3"),
      });
      let thirdTerminal: string | null = null;
      while (thirdTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === thirdProviderTurnId) {
          thirdTerminal = event.status;
        }
      }
      assert.equal(thirdTerminal, "completed");
      assert.lengthOf(
        continuationRequests,
        0,
        "post-finalize must not offer when the mid-turn completion was handled in-turn",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "mid-turn unhandled background completion still offers exactly one continuation after finalize",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const capturedMutation: {
          current:
            | ((mutation: {
                readonly sessionId: string;
                readonly taskId: string;
                readonly status: "running" | "completed" | "failed";
              }) => Effect.Effect<void>)
            | null;
        } = { current: null };
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            extractBackgroundTaskId: (toolCall) =>
              toolCall.toolCallId === "tool-call-monitor-late" ? "task-monitor-late" : undefined,
            registerExtensions: (context) =>
              Effect.sync(() => {
                capturedMutation.current = context.applyBackgroundTaskMutation;
              }),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
              protocolEvents,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () => Deferred.await(promptGate),
              }),
            }),
          },
          selfInvocation,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
        });
        const threadId = ThreadId.make("thread-acp-mid-turn-unhandled-offers-after-finalize");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-mid-turn-unhandled-offers-after-finalize",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
          )
          .pipe(Effect.forkScoped);
        // Wait until the wrapped prompt is awaiting the gate.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isDefined(sessionUpdateHandler);
        const applyMutation = capturedMutation.current;
        if (applyMutation === null) {
          return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
        }

        // Start a monitor mid-turn; do not hydrate via get_command (unhandled).
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tool-call-monitor-late",
            title: "Monitor: late complete",
            kind: "execute",
            status: "pending",
            rawInput: {},
          },
        });
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-call-monitor-late",
            status: "in_progress",
          },
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-late",
          status: "running",
        });
        yield* applyMutation({
          sessionId: "mock-session-1",
          taskId: "task-monitor-late",
          status: "completed",
        });
        assert.lengthOf(
          continuationRequests,
          0,
          "mid-turn unhandled completion must not offer while the turn is active",
        );

        yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        let terminalStatus: string | null = null;
        while (terminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn.terminal" && event.providerTurnId === providerTurnId) {
            terminalStatus = event.status;
          }
        }
        assert.equal(terminalStatus, "completed");
        assert.lengthOf(
          continuationRequests,
          1,
          "exactly one continuation must be offered after finalize for mid-turn unhandled completion",
        );
        const beforeWhitespace = yield* runtime.readThreadSnapshot({ providerThread });
        yield* Queue.clear(events);
        yield* sessionUpdateHandler!({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: " \n\t " },
          },
        });
        const lateEvents: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        let lateEvent = yield* Queue.poll(events);
        while (Option.isSome(lateEvent)) {
          lateEvents.push(lateEvent.value);
          lateEvent = yield* Queue.poll(events);
        }
        assert.isFalse(
          lateEvents.some((event) => event.type === "message.updated"),
          "whitespace-only late chunks must not append assistant history",
        );
        const afterWhitespace = yield* runtime.readThreadSnapshot({ providerThread });
        assert.deepEqual(
          afterWhitespace.messages,
          beforeWhitespace.messages,
          "whitespace-only late chunks must not mutate the loaded history snapshot",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("prompts the agent to continue when a woken reply recovers", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-acp-wake-recovery");
      const instanceId = ProviderInstanceId.make("acp-test");
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
            mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
              new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
            ),
            protocolEvents,
          }),
        },
        selfInvocation: yield* resolveSelfInvocation(),
        continuationRequests: { offer: () => Effect.void },
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" };
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("session-acp-wake-recovery"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn({
        ...makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
          messageText: "Continue where you left off.",
        }),
        continuation: "prompt",
      });
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
      );
      const terminal = events.at(-1);
      assert.equal(terminal?.type === "turn.terminal" ? terminal.status : undefined, "completed");
      assert.include(yield* pollProtocolMethods(protocolEvents), "session/prompt");
    }).pipe(Effect.timeout(STANDARD_TEST_TIMEOUT_MS), Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("empty-drain continuation turn waits the quiet window so late frames can attach", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
      const capturedMutation: {
        current:
          | ((mutation: {
              readonly sessionId: string;
              readonly taskId: string;
              readonly status: "running" | "completed" | "failed";
            }) => Effect.Effect<void>)
          | null;
      } = { current: null };
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          // Quiet window on empty-drain continuation; persistent so the root
          // monitor does not pin deferred finalize after mid-turn complete.
          deferFinalizeForBackgroundWork: true,
          enablePostSettleContinuation: true,
          extractBackgroundTaskId: (toolCall) =>
            toolCall.toolCallId === "tool-call-monitor-late" ? "task-monitor-late" : undefined,
          isPersistentBackgroundTool: () => true,
          registerExtensions: (context) =>
            Effect.sync(() => {
              capturedMutation.current = context.applyBackgroundTaskMutation;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: () => Deferred.await(promptGate),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-empty-drain-continuation-quiet");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-empty-drain-continuation-quiet",
        ),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isDefined(sessionUpdateHandler);
      const applyMutation = capturedMutation.current;
      if (applyMutation === null) {
        return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
      }

      // Mid-turn unhandled completion arms midTurn and offers after finalize
      // with an empty wakeBuffer (midTurn-only offer).
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-call-monitor-late",
          title: "Monitor: late complete",
          kind: "execute",
          status: "pending",
          rawInput: {},
        },
      });
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-monitor-late",
          status: "in_progress",
        },
      });
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-late",
        status: "running",
      });
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-late",
        status: "completed",
      });
      yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
      const rootProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      let rootTerminal: string | null = null;
      while (rootTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === rootProviderTurnId) {
          rootTerminal = event.status;
        }
      }
      assert.equal(rootTerminal, "completed");
      assert.lengthOf(continuationRequests, 1, "midTurn-only evidence must offer one continuation");

      // Continuation attach with empty wakeBuffer: must schedule the quiet
      // window rather than finalizing immediately blank.
      const rootInput = makeTurnInput({
        threadId,
        providerThread,
        instanceId,
        runtimePolicy,
        now: yield* DateTime.now,
        ordinal: 2,
      });
      yield* runtime
        .startTurn({
          ...rootInput,
          message: {
            ...rootInput.message,
            createdBy: "agent",
            creationSource: "provider",
            text: "Background task completed.",
          },
        })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const continuationProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      // Still open: no terminal yet (quiet window).
      let polled = yield* Queue.poll(events);
      while (Option.isSome(polled)) {
        assert.notEqual(
          polled.value.type === "turn.terminal" &&
            polled.value.providerTurnId === continuationProviderTurnId
            ? "turn.terminal"
            : "",
          "turn.terminal",
          "empty-drain continuation must not finalize immediately",
        );
        polled = yield* Queue.poll(events);
      }

      // Late wake frame during the quiet window attaches to this run.
      assert.isDefined(sessionUpdateHandler);
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "LATE_WAKE_FRAME_TOKEN" },
        },
      });
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      // Partial advance keeps the window open; full 3s after rearm finalizes.
      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      polled = yield* Queue.poll(events);
      let lateFrameSeen = false;
      while (Option.isSome(polled)) {
        if (
          polled.value.type === "turn_item.updated" &&
          polled.value.turnItem.type === "assistant_message" &&
          polled.value.turnItem.text.includes("LATE_WAKE_FRAME_TOKEN")
        ) {
          lateFrameSeen = true;
        }
        if (
          polled.value.type === "turn.terminal" &&
          polled.value.providerTurnId === continuationProviderTurnId
        ) {
          assert.fail("continuation must not finalize before the quiet window elapses");
        }
        polled = yield* Queue.poll(events);
      }
      assert.isTrue(lateFrameSeen, "late wake frame must attach to the continuation run");

      yield* TestClock.adjust("3 seconds");
      let continuationTerminal: string | null = null;
      while (continuationTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === continuationProviderTurnId) {
          continuationTerminal = event.status;
        }
      }
      assert.equal(continuationTerminal, "completed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("empty-drain continuation turn finalizes after the quiet window with no frames", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
      const capturedMutation: {
        current:
          | ((mutation: {
              readonly sessionId: string;
              readonly taskId: string;
              readonly status: "running" | "completed" | "failed";
            }) => Effect.Effect<void>)
          | null;
      } = { current: null };
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          deferFinalizeForBackgroundWork: true,
          enablePostSettleContinuation: true,
          extractBackgroundTaskId: (toolCall) =>
            toolCall.toolCallId === "tool-call-monitor-late" ? "task-monitor-late" : undefined,
          isPersistentBackgroundTool: () => true,
          registerExtensions: (context) =>
            Effect.sync(() => {
              capturedMutation.current = context.applyBackgroundTaskMutation;
            }),
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
            wrapRuntime: (runtime) => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdateHandler = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              prompt: () => Deferred.await(promptGate),
            }),
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-empty-drain-continuation-no-wedge");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-empty-drain-continuation-no-wedge",
        ),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isDefined(sessionUpdateHandler);
      const applyMutation = capturedMutation.current;
      if (applyMutation === null) {
        return yield* Effect.die("registerExtensions must capture applyBackgroundTaskMutation");
      }

      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-call-monitor-late",
          title: "Monitor: late complete",
          kind: "execute",
          status: "pending",
          rawInput: {},
        },
      });
      yield* sessionUpdateHandler!({
        sessionId: "mock-session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-call-monitor-late",
          status: "in_progress",
        },
      });
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-late",
        status: "running",
      });
      yield* applyMutation({
        sessionId: "mock-session-1",
        taskId: "task-monitor-late",
        status: "completed",
      });
      yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
      const rootProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      let rootTerminal: string | null = null;
      while (rootTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === rootProviderTurnId) {
          rootTerminal = event.status;
        }
      }
      assert.equal(rootTerminal, "completed");
      assert.lengthOf(continuationRequests, 1);

      const rootInput = makeTurnInput({
        threadId,
        providerThread,
        instanceId,
        runtimePolicy,
        now: yield* DateTime.now,
        ordinal: 2,
      });
      yield* runtime
        .startTurn({
          ...rootInput,
          message: {
            ...rootInput.message,
            createdBy: "agent",
            creationSource: "provider",
            text: "Background task completed.",
          },
        })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const continuationProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      // No frames: quiet window must still finalize (no wedge).
      yield* TestClock.adjust("3 seconds");
      let continuationTerminal: string | null = null;
      while (continuationTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === continuationProviderTurnId) {
          continuationTerminal = event.status;
        }
      }
      assert.equal(continuationTerminal, "completed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("restarts the ACP child process before the next prompt after interrupt", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-restart-after-interrupt");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-restart-after-interrupt"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
      );
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(
          instanceId,
          `${providerThread.nativeThreadRef?.nativeId}:turn:1`,
        ),
      });
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId,
        requestRuntimeRestart: true,
      });
      assert.isTrue(yield* runtime.nativeSessionRetired!);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/cancel",
        ),
        Stream.runHead,
      );

      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
      );
      const loadAfterRestart = yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/resume",
        ),
        Stream.runHead,
      );
      assert.isTrue(
        Option.isSome(loadAfterRestart),
        "post-interrupt startTurn should respawn the runtime and replay session/resume",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("Windows teardown is one-shot explicitly with independent finalizer cleanup", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const runtimeScope = yield* Scope.make();
      const taskkillCommands: Array<{
        readonly command: string;
        readonly args: ReadonlyArray<string>;
      }> = [];
      const taskkillSpawner = makeTaskkillSpawner({ exitCode: 0, commands: taskkillCommands });
      const spawner = ChildProcessSpawner.make((command) => {
        const value = command as unknown as { readonly command: string };
        return value.command === "taskkill"
          ? taskkillSpawner.spawn(command)
          : childProcessSpawner.spawn(command);
      });
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          spawn: {
            command: process.execPath,
            args: [mockAgentPath],
            cwd: process.cwd(),
            env: { NODEX_ACP_SESSION_LIFECYCLE: "1" },
          },
          cwd: process.cwd(),
          clientInfo: { name: "nodex-acp-test", version: "0.0.0" },
          ownDetachedProcessGroup: true,
          processGroupPlatform: "win32",
        }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner))),
      ).pipe(Effect.provideService(Scope.Scope, runtimeScope));
      const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
      assert.isDefined(runtime.terminateProcessGroup);
      yield* Effect.all([runtime.terminateProcessGroup!, runtime.terminateProcessGroup!], {
        concurrency: "unbounded",
      });
      assert.equal(taskkillCommands.length, 1);
      yield* Scope.close(runtimeScope, Exit.void);
      // The scope finalizer picks its kill path from the host, not processGroupPlatform,
      // so only a Windows host sends it through taskkill a second time.
      const finalizerTaskkills = (yield* HostProcess.Platform) === "win32" ? 1 : 0;
      assert.equal(taskkillCommands.length, 1 + finalizerTaskkills);
      assert.deepEqual(taskkillCommands.at(-1), taskkillCommands[0]);
    }).pipe(Effect.provide(layerTest)),
  );

  it("accepts only taskkill exit code zero as successful tree termination", () => {
    assert.isTrue(AcpSessionRuntime.windowsTaskkillResultIsSuccess(0, ""));
    assert.isFalse(
      AcpSessionRuntime.windowsTaskkillResultIsSuccess(
        128,
        "FEHLER: Der Prozess wurde nicht gefunden.",
      ),
    );
    assert.isFalse(AcpSessionRuntime.windowsTaskkillResultIsSuccess(128, ""));
    assert.isFalse(AcpSessionRuntime.windowsTaskkillResultIsSuccess(1, "localized failure"));
    assert.isFalse(AcpSessionRuntime.windowsTaskkillResultIsSuccess(255, ""));
  });

  it.effect("runs the default taskkill path and preserves every failure mode", () =>
    Effect.gen(function* () {
      const commands: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> =
        [];
      yield* AcpSessionRuntime.terminateWindowsProcessTreeWithTaskkill(4321).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          makeTaskkillSpawner({ exitCode: 0, commands }),
        ),
      );
      assert.deepEqual(commands, [{ command: "taskkill", args: ["/PID", "4321", "/T", "/F"] }]);

      for (const fixture of [
        { exitCode: 128, output: 'ERROR: The process "4321" not found.' },
        { exitCode: 128, output: "FEHLER: Prozess nicht gefunden." },
        { exitCode: 128, output: "" },
        { exitCode: 128, output: "ERROR: Access is denied." },
        { exitCode: 1, output: "generic failure" },
      ]) {
        const failed = yield* AcpSessionRuntime.terminateWindowsProcessTreeWithTaskkill(4321).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            makeTaskkillSpawner(fixture),
          ),
          Effect.exit,
        );
        if (Exit.isSuccess(failed)) assert.fail(`taskkill ${fixture.exitCode} must fail`);
        const error = Cause.squash(failed.cause);
        assert.instanceOf(error, AcpSessionRuntime.AcpProcessGroupTerminationError);
        const termination = error as AcpSessionRuntime.AcpProcessGroupTerminationError;
        assert.equal(
          termination.detail,
          `taskkill exited ${fixture.exitCode} for ACP process tree 4321`,
        );
        assert.equal(termination.pid, 4321);
        assert.equal(termination.exitCode, fixture.exitCode);
        if (fixture.output.length > 0) {
          assert.equal(termination.cause, fixture.output);
        }
      }

      for (const fixture of [
        { spawnFailure: true },
        { outputFailure: true },
        { exitFailure: true },
      ]) {
        const failed = yield* AcpSessionRuntime.terminateWindowsProcessTreeWithTaskkill(4321).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            makeTaskkillSpawner(fixture),
          ),
          Effect.exit,
        );
        if (Exit.isSuccess(failed)) assert.fail("taskkill infrastructure failure must fail");
        const error = Cause.squash(failed.cause);
        assert.instanceOf(error, AcpSessionRuntime.AcpProcessGroupTerminationError);
        assert.equal(
          (error as AcpSessionRuntime.AcpProcessGroupTerminationError).detail,
          "Failed to run taskkill for ACP process tree 4321",
        );
      }
    }),
  );

  it.effect("Windows process-tree teardown surfaces taskkill failure", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          spawn: { command: process.execPath, args: [mockAgentPath], cwd: process.cwd() },
          cwd: process.cwd(),
          clientInfo: { name: "nodex-acp-test", version: "0.0.0" },
          ownDetachedProcessGroup: true,
          processGroupPlatform: "win32",
          windowsProcessTreeTerminator: () =>
            Effect.fail(
              new AcpSessionRuntime.AcpProcessGroupTerminationError({
                detail: "mock taskkill failure",
              }),
            ),
        }).pipe(
          Layer.provide(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
          ),
        ),
      );
      const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
      const error = yield* Effect.flip(runtime.terminateProcessGroup!);
      assert.equal(error.detail, "mock taskkill failure");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("poisons the session when hard teardown defects and blocks replacement work", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const commandPidPath = yield* fileSystem.makeTempFileScoped({
        prefix: "nodex-acp-failed-teardown-command-",
      });
      const residualCallbackDir = yield* fileSystem.makeTempDirectoryScoped();
      const residualCallbackResponseLogPath = path.join(residualCallbackDir, "responses.log");
      const residualCallbackTriggerPath = path.join(residualCallbackDir, "trigger");
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const teardownStarted = yield* Deferred.make<void>();
      const releaseTeardown = yield* Deferred.make<void>();
      let terminatorCallCount = 0;
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: () =>
              Effect.gen(function* () {
                terminatorCallCount += 1;
                yield* Deferred.succeed(teardownStarted, undefined);
                yield* Deferred.await(releaseTeardown);
                return yield* Effect.die("mock taskkill defect");
              }),
            environment: {
              NODEX_ACP_EMIT_RUNNING_COMMAND_THEN_HANG: "1",
              NODEX_ACP_RESIDUAL_CALLBACK_RESPONSE_LOG_PATH: residualCallbackResponseLogPath,
              NODEX_ACP_RESIDUAL_CALLBACK_TRIGGER_PATH: residualCallbackTriggerPath,
              NODEX_ACP_RUNNING_COMMAND_PID_PATH: commandPidPath,
            },
            protocolEvents,
          }),
        },
        selfInvocation,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }),
        },
      });
      const threadId = ThreadId.make("thread-acp-failed-hard-teardown");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const sessionScope = yield* Scope.make();
      const runtime = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-failed-hard-teardown"),
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.provideService(Scope.Scope, sessionScope));
      const adapterEvents = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(adapterEvents, event)),
        Effect.forkIn(sessionScope),
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      while ((yield* fileSystem.readFileString(commandPidPath)).trim().length === 0) {
        yield* Effect.yieldNow;
      }
      const [commandRootPid, commandSleepPid] = (yield* fileSystem.readFileString(commandPidPath))
        .trim()
        .split(/\s+/)
        .map(Number);
      assert.isTrue(
        Option.isSome(yield* waitForProcesses([commandRootPid!, commandSleepPid!])),
        "declared failed-teardown Bash and sleep PIDs must both become live",
      );
      yield* pollProtocolMethods(protocolEvents);

      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      const interruptFiber = yield* runtime
        .interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(teardownStarted);
      const startFiber = yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
        )
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isUndefined(startFiber.pollUnsafe());
      const methodsDuringTeardown = yield* pollProtocolMethods(protocolEvents);
      yield* Deferred.succeed(releaseTeardown, undefined);
      assert.notInclude(methodsDuringTeardown, "session/resume");
      assert.notInclude(methodsDuringTeardown, "session/prompt");

      const interruptExit = yield* Fiber.join(interruptFiber);
      if (Exit.isSuccess(interruptExit)) assert.fail("hard teardown failure must fail interrupt");
      assert.include(Cause.pretty(interruptExit.cause), "session is poisoned");
      assert.isTrue(
        Option.isSome(yield* waitForProcesses([commandRootPid!, commandSleepPid!])),
        "failed teardown must leave both declared Bash and sleep PIDs live",
      );

      while (Option.isSome(yield* Queue.poll(adapterEvents))) {
        // Discard the interrupted turn's expected projection before residual traffic.
      }
      yield* fileSystem.writeFileString(residualCallbackTriggerPath, "go");
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "incoming" &&
            event.stage === "raw" &&
            typeof event.payload === "string" &&
            event.payload.includes('"method":"session/request_permission"'),
        ),
        Stream.runHead,
      );
      assert.isTrue(
        Option.isNone(yield* Queue.poll(adapterEvents)),
        "residual callbacks must not mutate or emit adapter projection after poison",
      );
      assert.isFalse(
        yield* fileSystem.exists(residualCallbackResponseLogPath),
        "permission and elicitation callbacks must remain unresolved after poison",
      );
      assert.lengthOf(
        continuationRequests,
        0,
        "residual callbacks must not offer a continuation after poison",
      );

      const startExit = yield* Fiber.join(startFiber);
      if (Exit.isSuccess(startExit)) assert.fail("poisoned session must reject startTurn");
      assert.include(Cause.pretty(startExit.cause), "session is poisoned");
      const resumeExit = yield* runtime
        .resumeThread({ providerThread, modelSelection, runtimePolicy })
        .pipe(Effect.exit);
      if (Exit.isSuccess(resumeExit)) assert.fail("poisoned session must reject resumeThread");
      assert.include(Cause.pretty(resumeExit.cause), "session is poisoned");
      const snapshotExit = yield* runtime.readThreadSnapshot({ providerThread }).pipe(Effect.exit);
      if (Exit.isSuccess(snapshotExit)) {
        assert.fail("poisoned session must reject readThreadSnapshot");
      }
      assert.include(Cause.pretty(snapshotExit.cause), "session is poisoned");
      const forkExit = yield* runtime
        .forkThread({
          sourceProviderThread: providerThread,
          targetThreadId: ThreadId.make("thread-acp-poisoned-fork"),
        })
        .pipe(Effect.exit);
      if (Exit.isSuccess(forkExit)) assert.fail("poisoned session must reject forkThread");
      assert.include(Cause.pretty(forkExit.cause), "session is poisoned");
      yield* pollProtocolMethods(protocolEvents);
      const retryInterruptExit = yield* runtime
        .interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true })
        .pipe(Effect.exit);
      if (Exit.isSuccess(retryInterruptExit)) {
        assert.fail("poisoned session must reject a repeated hard interrupt");
      }
      const firstInterruptError = Cause.squash(interruptExit.cause) as Error;
      const retryInterruptError = Cause.squash(retryInterruptExit.cause) as Error;
      assert.strictEqual(retryInterruptError.cause, firstInterruptError.cause);
      assert.equal(terminatorCallCount, 1);
      const methodsAfterPoison = yield* pollProtocolMethods(protocolEvents);
      assert.notInclude(methodsAfterPoison, "initialize");
      assert.notInclude(methodsAfterPoison, "session/cancel");
      assert.notInclude(methodsAfterPoison, "session/fork");
      assert.notInclude(methodsAfterPoison, "session/resume");
      assert.notInclude(methodsAfterPoison, "session/prompt");
      assert.isTrue(processExists(commandRootPid!));
      assert.isTrue(processExists(commandSleepPid!));
      yield* Scope.close(sessionScope, Exit.void);
      assert.isTrue(
        Option.isSome(yield* waitForProcessesToExit([commandRootPid!, commandSleepPid!])),
        "finalizer cleanup must reap both declared Bash and sleep PIDs",
      );
      assert.isFalse(processExists(commandRootPid!));
      assert.isFalse(processExists(commandSleepPid!));
      const finalizerMethods = yield* pollProtocolMethods(protocolEvents);
      assert.notInclude(finalizerMethods, "session/close");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("durably poisons start and resume when required hard teardown is unavailable", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { NODEX_ACP_HANG_PROMPT_FOREVER: "1" },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-missing-hard-teardown");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-missing-hard-teardown"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      const interruptExit = yield* runtime
        .interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true })
        .pipe(Effect.exit);
      if (Exit.isSuccess(interruptExit)) assert.fail("missing hard teardown must fail interrupt");
      assert.include(Cause.pretty(interruptExit.cause), "session is poisoned");

      const startExit = yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
        )
        .pipe(Effect.exit);
      if (Exit.isSuccess(startExit)) assert.fail("poisoned session must reject startTurn");
      assert.include(Cause.pretty(startExit.cause), "session is poisoned");
      const resumeExit = yield* runtime
        .resumeThread({ providerThread, modelSelection, runtimePolicy })
        .pipe(Effect.exit);
      if (Exit.isSuccess(resumeExit)) assert.fail("poisoned session must reject resumeThread");
      assert.include(Cause.pretty(resumeExit.cause), "session is poisoned");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("holds concurrent startTurn behind successful hard teardown and reloads once", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const teardownStarted = yield* Deferred.make<void>();
      const releaseTeardown = yield* Deferred.make<void>();
      let runtimeOrdinalSeen = 0;
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          interruptPromptOnCancel: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: () =>
              Deferred.succeed(teardownStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseTeardown)),
              ),
            environment: (runtimeOrdinal) => {
              runtimeOrdinalSeen = runtimeOrdinal;
              return runtimeOrdinal === 1 ? { NODEX_ACP_HANG_PROMPT_FOREVER: "1" } : {};
            },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-concurrent-hard-teardown");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-concurrent-hard-teardown"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* pollProtocolMethods(protocolEvents);
      const interruptFiber = yield* runtime
        .interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(teardownStarted);
      const startFiber = yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isUndefined(startFiber.pollUnsafe());
      assert.equal(runtimeOrdinalSeen, 1);
      const methodsDuringTeardown = yield* pollProtocolMethods(protocolEvents);
      assert.notInclude(methodsDuringTeardown, "session/resume");
      assert.notInclude(methodsDuringTeardown, "session/prompt");

      yield* Deferred.succeed(releaseTeardown, undefined);
      yield* Fiber.join(interruptFiber);
      yield* Fiber.join(startFiber);
      assert.equal(runtimeOrdinalSeen, 2);
      const replacementMethods = yield* pollProtocolMethods(protocolEvents);
      assert.equal(replacementMethods.filter((method) => method === "session/resume").length, 1);
      assert.notInclude(replacementMethods, "session/new");
      if (!replacementMethods.includes("session/prompt")) {
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
          ),
          Stream.runHead,
        );
      }
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("keeps stale deferred cleanup inert while replacement requests remain live", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: () => Effect.void,
            environment: { NODEX_ACP_EMIT_ELICITATION: "1" },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-stale-deferred-cleanup");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-stale-deferred-cleanup"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
      );
      const oldPending = yield* Queue.take(events).pipe(
        Effect.repeat({
          until: (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
        }),
      );
      if (oldPending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected the old information question");
      }
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        }),
        requestRuntimeRestart: true,
      });
      const staleResponse = yield* runtime
        .respondToRuntimeRequest({
          requestId: oldPending.runtimeRequest.id,
          answers: { approved: true },
        })
        .pipe(Effect.exit);
      if (Exit.isSuccess(staleResponse)) {
        assert.fail("teardown must synchronously remove the old pending request");
      }
      while (Option.isSome(yield* Queue.poll(events))) {
        // Discard generation 1 cancellation and terminal projection.
      }

      yield* runtime.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
      );
      let replacementPending: ProviderAdapter.ProviderAdapterV2Event | undefined;
      while (replacementPending === undefined) {
        const event = yield* Queue.take(events);
        if (event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending") {
          replacementPending = event;
        }
      }
      if (replacementPending.type !== "runtime_request.updated") {
        return yield* Effect.die("Expected the replacement information question");
      }
      assert.notEqual(replacementPending.runtimeRequest.id, oldPending.runtimeRequest.id);
      yield* runtime.respondToRuntimeRequest({
        requestId: replacementPending.runtimeRequest.id,
        answers: { approved: true },
      });
      let replacementTerminal = false;
      while (!replacementTerminal) {
        const event = yield* Queue.take(events);
        if (
          event.type === "runtime_request.updated" &&
          event.runtimeRequest.id === oldPending.runtimeRequest.id
        ) {
          assert.fail("stale deferred cleanup must not emit into generation 2");
        }
        replacementTerminal = event.type === "turn.terminal";
      }
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("resolves owner cancellation and concurrent resume waiters after hard teardown", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const teardownStarted = yield* Deferred.make<void>();
      const releaseTeardown = yield* Deferred.make<void>();
      let runtimeOrdinalSeen = 0;
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          interruptPromptOnCancel: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDetachedProcessGroup: true,
            processGroupPlatform: "win32",
            windowsProcessTreeTerminator: () =>
              Deferred.succeed(teardownStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseTeardown)),
              ),
            environment: (runtimeOrdinal) => {
              runtimeOrdinalSeen = runtimeOrdinal;
              return runtimeOrdinal === 1 ? { NODEX_ACP_HANG_PROMPT_FOREVER: "1" } : {};
            },
            protocolEvents,
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-concurrent-resume-teardown");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-concurrent-resume-teardown",
        ),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* pollProtocolMethods(protocolEvents);
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      const interruptFiber = yield* runtime
        .interruptTurn({ providerThread, providerTurnId, requestRuntimeRestart: true })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(teardownStarted);
      const resumeFiber = yield* runtime
        .resumeThread({ providerThread, modelSelection, runtimePolicy })
        .pipe(Effect.forkScoped);
      const secondResumeFiber = yield* runtime
        .resumeThread({ providerThread, modelSelection, runtimePolicy })
        .pipe(Effect.forkScoped);
      const snapshotProviderThread = {
        ...providerThread,
        nativeThreadRef: {
          ...providerThread.nativeThreadRef!,
          nativeId: "mock-session-snapshot",
        },
      };
      const snapshotFiber = yield* runtime
        .readThreadSnapshot({ providerThread: snapshotProviderThread })
        .pipe(Effect.forkScoped);
      const forkFiber = yield* runtime
        .forkThread({
          sourceProviderThread: providerThread,
          targetThreadId: ThreadId.make("thread-acp-concurrent-fork-after-teardown"),
        })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isUndefined(resumeFiber.pollUnsafe());
      assert.isUndefined(secondResumeFiber.pollUnsafe());
      assert.isUndefined(snapshotFiber.pollUnsafe());
      assert.isUndefined(forkFiber.pollUnsafe());
      assert.equal(runtimeOrdinalSeen, 1);
      const methodsDuringTeardown = yield* pollProtocolMethods(protocolEvents);
      assert.notInclude(methodsDuringTeardown, "session/resume");
      assert.notInclude(methodsDuringTeardown, "session/fork");
      const cancelInterruptOwner = yield* Fiber.interrupt(interruptFiber).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.isUndefined(cancelInterruptOwner.pollUnsafe());
      yield* Deferred.succeed(releaseTeardown, undefined);
      yield* Fiber.join(cancelInterruptOwner);
      yield* Fiber.join(resumeFiber);
      yield* Fiber.join(secondResumeFiber);
      yield* Fiber.join(snapshotFiber);
      yield* Fiber.join(forkFiber);
      assert.equal(runtimeOrdinalSeen, 2);
      const methodsAfterRestart = yield* pollProtocolMethods(protocolEvents);
      assert.equal(methodsAfterRestart.filter((method) => method === "session/resume").length, 2);
      assert.notInclude(methodsAfterRestart, "session/new");
      assert.equal(methodsAfterRestart.filter((method) => method === "session/fork").length, 1);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("direct Stop skips uninterruptible ACP cancel and recovers after native teardown", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const commandPidPath = yield* fileSystem.makeTempFileScoped({
        prefix: "nodex-acp-direct-stop-command-",
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => cleanupPublishedDetachedFixture(commandPidPath)),
      );
      let cancelCalled = false;
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          enablePostSettleContinuation: true,
          extractBackgroundTaskId: (toolCall) =>
            toolCall.toolCallId === "tool-call-running-1" ? "task-running-1" : undefined,
          extractBackgroundTaskCompletion: (toolCall) =>
            toolCall.toolCallId === "tool-call-output-1"
              ? [{ taskId: "task-running-1", status: "running", appendOutput: "" }]
              : [],
          interruptPromptOnCancel: true,
          restartRuntimeAfterInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDescendantProcessGroups: true,
            ownDetachedProcessGroup: true,
            environment: (runtimeOrdinal) =>
              runtimeOrdinal === 1
                ? {
                    NODEX_ACP_EMIT_RUNNING_COMMAND_THEN_HANG: "1",
                    NODEX_ACP_EMIT_LATE_UPDATE_AFTER_CANCEL: "1",
                    NODEX_ACP_RUNNING_COMMAND_PID_PATH: commandPidPath,
                    NODEX_ACP_RUNNING_COMMAND_IGNORE_TERM: "1",
                    NODEX_ACP_RUNNING_COMMAND_SEPARATE_SESSION: "1",
                  }
                : {},
            protocolEvents,
            wrapCancel: () =>
              Effect.sync(() => {
                cancelCalled = true;
              }).pipe(Effect.andThen(Effect.never)),
          }),
        },
        selfInvocation,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-acp-direct-stop-running-command");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(
          "provider-session-acp-direct-stop-running-command",
        ),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);

      let runningMonitorSeen = false;
      let runningTaskOutputSeen = false;
      while (!runningMonitorSeen || !runningTaskOutputSeen) {
        const event = yield* Queue.take(events);
        if (
          event.type === "turn_item.updated" &&
          (event.turnItem.status === "running" || event.turnItem.status === "pending")
        ) {
          if (event.turnItem.nativeItemRef?.nativeId === "tool-call-running-1") {
            runningMonitorSeen = true;
          }
          if (event.turnItem.nativeItemRef?.nativeId === "tool-call-output-1") {
            runningTaskOutputSeen = true;
          }
        }
      }
      const [commandLauncherPid, commandRootPid, commandSleepPid] = Option.getOrThrow(
        yield* waitForPublishedProcessIds(fileSystem, commandPidPath, 3),
      );
      assert.isTrue(
        Option.isSome(
          yield* waitForProcesses([commandLauncherPid!, commandRootPid!, commandSleepPid!]),
        ),
        "declared direct Stop launcher, Bash, and sleep PIDs must become live",
      );

      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      yield* Queue.takeAll(events);
      const interruptFiber = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: firstProviderTurnId,
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      const interruptCompleted = yield* Fiber.join(interruptFiber).pipe(
        Effect.timeoutOption(ASYNC_WAIT_TIMEOUT_MS),
      );
      assert.isTrue(Option.isSome(interruptCompleted), "hung ACP cancel must not block teardown");
      assert.isFalse(cancelCalled, "hard process-group teardown must skip ACP cancel");
      assert.isTrue(
        Option.isSome(
          yield* waitForProcessesToExit([commandLauncherPid!, commandRootPid!, commandSleepPid!]),
        ),
        "direct Stop must reap the launcher, Bash, and sleep processes",
      );

      let terminalStatus: string | null = null;
      let openToolTerminalStatus: string | null = null;
      let openToolInterruptedExitCode: number | undefined = 42;
      let lateAfterCancelSeen = false;
      let runningMonitorAfterInterrupt = false;
      while (terminalStatus === null || openToolTerminalStatus === null) {
        const event = yield* Queue.take(events);
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "tool-call-running-1" &&
          event.turnItem.status === "running"
        ) {
          runningMonitorAfterInterrupt = true;
          if (event.turnItem.type === "command_execution") {
            assert.equal(
              event.turnItem.exitCode,
              undefined,
              "mid-stream exit_code 0 must not project while the command is still running",
            );
          }
        }
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.type === "command_execution" &&
          (event.turnItem.status === "failed" ||
            event.turnItem.status === "cancelled" ||
            event.turnItem.status === "interrupted" ||
            event.turnItem.status === "completed")
        ) {
          openToolTerminalStatus = event.turnItem.status;
          openToolInterruptedExitCode = event.turnItem.exitCode;
        }
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
          terminalStatus = event.status;
        }
        if (
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.text.includes("late after cancel")
        ) {
          lateAfterCancelSeen = true;
        }
      }
      assert.equal(terminalStatus, "interrupted");
      assert.equal(openToolTerminalStatus, "interrupted");
      assert.equal(
        openToolInterruptedExitCode,
        undefined,
        "interrupted commands must not retain a mid-stream exit_code 0",
      );
      assert.isFalse(runningMonitorAfterInterrupt);
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
      assert.isFalse(
        lateAfterCancelSeen,
        "late post-Stop assistant text must not attach to the stopped run",
      );

      // Give residual cancel-path updates a chance to mis-project if quarantine fails.
      yield* Effect.sleep("200 millis");
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      let residual = yield* Queue.poll(events);
      while (Option.isSome(residual)) {
        const event = residual.value;
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "tool-call-running-1"
        ) {
          assert.notEqual(event.turnItem.status, "running");
        }
        if (
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.text.includes("late after cancel")
        ) {
          lateAfterCancelSeen = true;
        }
        residual = yield* Queue.poll(events);
      }
      assert.isFalse(lateAfterCancelSeen, "quarantine must drop residual stopped-run events");

      const secondNow = yield* DateTime.now;
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: secondNow,
          ordinal: 2,
        }),
      );
      const loadAfterRestart = yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/resume",
        ),
        Stream.runHead,
      );
      assert.isTrue(
        Option.isSome(loadAfterRestart),
        "Direct Stop follow-up must respawn the ACP runtime",
      );

      const secondProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      let secondTerminal: string | null = null;
      let stoppedRunTextOnFollowUp = false;
      while (secondTerminal === null) {
        const event = yield* Queue.take(events);
        if (
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.text.includes("late after cancel")
        ) {
          stoppedRunTextOnFollowUp = true;
        }
        if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
          secondTerminal = event.status;
        }
      }
      assert.equal(secondTerminal, "completed");
      assert.isFalse(
        stoppedRunTextOnFollowUp,
        "stopped-run residual text must not attach to the follow-up run",
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "direct Stop on a deferred subagent hold terminalizes the subagent and does not carry it forward",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const instanceId = ProviderInstanceId.make("acp-test");
        let subagentPhase: "spawn" | "complete" = "spawn";
        const promptSettled = yield* Deferred.make<void>();
        const adapter = yield* makeAcpAdapterV2({
          testHooks: {
            afterPromptSettledWithBackgroundWork: () =>
              Deferred.succeed(promptSettled, undefined).pipe(Effect.asVoid),
          },
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            deferFinalizeForBackgroundWork: true,
            restartRuntimeAfterInterrupt: true,
            extractSubagentUpdate: (toolCall) =>
              toolCall.toolCallId !== "tool-call-generic-1"
                ? undefined
                : subagentPhase === "spawn"
                  ? {
                      nativeTaskId: "task-generic-1",
                      prompt: "background subagent",
                      title: "background subagent",
                      model: null,
                      status: "running",
                      childSessionId: null,
                      result: null,
                    }
                  : {
                      nativeTaskId: "task-generic-1",
                      prompt: "",
                      title: null,
                      model: null,
                      status: "completed",
                      childSessionId: null,
                      result: "SUB_DONE",
                    },
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { NODEX_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" },
            }),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-direct-stop-subagent-hold");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-acp-direct-stop-subagent-hold",
          ),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );
        yield* Deferred.await(promptSettled);

        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
        });
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: firstProviderTurnId,
          requestRuntimeRestart: true,
        });

        let subagentStatus: string | null = null;
        let firstTerminalStatus: string | null = null;
        while (firstTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
            subagentStatus = event.turnItem.status;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
            firstTerminalStatus = event.status;
          }
        }
        assert.equal(firstTerminalStatus, "interrupted");
        assert.equal(subagentStatus, "interrupted");

        subagentPhase = "complete";
        const secondNow = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: secondNow,
            ordinal: 2,
          }),
        );
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        let carriedCompleted = false;
        let secondTerminalStatus: string | null = null;
        while (secondTerminalStatus === null) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status === "completed"
          ) {
            carriedCompleted = true;
          }
          if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
            secondTerminalStatus = event.status;
          }
        }
        assert.equal(secondTerminalStatus, "completed");
        assert.isFalse(
          carriedCompleted,
          "Direct Stop must not carry a stopped subagent into the follow-up run",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live("restart_active terminates native work and reloads a clean runtime", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const commandPidPath = yield* fileSystem.makeTempFileScoped({
        prefix: "nodex-acp-restart-active-command-",
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => cleanupPublishedDetachedFixture(commandPidPath)),
      );
      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          interruptPromptOnCancel: true,
          restartRuntimeAfterInterrupt: true,
          restartRuntimeOnEveryInterrupt: true,
          terminateRuntimeProcessGroupOnInterrupt: true,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            ownDescendantProcessGroups: true,
            ownDetachedProcessGroup: true,
            processGroupTerminationGrace: 0,
            environment: (runtimeOrdinal) =>
              runtimeOrdinal === 1
                ? {
                    NODEX_ACP_EXIT_ON_CANCEL: "1",
                    NODEX_ACP_EMIT_LATE_UPDATE_AFTER_CANCEL: "1",
                    NODEX_ACP_EMIT_RUNNING_COMMAND_THEN_HANG: "1",
                    NODEX_ACP_RUNNING_COMMAND_PID_PATH: commandPidPath,
                    NODEX_ACP_RUNNING_COMMAND_SEPARATE_SESSION: "1",
                  }
                : {},
            protocolEvents,
            wrapCancel: (cancel) => cancel.pipe(Effect.andThen(Effect.sleep("250 millis"))),
          }),
        },
        selfInvocation,
      });
      const threadId = ThreadId.make("thread-acp-restart-active-in-process");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-restart-active-in-process"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime
        .startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 1 }),
        )
        .pipe(Effect.forkScoped);

      let runningToolSeen = false;
      while (!runningToolSeen) {
        const event = yield* Queue.take(events);
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.type === "command_execution" &&
          (event.turnItem.status === "running" || event.turnItem.status === "pending")
        ) {
          runningToolSeen = true;
        }
      }
      const [commandLauncherPid, commandRootPid, commandSleepPid] = Option.getOrThrow(
        yield* waitForPublishedProcessIds(fileSystem, commandPidPath, 3),
      );
      assert.isTrue(
        Option.isSome(
          yield* waitForProcesses([commandLauncherPid!, commandRootPid!, commandSleepPid!]),
        ),
        "declared restart_active launcher, Bash, and sleep PIDs must become live",
      );

      const firstProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
      });
      // restart_active path: interrupt without requestRuntimeRestart.
      const interruptFiber = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: firstProviderTurnId,
        })
        .pipe(Effect.forkScoped);
      yield* Fiber.join(interruptFiber);
      yield* Effect.sleep("250 millis");
      assert.isFalse(processExists(commandLauncherPid!));
      assert.isFalse(processExists(commandRootPid!));
      assert.isFalse(processExists(commandSleepPid!));

      let firstTerminal: string | null = null;
      while (firstTerminal === null) {
        const event = yield* Queue.take(events);
        if (event.type === "turn.terminal" && event.providerTurnId === firstProviderTurnId) {
          firstTerminal = event.status;
        }
      }
      assert.equal(firstTerminal, "interrupted");

      yield* Queue.takeAll(protocolEvents);
      yield* runtime
        .startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now,
            ordinal: 2,
          }),
        )
        .pipe(Effect.forkScoped);
      let loadSeen = false;
      let promptSeen = false;
      while (!loadSeen || !promptSeen) {
        const event = yield* Queue.take(protocolEvents);
        if (event.direction !== "outgoing") continue;
        const method = rawProtocolMethod(event);
        loadSeen ||= method === "session/resume";
        promptSeen ||= method === "session/prompt";
      }
      assert.isTrue(loadSeen, "restart_active must replay session/resume on a new ACP process");
      assert.isTrue(promptSeen, "replacement prompt must start after reload");
      const secondProviderTurnId = idAllocator.derive.providerTurn({
        driver: ACP_TEST_DRIVER,
        nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
      });
      let staleEventSeen = false;
      let secondTerminal: string | null = null;
      while (secondTerminal === null) {
        const event = yield* Queue.take(events);
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "tool-call-running-1"
        ) {
          staleEventSeen = true;
        }
        if (
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.text.includes("late after cancel")
        ) {
          staleEventSeen = true;
        }
        if (event.type === "turn.terminal" && event.providerTurnId === secondProviderTurnId) {
          secondTerminal = event.status;
        }
      }
      assert.equal(secondTerminal, "completed");
      assert.isFalse(staleEventSeen, "interrupted runtime events must not attach to attempt 2");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

describe("acpPostSettleWakeEvidence", () => {
  const sessionId = "session-wake";

  it("accepts assistant text and tool updates as wake evidence", () => {
    assert.isTrue(
      acpPostSettleWakeEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Subagent finished. SUBAGENT_DONE" },
        },
      }),
    );
    assert.isTrue(
      acpPostSettleWakeEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "get_command_or_subagent_output",
          status: "pending",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
  });

  it("rejects monitor end chatter and background mutations", () => {
    assert.isFalse(
      acpPostSettleWakeEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: 'Monitor "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" ended',
          },
        },
      }),
    );
    assert.isFalse(
      acpPostSettleWakeEvidence(
        {
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "task-1 completed" },
          },
        },
        {
          extractBackgroundToolMutation: () => [
            {
              taskId: "task-1",
              status: "completed",
              appendOutput: "",
            },
          ],
        },
      ),
    );
  });
});

describe("acpPostSettleContinuationOfferEvidence", () => {
  const sessionId = "session-wake-offer";

  it("offers on assistant text and terminal tool status", () => {
    assert.isTrue(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Background shell finished." },
        },
      }),
    );
    assert.isTrue(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          title: "run_terminal_command",
          status: "completed",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
    assert.isTrue(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-2",
          title: "run_terminal_command",
          status: "failed",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
  });

  it("does not offer on thought-only chunks", () => {
    assert.isFalse(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Still reasoning about the monitor output…" },
        },
      }),
    );
    // Thoughts may still be wake evidence for buffering once a real offer opens.
    assert.isTrue(
      acpPostSettleWakeEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Still reasoning about the monitor output…" },
        },
      }),
    );
  });

  it("does not offer on whitespace-only assistant chunks", () => {
    const notification = {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk" as const,
        content: { type: "text" as const, text: " \n\t " },
      },
    };
    assert.isFalse(acpPostSettleWakeEvidence(notification));
    assert.isFalse(acpPostSettleContinuationOfferEvidence(notification));
  });

  it("buffers in-progress tool updates without offering", () => {
    assert.isTrue(
      acpPostSettleWakeEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          title: "run_terminal_command",
          status: "in_progress",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
    assert.isFalse(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          title: "run_terminal_command",
          status: "in_progress",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
    assert.isFalse(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "run_terminal_command",
          status: "pending",
          kind: "other",
          content: [],
          locations: [],
          rawInput: {},
        },
      }),
    );
  });

  it("does not offer filtered monitor chatter", () => {
    assert.isFalse(
      acpPostSettleContinuationOfferEvidence({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: 'Monitor "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" ended',
          },
        },
      }),
    );
  });
});

describe("acpPostSettleWakeShouldBuffer", () => {
  const sessionId = "session-wake-buffer";

  it("drops agent progress chatter while background work is running", () => {
    for (const sessionUpdate of ["agent_message_chunk", "agent_thought_chunk"] as const) {
      assert.isFalse(
        acpPostSettleWakeShouldBuffer(
          {
            sessionId,
            update: {
              sessionUpdate,
              content: { type: "text", text: "Still running." },
            },
          },
          true,
        ),
      );
    }
  });

  it("retains tool state while running and agent output after completion", () => {
    const agentMessage = {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Monitor finished successfully." },
      },
    } as const;
    const toolUpdate = {
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-monitor",
        title: "monitor",
        status: "in_progress",
        kind: "other",
        content: [],
        locations: [],
        rawInput: {},
      },
    } as const;

    assert.isTrue(acpPostSettleWakeShouldBuffer(toolUpdate, true));
    assert.isTrue(acpPostSettleWakeShouldBuffer(agentMessage, false));
  });
});

describe("acpIsAppOwnedWakeTurn", () => {
  it("recognizes only the orchestrator-injected app-owned wake", () => {
    // Delegated-child wake: must preserve this session's own wake frames.
    assert.isTrue(acpIsAppOwnedWakeTurn({ createdBy: "agent", creationSource: "server" }));
    // Provider-native continuation: handled by the continuation branch instead.
    assert.isFalse(acpIsAppOwnedWakeTurn({ createdBy: "agent", creationSource: "provider" }));
    // Real user turns still clear stale wake residue.
    assert.isFalse(acpIsAppOwnedWakeTurn({ createdBy: "user", creationSource: "web" }));
    assert.isFalse(acpIsAppOwnedWakeTurn({ createdBy: "user", creationSource: "mcp" }));
    // A user-authored message never counts, whatever its surface.
    assert.isFalse(acpIsAppOwnedWakeTurn({ createdBy: "user", creationSource: "server" }));
  });
});

describe("acpPostSettleMonitorPromptShouldSuppress", () => {
  it("suppresses running monitor prompts but not terminal notices", () => {
    assert.isTrue(
      acpPostSettleMonitorPromptShouldSuppress({ taskId: "task-active", status: "running" }),
    );
    assert.isFalse(
      acpPostSettleMonitorPromptShouldSuppress({ taskId: "task-ended", status: "completed" }),
    );
    assert.isFalse(
      acpPostSettleMonitorPromptShouldSuppress({ taskId: "task-failed", status: "failed" }),
    );
  });
});

/** A real ACP transport with controlled foreground and native-child notifications. */
const makeClaudeWorkHarness = (generation: 1 | 2 = 2) =>
  Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const selfInvocation = yield* resolveSelfInvocation();
    const mockAgentPath = yield* path.fromFileUrl(
      new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
    );
    type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
    let update: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
    let runtimeInput: AcpAdapterV2RuntimeInput | undefined;
    let killed = 0;
    let nativeRuntime: RuntimeService | undefined;
    const accepted = yield* Deferred.make<void>();
    const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
    const offered = yield* Queue.unbounded<unknown>();
    const makeRuntime = makeMockRuntime({
      childProcessSpawner,
      mockAgentPath,
      ownDetachedProcessGroup: true,
      wrapRuntime: (runtime) => {
        nativeRuntime = runtime;
        return {
          ...runtime,
          start: () =>
            runtime.start().pipe(
              Effect.map((setup) => ({
                ...setup,
                protocolGeneration: generation,
                initializeResult: { ...setup.initializeResult, protocolVersion: 2 },
              })),
            ),
          handleSessionUpdate: (handler) =>
            Effect.sync(() => {
              update = handler;
            }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
          prompt: () =>
            Deferred.succeed(accepted, undefined).pipe(Effect.andThen(Deferred.await(promptGate))),
          terminateProcessGroup: Effect.sync(() => {
            killed += 1;
          }).pipe(Effect.andThen(runtime.terminateProcessGroup!)),
        };
      },
    });
    const instanceId = ProviderInstanceId.make("claude-native-work");
    const adapter = yield* makeAcpAdapterV2({
      instanceId,
      selfInvocation,
      continuationRequests: {
        offer: (request) => Queue.offer(offered, request).pipe(Effect.asVoid),
      },
      flavor: {
        driver: ACP_TEST_DRIVER,
        capabilities: AcpProviderCapabilitiesV2,
        followAgentWorkState: true,
        extractSubagentUpdate: extractClaudeSubagentUpdate,
        isProvisionalSubagentTool: isClaudeProvisionalSubagentTool,
        extractSubagentSessionEvent: extractClaudeSubagentSessionEvent,
        makeRuntime: (input) => {
          runtimeInput = input;
          return makeRuntime(input);
        },
      },
    });
    const threadId = ThreadId.make("thread-claude-native-work");
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: process.cwd(),
    });
    const modelSelection = { instanceId, model: "default" } as const;
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("session-claude-native-work"),
      modelSelection,
      runtimePolicy,
    });
    const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
    const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
    const questions =
      yield* Queue.unbounded<
        Extract<
          import("@nodex/runtime-contracts").OrchestrationV2TurnItem,
          { type: "user_input_request" }
        >
      >();
    const terminal =
      yield* Queue.unbounded<
        Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>
      >();
    yield* runtime.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
        }).pipe(
          Effect.andThen(
            event.type === "turn_item.updated" &&
              event.turnItem.type === "user_input_request" &&
              event.turnItem.status === "waiting"
              ? Queue.offer(questions, event.turnItem)
              : Effect.void,
          ),
          Effect.andThen(
            event.type === "turn.terminal" ? Queue.offer(terminal, event) : Effect.void,
          ),
        ),
      ),
      Effect.forkScoped,
    );
    const send = (notification: EffectAcpSchema.SessionNotification) =>
      Effect.suspend(() => update!(notification)).pipe(Effect.andThen(Effect.yieldNow));
    const root = providerThread.nativeThreadRef!.nativeId!;
    const start = (ordinal = 1, continuation = false) =>
      Effect.gen(function* () {
        const turn = makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          ordinal,
          ...(continuation
            ? ({ messageCreatedBy: "agent", messageCreationSource: "provider" } as const)
            : {}),
          now: yield* DateTime.now,
        });
        yield* runtime.startTurn(turn);
        yield* Deferred.await(accepted);
        return turn;
      });
    const state = (state: "running" | "idle", stopReason?: string) =>
      send({
        sessionId: root,
        update:
          state === "running"
            ? { sessionUpdate: "state_update", state }
            : {
                sessionUpdate: "state_update",
                state,
                ...(stopReason === undefined ? {} : { stopReason }),
              },
      });
    const delegate = (
      child: string,
      delegation: string,
      parent = root,
      prompt = "Research the task",
    ) =>
      send({
        sessionId: child,
        update: {
          sessionUpdate: "session_message",
          messageId: delegation,
          senderSessionId: parent,
          content: [{ type: "text", text: prompt }],
        },
      });
    const childState = (child: string, state: "running" | "idle", parent = root) =>
      send({
        sessionId: parent,
        update: {
          sessionUpdate: "subagent_update",
          sessionId: child,
          state:
            state === "idle" ? { state, stopReason: "end_turn" } : { state: "running" as const },
        },
      });
    const agentTool = (id: string) =>
      send({
        sessionId: root,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: id,
          name: "Agent",
          title: "Research",
          status: "completed",
          rawInput: { prompt: "Research the task", run_in_background: true },
        },
      });
    return {
      runtime,
      providerThread,
      root,
      events,
      terminal,
      offered,
      questions,
      start,
      send,
      state,
      delegate,
      childState,
      agentTool,
      ask: Effect.suspend(() => nativeRuntime!.request("_test/ask-elicitation", {})),
      accept: send({
        sessionId: root,
        update: {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "test prompt" },
        },
      }),
      acknowledge: Deferred.succeed(promptGate, { stopReason: "end_turn" }).pipe(
        Effect.andThen(Effect.yieldNow),
      ),
      killed: () => killed,
      terminate: () =>
        runtimeInput!.onTermination!(
          new EffectAcpErrors.AcpTransportError({
            detail: "Native transport closed",
            cause: "test",
          }),
        ),
    };
  });

describe("Claude ACP native work", () => {
  it.effect(
    "keeps idle work open for a native question and attaches post-settle questions through one continuation",
    () =>
      Effect.gen(function* () {
        const h = yield* makeClaudeWorkHarness();
        yield* h.start();
        yield* h.accept;
        yield* h.ask;
        const question = yield* Queue.take(h.questions);
        assert.equal(question.runId, null);
        assert.equal(question.providerTurnId, null);
        yield* h.state("idle", "end_turn");
        assert.isTrue(Option.isNone(yield* Queue.poll(h.terminal)));
        yield* h.runtime.respondToRuntimeRequest({
          requestId: question.requestId,
          answers: { destination: ["archive"] },
        });
        assert.equal((yield* Queue.take(h.terminal)).status, "completed");
        yield* h.ask;
        yield* Queue.take(h.offered);
        assert.isTrue(Option.isNone(yield* Queue.poll(h.questions)));
        yield* h.start(2, true);
        const followup = yield* Queue.take(h.questions);
        assert.equal(followup.runId, null);
        assert.equal(followup.providerTurnId, null);
        yield* h.runtime.respondToRuntimeRequest({
          requestId: followup.requestId,
          answers: { destination: ["continue"] },
        });
        assert.equal((yield* Queue.take(h.terminal)).status, "completed");
        assert.isTrue(Option.isNone(yield* Queue.poll(h.offered)));
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "projects a native idle error as failed work without waiting for the prompt response",
    () =>
      Effect.gen(function* () {
        const h = yield* makeClaudeWorkHarness();
        yield* h.start();
        yield* h.accept;
        yield* h.send({
          sessionId: h.root,
          update: {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "error",
            error: { code: -32603, message: "The native execution failed" },
          },
        });
        const terminal = yield* Queue.take(h.terminal);
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.failure?.message, "The native execution failed");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("ignores the Claude extension on numeric-version-2 v1 sessions", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeWorkHarness(1);
      yield* h.start();
      yield* h.agentTool("task-1");
      yield* h.delegate("child-1", "task-1");
      yield* h.acknowledge;
      assert.equal((yield* Queue.take(h.terminal)).status, "completed");
      assert.equal(h.events.filter((event) => event.type === "subagent.updated").length, 0);
      assert.equal(h.runtime.hasPendingBackgroundWork, undefined);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "settles foreground work independently while projecting nested native child output with accurate lineage",
    () =>
      Effect.gen(function* () {
        const h = yield* makeClaudeWorkHarness();
        const turn = yield* h.start();
        // Idle from session startup cannot settle a prompt before the agent accepts it.
        yield* h.state("idle", "end_turn");
        assert.equal(h.events.filter((event) => event.type === "turn.terminal").length, 0);
        yield* h.state("running");
        yield* h.accept;
        // Child frames can arrive before the delegation tool has a complete input.
        yield* h.delegate("child-1", "task-1");
        yield* h.send({
          sessionId: "child-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Child research" },
          },
        });
        yield* h.agentTool("task-1");
        yield* h.delegate("grandchild-1", "nested-1", "child-1");
        yield* h.send({
          sessionId: "grandchild-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "read-1",
            title: "Read file",
            kind: "read",
            status: "in_progress",
          },
        });
        yield* h.acknowledge;
        assert.equal(h.events.filter((event) => event.type === "turn.terminal").length, 0);
        yield* h.state("idle", "end_turn");
        assert.equal((yield* Queue.take(h.terminal)).status, "completed");
        assert.isTrue(yield* h.runtime.hasPendingBackgroundWork!);
        const task = h.events
          .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []))
          .at(-1)!;
        assert.equal(task.runId, turn.runId);
        assert.equal(task.status, "running");
        const childTool = h.events
          .flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.title === "Read file"
              ? [event.turnItem]
              : [],
          )
          .at(-1)!;
        assert.equal(childTool.threadId, task.childThreadId);
        assert.equal(childTool.runId, null);
        assert.equal(childTool.providerTurnId, null);
        // A streaming reply is its assistant item; its message settles with the reply.
        assert.isTrue(
          h.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "assistant_message" &&
              event.turnItem.threadId === task.childThreadId &&
              event.turnItem.text === "Child research",
          ),
        );
        yield* h.childState("child-1", "idle");
        assert.isTrue(yield* h.runtime.hasPendingBackgroundWork!);
        yield* h.childState("grandchild-1", "idle", "child-1");
        assert.isFalse(yield* h.runtime.hasPendingBackgroundWork!);
        const finished = h.events
          .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []))
          .at(-1)!;
        assert.equal(finished.status, "completed");
        assert.equal(finished.childThreadId, task.childThreadId);
        // A later explicit delegation reuses the child thread and transfers its run ownership.
        const next = yield* h.start(2);
        yield* h.state("running");
        yield* h.accept;
        yield* h.delegate("child-1", "followup-1", h.root, "Continue the research");
        yield* h.childState("child-1", "running");
        const resumed = h.events
          .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []))
          .at(-1)!;
        assert.equal(resumed.childThreadId, task.childThreadId);
        assert.equal(resumed.runId, next.runId);
        assert.equal(resumed.status, "running");
        assert.isTrue(
          h.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.threadId === task.childThreadId &&
              event.message.role === "user" &&
              event.message.text === "Continue the research",
          ),
        );
        yield* h.childState("child-1", "idle");
        yield* h.state("idle", "end_turn");
        yield* Queue.take(h.terminal);
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "fails live native children when their transport exits after foreground completion",
    () =>
      Effect.gen(function* () {
        const h = yield* makeClaudeWorkHarness();
        yield* h.start();
        yield* h.state("running");
        yield* h.accept;
        yield* h.agentTool("task-1");
        yield* h.delegate("child-1", "task-1");
        yield* h.acknowledge;
        yield* h.state("idle", "end_turn");
        yield* Queue.take(h.terminal);
        yield* h.terminate();
        yield* Effect.yieldNow;
        assert.isTrue(yield* h.runtime.nativeSessionRetired!);
        assert.isFalse(yield* h.runtime.hasPendingBackgroundWork!);
        assert.equal(
          h.events
            .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent.status] : []))
            .at(-1),
          "failed",
        );
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "hard Stop revokes native callbacks and contains child work even after prompt acknowledgement",
    () =>
      Effect.gen(function* () {
        const h = yield* makeClaudeWorkHarness();
        yield* h.start();
        yield* h.state("running");
        yield* h.accept;
        yield* h.agentTool("task-1");
        yield* h.delegate("child-1", "task-1");
        yield* h.acknowledge;
        const running = h.events.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        assert.isDefined(running);
        if (running?.type !== "provider_turn.updated") return;
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: running.providerTurn.id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* Queue.take(h.terminal)).status, "interrupted");
        assert.equal(h.killed(), 1);
        assert.isTrue(yield* h.runtime.nativeSessionRetired!);
        assert.isFalse(yield* h.runtime.hasPendingBackgroundWork!);
        const count = h.events.length;
        yield* h.send({
          sessionId: "child-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Late child mutation" },
          },
        });
        yield* h.state("running");
        yield* h.accept;
        assert.equal(h.events.length, count);
        assert.isTrue(Option.isNone(yield* Queue.poll(h.offered)));
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

const makeAcpApprovalHarness = Effect.fnUntraced(function* (
  mode: "approval-required" | "auto" | "full-access" = "approval-required",
  appEndpoint = false,
  desktop = false,
) {
  type Native = AcpSessionRuntime.AcpSessionRuntime["Service"];
  let permission: Parameters<Native["handleRequestPermission"]>[0] | undefined;
  let terminal: Parameters<Native["handleCreateTerminal"]>[0] | undefined;
  let elicitation: Parameters<Native["handleElicitation"]>[0] | undefined;
  let update: Parameters<Native["handleSessionUpdate"]>[0] | undefined;
  let nativeInput: AcpAdapterV2RuntimeInput | undefined;
  const promptStarted = yield* Deferred.make<void>();
  const promptFinished = yield* Deferred.make<void>();
  const requests = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
  const cancelledRequests = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
  const events: ProviderAdapter.ProviderAdapterV2Event[] = [];
  const instanceId = ProviderInstanceId.make("acp-approval-contract");
  const threadId = ThreadId.make("acp-approval-contract");
  if (appEndpoint || desktop)
    yield* (yield* McpProviderSessions.McpProviderSessions).set({
      threadId,
      providerInstanceId: instanceId,
      providerSessionId: "acp-approval-contract",
      environmentId: EnvironmentId.make("acp-approval-contract"),
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer acp-approval-contract",
      browserToolsAvailable: false,
      ...(desktop
        ? {
            desktopTools: {
              endpoint: "http://127.0.0.1:43123/mcp/node_repl",
              pluginRoots: [],
              skills: [],
            },
          }
        : {}),
    });
  const makeRuntime = makeMockRuntime({
    childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    mockAgentPath: yield* (yield* Path.Path).fromFileUrl(
      new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
    ),
    wrapRuntime: (runtime) => ({
      ...runtime,
      prompt: () =>
        Deferred.succeed(promptStarted, undefined).pipe(
          Effect.andThen(Deferred.await(promptFinished)),
          Effect.as({ stopReason: "end_turn" as const }),
        ),
      cancel: Deferred.succeed(promptFinished, undefined).pipe(Effect.asVoid),
      handleRequestPermission: (handler) =>
        Effect.sync(() => {
          permission = handler;
        }).pipe(Effect.andThen(runtime.handleRequestPermission(handler))),
      handleCreateTerminal: (handler) =>
        Effect.sync(() => {
          terminal = handler;
        }).pipe(Effect.andThen(runtime.handleCreateTerminal(handler))),
      handleElicitation: (handler) =>
        Effect.sync(() => {
          elicitation = handler;
        }).pipe(Effect.andThen(runtime.handleElicitation(handler))),
      handleSessionUpdate: (handler) =>
        Effect.sync(() => {
          update = handler;
        }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
    }),
  });
  const adapter = yield* makeAcpAdapterV2({
    instanceId,
    selfInvocation: yield* resolveSelfInvocation(),
    clientTerminals: {},
    flavor: {
      driver: ACP_TEST_DRIVER,
      capabilities: AcpProviderCapabilitiesV2,
      makeRuntime: (input) =>
        Effect.sync(() => {
          nativeInput = input;
        }).pipe(Effect.andThen(makeRuntime(input))),
    },
  });
  const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: mode,
    interactionMode: "default",
    cwd: process.cwd(),
  });
  const modelSelection = { instanceId, model: "default" } as const;
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("acp-approval-contract"),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  yield* runtime.events.pipe(
    Stream.runForEach((event) => {
      events.push(event);
      if (event.type === "runtime_request.updated" && event.runtimeRequest.status === "cancelled")
        return Queue.offer(cancelledRequests, event.runtimeRequest);
      return event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
        ? Queue.offer(requests, event.runtimeRequest)
        : Effect.void;
    }),
    Effect.forkScoped,
  );
  const turnFiber = yield* runtime
    .startTurn(
      makeTurnInput({
        threadId,
        providerThread,
        instanceId,
        runtimePolicy,
        now: yield* DateTime.now,
      }),
    )
    .pipe(Effect.forkScoped);
  yield* Deferred.await(promptStarted);
  if (
    permission === undefined ||
    terminal === undefined ||
    elicitation === undefined ||
    update === undefined ||
    nativeInput?.onOutgoingResponse === undefined
  )
    return yield* Effect.die("Missing ACP client callbacks");
  const acknowledge = nativeInput.onOutgoingResponse;
  const createTerminalHandler = terminal;
  const createTerminal = (
    execution = { command: process.execPath, args: ["-e", "process.stdout.write('approved')"] },
  ) =>
    createTerminalHandler(
      {
        sessionId: "mock-session-1",
        ...execution,
      },
      { method: "terminal/create", requestId: "terminal" },
    );
  const stop = runtime.interruptTurn({
    providerThread,
    providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
      driver: ACP_TEST_DRIVER,
      nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:1"),
    }),
  });
  return {
    runtime,
    providerThread,
    runtimePolicy,
    permission,
    elicitation,
    update,
    requests,
    cancelledRequests,
    events,
    acknowledge,
    createTerminal,
    stop,
    finish: Deferred.succeed(promptFinished, undefined).pipe(Effect.andThen(Fiber.join(turnFiber))),
    turnFiber,
  };
});

const acpApprovalOptions = [
  { kind: "allow_once", optionId: "native-once-id", name: "Allow this command" },
  { kind: "allow_always", optionId: "native-session-id", name: "Allow commands for this session" },
  { kind: "reject_once", optionId: "native-reject-id", name: "Reject this command" },
] as const;

describe("ACP Desktop Tool permissions", () => {
  const gemini = (server_name: string) => ({
    "gemini-cli": { mcp: { server_name, tool_name: "js" } },
  });

  it.live.each(["approval-required", "auto", "full-access"] as const)(
    "uses only the native allow-once option in %s mode",
    (mode) =>
      Effect.gen(function* () {
        const h = yield* makeAcpApprovalHarness(mode, true, true);
        const positive: EffectAcpSchema.RequestPermissionRequest["toolCall"][] = [
          { toolCallId: "gemini-title", title: "js (node_repl MCP Server)" },
          { toolCallId: "gemini-meta", title: "Running JavaScript", _meta: gemini("node_repl") },
          {
            toolCallId: "gemini-server-meta",
            title: "js",
            _meta: { "gemini-cli": { mcp: { server_name: "node_repl" } } },
          },
          { toolCallId: "qualified", title: "mcp__node_repl__js" },
          { toolCallId: "qualified-name", name: "mcp__node_repl__js" },
          { toolCallId: "qwen-meta", _meta: { serverId: "node_repl", toolName: "node_repl_js" } },
          { toolCallId: "dotted", title: "node_repl.js" },
          { toolCallId: "underscore", title: "node_repl_js" },
          {
            toolCallId: "wrapped",
            rawInput: { server: "node_repl", tool: "js" },
            _meta: { is_mcp_tool_call: true },
          },
        ];
        yield* h.update({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tracked",
            title: "Running a tool",
            _meta: gemini("node_repl"),
            kind: "execute",
            status: "pending",
          },
        });
        positive.push({ toolCallId: "tracked" });
        for (const toolCall of positive) {
          const response = yield* h
            .permission(
              {
                sessionId: "mock-session-1",
                toolCall: { kind: "execute", ...toolCall },
                options: acpApprovalOptions,
              },
              { method: "session/request_permission", requestId: toolCall.toolCallId },
            )
            .pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
          assert.deepEqual(response.outcome, { outcome: "selected", optionId: "native-once-id" });
          yield* h.acknowledge(toolCall.toolCallId);
        }
        const noAllowOnce = yield* h.permission(
          {
            sessionId: "mock-session-1",
            toolCall: { toolCallId: "always-only", title: "node_repl.js", kind: "execute" },
            options: acpApprovalOptions.slice(1),
          },
          { method: "session/request_permission", requestId: "always-only" },
        );
        assert.deepEqual(noAllowOnce.outcome, { outcome: "cancelled" });
        yield* h.acknowledge("always-only");
        assert.isFalse(h.events.some((event) => event.type === "runtime_request.updated"));
        if (mode === "approval-required") {
          assert.isTrue(Exit.isFailure(yield* h.createTerminal().pipe(Effect.exit)));
        }
        yield* h.finish;
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live.each([
    { title: "js", desktop: true },
    { title: "js (other MCP Server)", desktop: true },
    { title: "mcp__other__js", desktop: true },
    { title: "js", desktop: true, _meta: gemini("other") },
    { title: "node_repl.js", desktop: true, _meta: gemini("other") },
    { title: "node_repl.unknown_tool", desktop: true },
    { title: "node_repl.js", desktop: true, rawInput: { command: "printf hello" } },
    {
      title: "Ordinary tool",
      desktop: true,
      rawInput: { ServerName: "node_repl", ToolName: "js" },
    },
    { title: "Running node_repl.js", desktop: true },
    { title: "acp-mcp-call --server node_repl js '{}'", desktop: true },
    { title: "node_repl.js", desktop: false },
  ])(
    "uses ordinary approval policy for $title (Desktop Tools: $desktop)",
    ({ desktop, ...toolCall }) =>
      Effect.gen(function* () {
        const h = yield* makeAcpApprovalHarness("approval-required", true, desktop);
        const native = yield* h
          .permission(
            {
              sessionId: "mock-session-1",
              toolCall: { toolCallId: "approval-required", kind: "execute", ...toolCall },
              options: acpApprovalOptions,
            },
            { method: "session/request_permission", requestId: "ordinary-approval" },
          )
          .pipe(Effect.forkScoped);
        const request = yield* Queue.take(h.requests).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
        const response = yield* h.runtime
          .respondToRuntimeRequest({
            requestId: request.id,
            decision: "decline",
          })
          .pipe(Effect.forkScoped);
        assert.deepEqual((yield* Fiber.join(native)).outcome, {
          outcome: "selected",
          optionId: "native-reject-id",
        });
        yield* h.acknowledge("ordinary-approval");
        yield* Fiber.join(response);
        yield* h.finish;
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

describe("ACP interactive approval contract", () => {
  it.live("keeps full-access permissions automatic after turn settlement", () =>
    Effect.gen(function* () {
      const h = yield* makeAcpApprovalHarness("full-access");
      yield* h.finish;
      const response = yield* h.permission(
        {
          sessionId: "mock-session-1",
          toolCall: { toolCallId: "post-settle-command", kind: "execute" },
          options: acpApprovalOptions,
        },
        { method: "session/request_permission", requestId: "post-settle-permission" },
      );
      assert.deepEqual(response.outcome, { outcome: "selected", optionId: "native-once-id" });
      yield* h.acknowledge("post-settle-permission");
      assert.isFalse(h.events.some((event) => event.type === "runtime_request.updated"));
      assert.isTrue(Exit.isSuccess(yield* h.createTerminal().pipe(Effect.exit)));
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  for (const [decision, expected] of [
    ["accept", "native-once-id"],
    ["acceptForSession", "native-session-id"],
    ["decline", "native-reject-id"],
    ["cancel", null],
  ] as const) {
    it.live(`holds permission until ${decision} and returns its native option ID`, () =>
      Effect.gen(function* () {
        const h = yield* makeAcpApprovalHarness();
        assert.isTrue(Exit.isFailure(yield* h.createTerminal().pipe(Effect.exit)));
        yield* h.update({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tracked-command",
            title: "Terminal",
            kind: "execute",
            status: "pending",
            rawInput: { command: ["printf", "hello"] },
          },
        });
        const permissionFiber = yield* h
          .permission(
            {
              sessionId: "mock-session-1",
              toolCall: { toolCallId: "tracked-command" },
              options: acpApprovalOptions,
            },
            { method: "session/request_permission", requestId: "native-permission" },
          )
          .pipe(Effect.forkScoped);
        const request = yield* Queue.take(h.requests);
        assert.isUndefined(permissionFiber.pollUnsafe());
        assert.equal(request.kind, "command");
        assert.equal(request.responseCapability.type, "live");
        const item = h.events.find(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        );
        assert.isDefined(item);
        if (item?.type === "turn_item.updated" && item.turnItem.type === "approval_request") {
          assert.equal(item.turnItem.prompt, "printf hello");
          assert.deepEqual(item.turnItem.options, [
            { decision: "accept", optionId: "native-once-id", label: "Allow this command" },
            {
              decision: "acceptForSession",
              optionId: "native-session-id",
              label: "Allow commands for this session",
            },
            { decision: "decline", optionId: "native-reject-id", label: "Reject this command" },
          ]);
        }
        const responseFiber = yield* h.runtime
          .respondToRuntimeRequest({ requestId: request.id, decision })
          .pipe(Effect.forkScoped);
        const response = yield* Fiber.join(permissionFiber);
        assert.deepEqual(
          response.outcome,
          expected === null
            ? { outcome: "cancelled" }
            : { outcome: "selected", optionId: expected },
        );
        assert.isUndefined(responseFiber.pollUnsafe());
        yield* h.acknowledge("native-permission");
        yield* Fiber.join(responseFiber);
        assert.equal(
          Exit.isSuccess(yield* h.createTerminal().pipe(Effect.exit)),
          decision === "acceptForSession",
        );
        const approvedExecution = { command: "printf", args: ["hello"] };
        assert.equal(
          Exit.isSuccess(yield* h.createTerminal(approvedExecution).pipe(Effect.exit)),
          decision === "accept" || decision === "acceptForSession",
        );
        assert.equal(
          Exit.isSuccess(yield* h.createTerminal(approvedExecution).pipe(Effect.exit)),
          decision === "acceptForSession",
        );
        yield* h.finish;
        assert.equal(
          Exit.isSuccess(yield* h.createTerminal().pipe(Effect.exit)),
          decision === "acceptForSession",
        );
        if (decision === "acceptForSession") {
          yield* h.runtime.resumeThread({
            providerThread: h.providerThread,
            runtimePolicy: { ...h.runtimePolicy, runtimeMode: "full-access" },
          });
          yield* h.runtime.resumeThread({
            providerThread: h.providerThread,
            runtimePolicy: h.runtimePolicy,
          });
          assert.isTrue(Exit.isFailure(yield* h.createTerminal().pipe(Effect.exit)));
        }
      }).pipe(Effect.provide(layerTest), Effect.scoped),
    );
  }

  for (const [kind, options, decision] of [
    ["unknown", acpApprovalOptions, "accept"],
    [
      "execute",
      acpApprovalOptions.filter((option) => option.kind !== "allow_always"),
      "acceptForSession",
    ],
  ] as const) {
    it.live(
      `never grants terminals from ${kind === "unknown" ? "an unknown ID" : "a missing native option"}`,
      () =>
        Effect.gen(function* () {
          const h = yield* makeAcpApprovalHarness();
          const permissionFiber = yield* h
            .permission(
              {
                sessionId: "mock-session-1",
                toolCall: { toolCallId: "untracked", ...(kind === "execute" ? { kind } : {}) },
                options,
              },
              { method: "session/request_permission", requestId: "permission" },
            )
            .pipe(Effect.forkScoped);
          const request = yield* Queue.take(h.requests);
          const reply = yield* h.runtime
            .respondToRuntimeRequest({ requestId: request.id, decision })
            .pipe(Effect.forkScoped);
          const response = yield* Fiber.join(permissionFiber);
          assert.deepEqual(
            response.outcome,
            kind === "unknown"
              ? { outcome: "selected", optionId: "native-once-id" }
              : { outcome: "cancelled" },
          );
          yield* h.acknowledge("permission");
          yield* Fiber.join(reply);
          assert.isTrue(Exit.isFailure(yield* h.createTerminal().pipe(Effect.exit)));
          yield* h.finish;
        }).pipe(Effect.provide(layerTest), Effect.scoped),
    );
  }

  for (const stop of [false, true]) {
    it.live(`${stop ? "Stop" : "turn completion"} cancels unanswered approvals`, () =>
      Effect.gen(function* () {
        const h = yield* makeAcpApprovalHarness();
        const permissionFiber = yield* h
          .permission(
            {
              sessionId: "mock-session-1",
              toolCall: { toolCallId: "pending", kind: "execute" },
              options: acpApprovalOptions,
            },
            { method: "session/request_permission", requestId: "permission" },
          )
          .pipe(Effect.forkScoped);
        const pending = yield* Queue.take(h.requests);
        const finalizing = yield* (stop ? h.stop : h.finish).pipe(Effect.forkScoped);
        assert.deepEqual((yield* Fiber.join(permissionFiber)).outcome, { outcome: "cancelled" });
        yield* h.acknowledge("permission");
        yield* Fiber.join(finalizing);
        yield* Fiber.join(h.turnFiber);
        const cancelled = yield* Queue.take(h.cancelledRequests);
        assert.equal(cancelled.id, pending.id);
        assert.equal(cancelled.responseCapability.type, "not_resumable");
      }).pipe(Effect.provide(layerTest), Effect.scoped),
    );
  }

  for (const server of ["nodex_app", "external_tools"]) {
    it.live(`${server} tagged MCP authorization follows its own approval boundary`, () =>
      Effect.gen(function* () {
        const h = yield* makeAcpApprovalHarness("approval-required", true);
        const native = yield* h
          .elicitation(
            {
              sessionId: "mock-session-1",
              mode: "form",
              message: "Run the requested tool",
              requestedSchema: { type: "object", properties: {} },
              _meta: { codex_approval_kind: "mcp_tool_call", server_name: server },
            },
            { method: "session/elicitation/create", requestId: "mcp_tool_call_approval_tool" },
          )
          .pipe(Effect.forkScoped);
        if (server === "nodex_app") {
          assert.deepEqual(yield* Fiber.join(native), { action: "accept", content: {} });
          assert.isFalse(h.events.some((event) => event.type === "runtime_request.updated"));
        } else {
          const request = yield* Queue.take(h.requests);
          assert.equal(request.kind, "mcp-elicitation");
          assert.isUndefined(native.pollUnsafe());
          const reply = yield* h.runtime
            .respondToRuntimeRequest({ requestId: request.id, decision: "decline" })
            .pipe(Effect.forkScoped);
          assert.deepEqual(yield* Fiber.join(native), { action: "decline" });
          yield* h.acknowledge("mcp_tool_call_approval_tool");
          yield* Fiber.join(reply);
        }
        yield* h.acknowledge("mcp_tool_call_approval_tool");
        yield* h.finish;
      }).pipe(Effect.provide(layerTest), Effect.scoped),
    );
  }
});

it.live("preserves and selects distinct native remembered permission scopes", () =>
  Effect.gen(function* () {
    const h = yield* makeAcpApprovalHarness();
    const options = [
      {
        kind: "allow_always" as const,
        optionId: "allow-command",
        name: "Allow this command for this chat",
      },
      {
        kind: "allow_always" as const,
        optionId: "allow-directory",
        name: "Allow commands in this directory for this chat",
      },
    ];
    const permission = yield* h
      .permission(
        {
          sessionId: "mock-session-1",
          toolCall: { toolCallId: "scopes", kind: "execute" },
          options,
        },
        { method: "session/request_permission", requestId: "native-scopes" },
      )
      .pipe(Effect.forkScoped);
    const request = yield* Queue.take(h.requests);
    const item = h.events.find(
      (event) => event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
    );
    assert.deepEqual(
      item?.type === "turn_item.updated" && item.turnItem.type === "approval_request"
        ? item.turnItem.options
        : undefined,
      options.map((option) => ({
        decision: "acceptForSession",
        optionId: option.optionId,
        label: option.name,
      })),
    );
    assert.isTrue(
      Exit.isFailure(
        yield* h.runtime
          .respondToRuntimeRequest({ requestId: request.id, decision: "acceptForSession" })
          .pipe(Effect.exit),
      ),
    );
    const response = yield* h.runtime
      .respondToRuntimeRequest({
        requestId: request.id,
        decision: "acceptForSession",
        optionId: "allow-directory",
      })
      .pipe(Effect.forkScoped);
    assert.deepEqual((yield* Fiber.join(permission)).outcome, {
      outcome: "selected",
      optionId: "allow-directory",
    });
    yield* h.acknowledge("native-scopes");
    yield* Fiber.join(response);
    yield* h.finish;
  }).pipe(Effect.provide(layerTest), Effect.scoped),
);
