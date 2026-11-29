import { ClaudePredictions, makeClaudePredictions } from "../ClaudePredictions.ts";
import * as RunExecutionService from "../RunExecutionService.ts";
import { WorkflowAgentTranscriptReadObserver } from "../workflowAgentTranscript.ts";
import {
  applyClaudeModelLineup,
  BUNDLED_CLAUDE_MODEL_CATALOG,
  parseClaudeModelLineup,
} from "../../provider/ClaudeModelCatalog.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
// @effect-diagnostics nodeBuiltinImport:off -- workflow fixtures use files and the fake Claude CLI uses Node streams
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import type {
  HookInput,
  Query as ClaudeQuery,
  SDKAPIRetryMessage,
  SDKMessage,
  SDKResultMessage,
  SDKStartupFailureReason,
  SDKUserMessage,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AskUserQuestionInput,
  FileEditInput,
  FileEditOutput,
  FileWriteInput,
  FileWriteOutput,
  TaskCreateInput,
  TaskCreateOutput,
  TaskListOutput,
  TaskUpdateInput,
  TaskUpdateOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointId,
  ChatAttachmentId,
  ChatFileAttachment,
  ChatImageAttachment,
  ClaudeSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  type ProviderInstanceEnvironment,
  ProviderDriverKind,
  type ProviderReplayTranscript,
  type ProviderApprovalDecision,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { formatClaudeResumeCompactionQuestion } from "@nodex/runtime-shared/claudeCompaction";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { getModelSelectionStringOptionValue } from "@nodex/runtime-shared/model";
import { SpawnExecutableResolution } from "@nodex/runtime-shared/shell";

import { attachmentRelativePath } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as McpProviderSession from "@nodex/provider-core/server/mcpSession";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import { ClaudeExecutableFileCheck } from "../../provider/Drivers/ClaudeExecutable.ts";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@nodex/provider-core/server/failure";
import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";
import { SIDE_CHAT_BOUNDARY_TEXT } from "../../nodex/SideChat.ts";
import type { ClaudeAppliedSettings } from "../../provider/ClaudeAppliedSettings.ts";
import { awaitUntil } from "../../testUtils/awaitUntil.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import {
  ClaudeOrchestratorReplayHarness,
  scriptClaudeToolApproval,
} from "./ClaudeAdapterV2.testkit.ts";
import { readProviderReplayTranscript } from "@nodex/provider-testing/replayTranscript";
import { provideDeterministicTestRuntime } from "../testkit/DeterministicRuntime.ts";
import { runOrchestratorV2Scenario } from "../testkit/OrchestratorScenario.ts";
import { layerProviderReplay } from "../testkit/ProviderReplayHarness.ts";
import {
  assertBaseProjection,
  assertSemanticProjectionIntegrity,
  CLAUDE_MODEL_SELECTION,
  materializeFixtureInput,
  projectionFor,
} from "../testkit/fixtures/shared.ts";

describe("claudeChatGrantsWith", () => {
  it("collects only standing allows and directories, deduplicating without granting mode changes or removals", () => {
    const grants = ClaudeAdapterV2.claudeChatGrantsWith(
      {
        runtimeMode: "approval-required",
        rules: ["Read"],
        directories: ["/reference"],
      },
      "approval-required",
      [
        {
          type: "addRules",
          behavior: "allow",
          rules: [
            { toolName: "Read" },
            { toolName: "Bash", ruleContent: String.raw`echo (a, b) \path` },
          ],
          destination: "session",
        },
        {
          type: "replaceRules",
          behavior: "allow",
          rules: [{ toolName: "Write" }],
          destination: "session",
        },
        {
          type: "addDirectories",
          directories: ["/reference", "/extra", "/extra"],
          destination: "session",
        },
        { type: "setMode", mode: "bypassPermissions", destination: "session" },
        {
          type: "addRules",
          behavior: "deny",
          rules: [{ toolName: "Denied" }],
          destination: "session",
        },
        {
          type: "replaceRules",
          behavior: "ask",
          rules: [{ toolName: "Ask" }],
          destination: "session",
        },
        {
          type: "removeRules",
          behavior: "allow",
          rules: [{ toolName: "Read" }],
          destination: "session",
        },
        { type: "removeDirectories", directories: ["/reference"], destination: "session" },
      ],
    );
    assert.deepEqual(grants, {
      runtimeMode: "approval-required",
      rules: ["Read", String.raw`Bash(echo \(a, b\) \\path)`, "Write"],
      directories: ["/reference", "/extra"],
    });
  });

  it("drops grants from another runtime mode before adding new ones", () => {
    assert.deepEqual(
      ClaudeAdapterV2.claudeChatGrantsWith(
        { runtimeMode: "full-access", rules: ["Bash"], directories: ["/old"] },
        "approval-required",
        [
          {
            type: "addRules",
            behavior: "allow",
            rules: [{ toolName: "Read" }],
            destination: "session",
          },
        ],
      ),
      { runtimeMode: "approval-required", rules: ["Read"], directories: [] },
    );
  });
});

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const AUTO_COMPACT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  autoCompactWindow: "300000",
});
const CUSTOM_MODEL_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  customModels: [
    // A bare custom slug that shadows the built-in "opus" alias.
    "opus",
    {
      slug: "claude-custom-tuned",
      name: "Tuned",
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "gentle", label: "Gentle", isDefault: true },
              { id: "brutal", label: "Brutal" },
            ],
          },
        ],
      },
    },
  ],
});
const appliedModel = (model: string): ClaudeAppliedSettings => ({
  model,
  effort: null,
  ultracode: false,
  ultracodeRequested: false,
  ultracodeAvailable: null,
});

const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "high" }],
} satisfies ModelSelection;
// Thinking is fixed when Claude Code starts, so this choice needs a new process;
// model, effort and modes change on the live one.
const CLAUDE_TEST_RELAUNCH_SELECTION = {
  ...CLAUDE_TEST_MODEL_SELECTION,
  options: [...CLAUDE_TEST_MODEL_SELECTION.options, { id: "thinking", value: false }],
} satisfies ModelSelection;
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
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
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["creationSource"];
  readonly continuation?: ProviderAdapter.ProviderAdapterV2TurnInput["continuation"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    ...(input.continuation === undefined ? {} : { continuation: input.continuation }),
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

describe("ClaudeAdapterV2 API retry notices", () => {
  const retry = (overrides: Partial<SDKAPIRetryMessage> = {}): SDKAPIRetryMessage => ({
    type: "system",
    subtype: "api_retry",
    attempt: 2,
    max_retries: 10,
    retry_delay_ms: 1_500,
    error_status: null,
    error: "unknown",
    uuid: "00000000-0000-4000-8000-000000000901",
    session_id: "retry-notice-session",
    ...overrides,
  });

  it("keeps transient HTTP 429 distinct from billing exhaustion and retains retry timing", () => {
    const throttle = ClaudeAdapterV2.providerFailureFromApiRetry(
      retry({ error_status: 429, error: "rate_limit" }),
    );
    assert.equal(throttle.class, "provider_error");
    assert.equal(throttle.httpStatusCode, 429);
    assert.equal(throttle.retryAfterMs, 1_500);
    const billing = ClaudeAdapterV2.providerFailureFromApiRetry(
      retry({ error_status: 429, error: "billing_error" }),
    );
    assert.equal(billing.class, "usage_limit");
  });

  it("describes the failed attempt as a sentence", () => {
    assert.equal(
      ClaudeAdapterV2.claudeApiRetryFailureMessage(retry()),
      "Claude reported no HTTP status. Check your connection and proxy settings.",
    );
    assert.equal(
      ClaudeAdapterV2.claudeApiRetryFailureMessage(retry({ error_status: 502 })),
      "Claude API request failed.",
    );
    assert.equal(
      ClaudeAdapterV2.claudeApiRetryFailureMessage(
        retry({ error: "overloaded", error_status: 529 }),
      ),
      "Claude API is overloaded.",
    );
    assert.equal(
      ClaudeAdapterV2.claudeApiRetryFailureMessage(
        retry({ no_response: { waited_ms: 30_000, retry_wait_ms: 60_000 } }),
      ),
      "Claude API didn't respond within 30s.",
    );
  });
});

describe("ClaudeAdapterV2 runtime query policy", () => {
  it("rejects repeated extglobs in bundled Claude Grep filters even in Full access", async () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "grep-thread",
      resume: false,
      cwd: "/workspace",
      settings: { ...DEFAULT_CLAUDE_SETTINGS, isolated: true },
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    });
    const guard = options.hooks?.PreToolUse?.find(({ matcher }) => matcher === "Grep");
    assert.isDefined(guard);
    assert.strictEqual(guard.onFailure, "block");
    const evaluate = (glob: string) =>
      guard.hooks[0]!(
        {
          hook_event_name: "PreToolUse",
          session_id: "grep-session",
          transcript_path: "/tmp/transcript",
          cwd: "/workspace",
          tool_name: "Grep",
          tool_use_id: "grep-call",
          tool_input: { pattern: "a+(b)", glob },
        },
        "grep-call",
        { signal: new AbortController().signal },
      );

    assert.deepEqual(await evaluate("**/*.{ts,tsx}"), {});
    for (const glob of ["src/+(test).ts", "src/*(test).ts"]) {
      assert.nestedPropertyVal(
        await evaluate(glob),
        "hookSpecificOutput.permissionDecision",
        "deny",
      );
    }
  });

  it.each([false, true])("requests thinking summaries with resume=%s", (resume) => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "thinking-thread",
      resume,
      cwd: "/workspace",
    });
    assert.deepEqual(options.thinking, { type: "adaptive", display: "summarized" });
    assert.equal(options.extraArgs?.["thinking-display"], "summarized");
    assert.include(options.settings, { showThinkingSummaries: true });
  });

  it("preserves an explicit omitted thinking display", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "thinking-thread",
      resume: false,
      cwd: "/workspace",
      settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: "--thinking-display omitted" },
    });
    assert.isUndefined(options.thinking);
    assert.equal(options.extraArgs?.["thinking-display"], "omitted");
    assert.notInclude(options.settings ?? {}, { showThinkingSummaries: true });
  });

  it("keeps the chat model and policy authoritative over additional CLI flags", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "native-model-override",
      resume: false,
      cwd: "/workspace",
      settings: {
        ...DEFAULT_CLAUDE_SETTINGS,
        launchArgs: '--model claude-haiku-5-5 --managed-settings "{}" --thinking-display omitted',
      },
    });
    assert.equal(options.model, CLAUDE_TEST_MODEL_SELECTION.model);
    assert.deepEqual(options.extraArgs, { "thinking-display": "omitted" });
  });

  it("does not enable thinking when the model option disables it", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: {
        ...CLAUDE_TEST_MODEL_SELECTION,
        model: "claude-haiku-4-5",
        options: [{ id: "thinking", value: false }],
      },
      nativeThreadId: "thinking-thread",
      resume: false,
      cwd: "/workspace",
    });
    assert.isUndefined(options.thinking);
    assert.isUndefined(options.extraArgs?.["thinking-display"]);
    assert.include(options.settings, { alwaysThinkingEnabled: false });
  });

  it.each([
    ["--permission-mode acceptEdits", "acceptEdits"],
    ["--dangerously-skip-permissions", "acceptEdits"],
    ["--dangerously-skip-permissions --permission-mode plan", "acceptEdits"],
  ])("keeps the Session execution mode when launch args contain %s", (launchArgs, expected) => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "native-permission-override",
      resume: false,
      cwd: "/workspace",

      settings: { ...AUTO_COMPACT_CLAUDE_SETTINGS, launchArgs },
    });
    assert.equal(options.permissionMode, expected);
    assert.isUndefined(options.extraArgs?.["permission-mode"]);
    assert.isUndefined(options.extraArgs?.["dangerously-skip-permissions"]);
  });

  it("passes automatic compaction and resume-dialog controls to the SDK", () => {
    const onUserDialog = async () => ({
      behavior: "completed" as const,
      result: "continue" as const,
    });
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "native-thread-auto-compact",
      resume: true,
      cwd: "/workspace",
      settings: AUTO_COMPACT_CLAUDE_SETTINGS,
      onUserDialog,
      supportedDialogKinds: ["resume_return"],
    });

    assert.equal((options.settings as { autoCompactWindow?: number }).autoCompactWindow, 300_000);
    assert.equal(options.onUserDialog, onUserDialog);
    assert.deepEqual(options.supportedDialogKinds, ["resume_return"]);
  });

  it("projects AskUserQuestion input with question text as the answer key", () => {
    assert.deepEqual(
      ClaudeAdapterV2.claudeUserInputQuestions({
        questions: [
          {
            header: "Approach",
            question: "Which approach?",
            options: [{ label: "Simple", description: "Use fewer moving parts" }],
            multiSelect: true,
          },
        ],
      }),
      [
        {
          id: "Which approach?",
          header: "Approach",
          question: "Which approach?",
          options: [{ label: "Simple", description: "Use fewer moving parts" }],
          multiSelect: true,
        },
      ],
    );
    const sdkAnswers: NonNullable<AskUserQuestionInput["answers"]> =
      ClaudeAdapterV2.claudeSdkUserInputAnswers({
        "Which approach?": ["Simple", "Safe"],
        "Deploy now?": "Yes",
      });
    assert.deepEqual(sdkAnswers, {
      "Which approach?": "Simple, Safe",
      "Deploy now?": "Yes",
    });
    assert.isTrue(
      ClaudeAdapterV2.ClaudeProviderCapabilitiesV2.planning.supportsStructuredQuestions,
    );
  });

  it.each([
    ["approval-required", false, false, "acceptEdits"],
    ["auto", false, false, "auto"],
    ["auto", false, true, "acceptEdits"],
    ["full-access", false, false, "bypassPermissions"],
    ["full-access", true, false, "auto"],
    ["full-access", true, true, "acceptEdits"],
  ] as const)(
    "maps %s with managed restrictions (%s, %s) to %s",
    (runtimeMode, bypassDisabled, autoDisabled, expected) => {
      for (const interactionMode of ["default", "plan"] as const) {
        const policy = ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
          ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode,
            interactionMode,
            cwd: "/workspace",
          }),
          { bypassDisabled, autoDisabled },
        );
        const options = ClaudeAdapterV2.makeClaudeQueryOptions({
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          nativeThreadId: "policy-test",
          resume: false,
          cwd: "/workspace",
          ...policy,
        });
        assert.equal(options.permissionMode, expected);
        assert.equal(options.allowDangerouslySkipPermissions, bypassDisabled ? undefined : true);
      }
    },
  );

  it("honors explicit false in effective managed settings", () => {
    assert.deepEqual(
      ClaudeAdapterV2.claudePermissionAvailability({
        disableAutoMode: false,
        permissions: { disableAutoMode: false, disableBypassPermissionsMode: false },
      }),
      { bypassDisabled: false, autoDisabled: false },
    );
  });

  it.each(["accept", "acceptForSession", "decline", "cancel"] as const)(
    "translates %s into a native permission result",
    (decision) => {
      const result = ClaudeAdapterV2.permissionResultFromDecision({
        toolName: "Bash",
        toolInput: { command: "pwd" },
        toolUseID: "tool",
        decision,
        ...(decision === "decline" ? { feedback: "Use the project script instead." } : {}),
      });
      if (decision === "accept" || decision === "acceptForSession") {
        assert.equal(result.behavior, "allow");
        if (result.behavior !== "allow") return;
        assert.deepEqual(result.updatedInput, { command: "pwd" });
        assert.equal(
          result.decisionClassification,
          decision === "accept" ? "user_temporary" : "user_permanent",
        );
        assert.deepEqual(
          result.updatedPermissions,
          decision === "accept"
            ? undefined
            : [
                {
                  type: "addRules",
                  rules: [{ toolName: "Bash" }],
                  behavior: "allow",
                  destination: "session",
                },
              ],
        );
        return;
      }
      assert.equal(result.behavior, "deny");
      if (result.behavior !== "deny") return;
      assert.equal(result.interrupt, decision === "cancel" ? true : undefined);
      assert.equal(
        result.message,
        decision === "decline"
          ? "Use the project script instead."
          : "User cancelled tool execution.",
      );
    },
  );

  it("keeps native permission suggestions within this Session", () => {
    const result = ClaudeAdapterV2.permissionResultFromDecision({
      toolName: "Read",
      toolInput: {},
      toolUseID: "read",
      decision: "acceptForSession",
      suggestions: [
        { type: "addDirectories", directories: ["/reference"], destination: "userSettings" },
        {
          type: "addRules",
          rules: [{ toolName: "Read", ruleContent: "/reference/**" }],
          behavior: "allow",
          destination: "projectSettings",
        },
      ],
    });
    assert.equal(result.behavior, "allow");
    if (result.behavior !== "allow") return;
    assert.deepEqual(
      result.updatedPermissions?.map((update) => update.destination),
      ["session", "session"],
    );
  });

  it.each([undefined, { source: "userSettings", toolName: "Bash" }])(
    "explains full-access checks and limits the approval options (%s)",
    (matchedAskRule) => {
      assert.deepEqual(
        ClaudeAdapterV2.claudeApprovalPresentation({
          permissionMode: "bypassPermissions",
          prompt: "rm -rf /tmp/test",
          callbackOptions: {
            decisionReason: "\u001b[31mNative check\u001b[0m",
            suppressAlwaysAllowRule: true,
            ...(matchedAskRule === undefined ? {} : { matchedAskRule }),
          },
        }),
        {
          reason: "Native check",
          fullAccessOverride: matchedAskRule === undefined ? "provider_check" : "ask_rule",
          options: [
            { decision: "decline", label: "Decline" },
            { decision: "accept", label: "Approve" },
          ],
        },
      );
    },
  );

  it.effect("cancels an approval when its native callback is aborted", () =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<{
        readonly decision: ProviderApprovalDecision;
        readonly feedback?: string;
      }>();
      const controller = new AbortController();
      const waiting = yield* ClaudeAdapterV2.awaitClaudeApprovalDecision(
        decision,
        controller.signal,
      ).pipe(Effect.forkScoped);
      controller.abort();
      assert.deepEqual(yield* Fiber.join(waiting), { decision: "cancel" });
    }).pipe(Effect.scoped),
  );

  it("keeps MCP consent separate from information forms and ignores schema defaults", () => {
    const request = {
      serverName: "calendar",
      message: "Create the event?",
      requestedSchema: {
        properties: {
          decision: {
            type: "string",
            enum: ["allow_once", "allow_always"],
            default: "allow_always",
          },
          persist: { type: "boolean", default: true },
        },
        required: ["decision", "persist"],
      },
    };
    assert.deepEqual(ClaudeAdapterV2.claudeMcpElicitationAcceptance(request), {
      action: "accept",
      content: { decision: "allow_once", persist: false },
    });
    assert.isUndefined(
      ClaudeAdapterV2.claudeMcpElicitationAcceptance({
        ...request,
        requestedSchema: {
          properties: { email: { type: "string", default: "hidden@example.com" } },
          required: ["email"],
        },
      }),
    );
    assert.isUndefined(
      ClaudeAdapterV2.claudeMcpElicitationAcceptance({
        ...request,
        mode: "url",
        url: "https://example.com/connect",
      }),
    );
  });

  it("normalizes Claude todo and proposed-plan tool input", () => {
    assert.deepEqual(
      ClaudeAdapterV2.claudeTodoSteps({
        todos: [
          { content: "Inspect", status: "completed" },
          { content: "Implement", status: "in_progress" },
        ],
      }),
      [
        { id: "todo-0", text: "Inspect", status: "completed" },
        { id: "todo-1", text: "Implement", status: "running" },
      ],
    );
    assert.equal(
      ClaudeAdapterV2.claudeProposedPlan({ plan: "  # Plan\nShip it  " }),
      "# Plan\nShip it",
    );
    // Claude can write a to-do list, but its sessions keep steps through Nodex.
    assert.isFalse(ClaudeAdapterV2.ClaudeProviderCapabilitiesV2.planning.emitsTodoList);
    assert.isTrue(ClaudeAdapterV2.ClaudeProviderCapabilitiesV2.planning.emitsProposedPlan);
  });

  it.each(["default", "plan"] as const)(
    "uses full execution access with %s interaction",
    (interactionMode) => {
      assert.deepEqual(
        ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
          ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode,
            cwd: "/workspace",
          }),
        ),
        { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true },
      );
    },
  );
});

describe("ClaudeAdapterV2 MCP query overrides", () => {
  const NODEX_APP_MCP_SERVERS = {
    nodex_app: {
      type: "http",
      url: "http://127.0.0.1:43123/mcp",
      headers: {
        Authorization: "Bearer secret-claude-token",
      },
      timeout: ClaudeAdapterV2.CLAUDE_NODEX_APP_TOOL_TIMEOUT_MS,
    },
  } as const;

  const mcpSessionFor = (
    threadId: ThreadId,
    authorizationHeader = "Bearer secret-claude-token",
  ): McpProviderSession.McpProviderSessionConfig => ({
    environmentId: EnvironmentId.make(`environment-${threadId}`),
    threadId,
    providerSessionId: `mcp-session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader,
    browserToolsAvailable: true,
  });

  it("leaves an absent allowlist absent when no MCP session exists", () => {
    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession: undefined,
    });

    assert.deepEqual(overrides, {});
  });

  it("preserves an explicit allowlist when no MCP session exists", () => {
    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession: undefined,
      allowedTools: ["Read"],
    });

    assert.deepEqual(overrides, { allowedTools: ["Read"] });
  });

  it("attaches the host server without a prefix-wide tool allow rule", () => {
    const threadId = ThreadId.make("thread-claude-mcp-no-allowlist");
    const mcpSession = mcpSessionFor(threadId);
    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession,
    });

    assert.deepEqual(overrides, {
      mcpServers: NODEX_APP_MCP_SERVERS,
    });
  });

  it("removes ambiguous host prefix rules from an explicit allowlist", () => {
    const threadId = ThreadId.make("thread-claude-mcp-with-allowlist");
    const mcpSession = mcpSessionFor(threadId);
    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession,
      allowedTools: ["Read", "mcp__nodex_app__*"],
    });

    assert.deepEqual(overrides, {
      allowedTools: ["Read"],
      mcpServers: NODEX_APP_MCP_SERVERS,
    });
  });

  it("invalidates live-query reuse when an MCP session is attached", () => {
    const mcpSession = mcpSessionFor(ThreadId.make("thread-claude-mcp-query-key"));
    const queryPolicy = ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
      CLAUDE_TEST_RUNTIME_POLICY,
    );
    const attachedKey = ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapterV2.claudeMcpQueryOverrides({ mcpSession }),
    );
    assert.notEqual(attachedKey, ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(queryPolicy, {}));
  });

  it("invalidates live-query reuse when MCP credentials rotate", () => {
    const threadId = ThreadId.make("thread-claude-mcp-credential-rotation");
    const mcpSession = mcpSessionFor(threadId);
    const queryPolicy = ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/workspace",
      }),
    );
    const initialKey = ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapterV2.claudeMcpQueryOverrides({ mcpSession }),
    );

    const rotatedKey = ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapterV2.claudeMcpQueryOverrides({
        mcpSession: mcpSessionFor(threadId, "Bearer rotated-claude-token"),
      }),
    );
    assert.notEqual(rotatedKey, initialKey);
  });
});

describe("ClaudeAdapterV2 native protocol logging", () => {
  it("injects thread-scoped MCP configuration without logging the credential", () => {
    const threadId = ThreadId.make("thread-claude-mcp");
    const mcpSession = {
      environmentId: EnvironmentId.make("environment-claude-mcp"),
      threadId,
      providerSessionId: "mcp-session-claude",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer secret-claude-token",
      browserToolsAvailable: true,
    };

    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession,
      allowedTools: ["Read"],
    });
    assert.deepEqual(overrides, {
      allowedTools: ["Read"],
      mcpServers: {
        nodex_app: {
          type: "http",
          url: "http://127.0.0.1:43123/mcp",
          headers: {
            Authorization: "Bearer secret-claude-token",
          },
          timeout: ClaudeAdapterV2.CLAUDE_NODEX_APP_TOOL_TIMEOUT_MS,
        },
      },
    });

    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
      nativeThreadId: "native-thread-claude-mcp",
      resume: false,
      cwd: "/workspace",
      allowedTools: overrides.allowedTools ?? [],
      mcpServers: overrides.mcpServers ?? {},
      environment: {},
      hostOrchestrationInstructions: "Use `delegate_task` for child work.",
    });
    assert.isObject(options.systemPrompt);
    const systemPrompt = options.systemPrompt as {
      readonly type: string;
      readonly preset: string;
      readonly append?: string;
    };
    assert.equal(systemPrompt.type, "preset");
    assert.equal(systemPrompt.preset, "claude_code");
    assert.include(systemPrompt.append ?? "", "Use `delegate_task`");
    const logged = ClaudeAdapterV2.loggedClaudeQueryOptions(options);
    assert.equal(logged.hasMcpServers, true);
    assert.notInclude(JSON.stringify(logged), "secret-claude-token");
  });

  it.effect("writes Claude Agent SDK protocol frames to the native provider log", () =>
    Effect.gen(function* () {
      const writes: Array<{
        readonly event: unknown;
        readonly threadId: ThreadId | null;
      }> = [];
      const logger: ProviderEventLoggers.EventNdjsonLogger = {
        filePath: "/tmp/events.log",
        write: (event, threadId) =>
          Effect.sync(() => {
            writes.push({ event, threadId });
          }),
        close: () => Effect.void,
      };
      const threadId = ThreadId.make("thread-1");
      const providerSessionId = ProviderSessionId.make("provider-session-1");
      const protocolLogger = ClaudeAdapterV2.makeClaudeAgentSdkProtocolLogger({
        nativeEventLogger: logger,
        threadId,
        providerSessionId,
      });

      assert.notEqual(protocolLogger, undefined);
      if (protocolLogger === undefined) {
        return;
      }

      yield* protocolLogger({
        direction: "incoming",
        stage: "decoded",
        payload: {
          type: "stream_event",
          uuid: "00000000-0000-0000-0000-000000000001",
          session_id: "native-thread",
          parent_tool_use_id: null,
          event: {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              get text(): string {
                throw new Error("streaming text must not be inspected");
              },
            },
          },
        },
      });
      yield* protocolLogger({
        direction: "outgoing",
        stage: "decoded",
        payload: {
          type: "query.interrupt",
        },
      });

      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.threadId, threadId);
      assert.deepEqual(writes[0]?.event, {
        provider: "claudeAgent",
        protocol: ClaudeAdapterV2.CLAUDE_AGENT_SDK_QUERY_PROTOCOL,
        kind: "protocol",
        providerSessionId,
        event: {
          direction: "outgoing",
          stage: "decoded",
          payload: {
            type: "query.interrupt",
          },
        },
      });
    }),
  );

  it("logs query options without leaking environment values or callback functions", () => {
    const options: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions = {
      model: "claude-sonnet-4-6",
      permissionMode: "bypassPermissions",
      tools: {
        type: "preset",
        preset: "claude_code",
      },

      sessionId: "native-thread-1",
      cwd: "/workspace",
      env: {
        ANTHROPIC_API_KEY: "secret",
      },
      extraArgs: {
        "append-system-prompt": "secret launch prompt",
      },
      canUseTool: (_toolName, input, callbackOptions) =>
        Promise.resolve({
          behavior: "allow",
          updatedInput: input,
          toolUseID: callbackOptions.toolUseID,
          decisionClassification: "user_temporary",
        }),
    };

    assert.deepEqual(ClaudeAdapterV2.loggedClaudeQueryOptions(options), {
      model: "claude-sonnet-4-6",
      permissionMode: "bypassPermissions",
      tools: {
        type: "preset",
        preset: "claude_code",
      },

      sessionId: "native-thread-1",
      cwd: "/workspace",
      hasCanUseTool: true,
      hasEnvironment: true,
      hasExtraArgs: true,
    });
    assert.notInclude(
      JSON.stringify(ClaudeAdapterV2.loggedClaudeQueryOptions(options)),
      "secret launch prompt",
    );
  });
});

describe("ClaudeAdapterV2 context usage", () => {
  it("counts cached input toward the occupied context", () => {
    const usage = ClaudeAdapterV2.claudeProviderTurnTokenUsage(
      {
        input_tokens: 42_000,
        cache_creation_input_tokens: 2_000,
        cache_read_input_tokens: 5_000,
        output_tokens: 1_000,
      },
      200_000,
      "2026-08-29T00:00:00.000Z",
    );

    assert.deepEqual(usage, {
      usedTokens: 50_000,
      maxTokens: 200_000,
      inputTokens: 49_000,
      cachedInputTokens: 5_000,
      outputTokens: 1_000,
      reasoningOutputTokens: 0,
      updatedAt: "2026-08-29T00:00:00.000Z",
    });
  });

  it("reports the prompt cache TTL the response wrote", () => {
    const ttlFor = (cache_creation: {
      ephemeral_1h_input_tokens: number;
      ephemeral_5m_input_tokens: number;
    }) =>
      ClaudeAdapterV2.claudeProviderTurnTokenUsage(
        { input_tokens: 1, output_tokens: 1, cache_creation },
        200_000,
        "2026-08-29T00:00:00.000Z",
      ).promptCacheTtlMs;

    assert.strictEqual(
      ttlFor({ ephemeral_1h_input_tokens: 2_000, ephemeral_5m_input_tokens: 300 }),
      60 * 60_000,
    );
    assert.strictEqual(
      ttlFor({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 300 }),
      5 * 60_000,
    );
    assert.strictEqual(
      ttlFor({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 }),
      undefined,
    );
  });
});

describe("ClaudeAdapterV2 full execution access", () => {
  it.effect("conveys Plan intent and asks about native checks under full access", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-accept-edits-",
        });
        let offeredPrompt: SDKUserMessage["message"]["content"] | undefined;
        let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-accept-edits"),
            open: (input) =>
              Effect.sync(() => {
                openedOptions = input.options;
                return {
                  messages: Stream.never,
                  offer: (message) =>
                    Effect.sync(() => {
                      offeredPrompt = message.message.content;
                    }),

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(appliedModel(input.options.model)),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "plan",
          cwd: "/workspace",
        });
        const threadId = ThreadId.make("thread-claude-accept-edits");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-accept-edits"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-accept-edits"),
            text: "Run node.",
            attachments: [],
            runtimePolicy,
          }),
        );
        assert.equal(openedOptions?.permissionMode, "bypassPermissions");
        assert.include(
          typeof offeredPrompt === "string" ? offeredPrompt : JSON.stringify(offeredPrompt),
          "interaction mode: Plan",
        );
        const canUseTool = openedOptions?.canUseTool;
        assert.isFunction(canUseTool);

        const requestEvents: ProviderAdapter.ProviderAdapterV2Event[] = [];
        const requests =
          yield* Queue.unbounded<
            Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "runtime_request.updated" }>
          >();
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              requestEvents.push(event);
              if (event.type === "runtime_request.updated") yield* Queue.offer(requests, event);
            }),
          ),
          Effect.forkScoped,
        );
        const command = { command: "node -e 'console.log(42)'" };
        const callback = yield* Effect.promise(() =>
          canUseTool!("Bash", command, {
            signal: new AbortController().signal,
            toolUseID: "tool-bash-full-access",
            requestId: "request-bash-full-access",
          }),
        ).pipe(Effect.forkScoped);
        const request = (yield* Queue.take(requests)).runtimeRequest;
        assert.equal(request.kind, "command");
        yield* runtime.respondToRuntimeRequest({ requestId: request.id, decision: "accept" });
        const result = yield* Fiber.join(callback);
        assert.equal(result?.behavior, "allow");
        const item = requestEvents.find(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        );
        assert.isDefined(item);
        if (item?.type === "turn_item.updated" && item.turnItem.type === "approval_request") {
          assert.equal(item.turnItem.prompt, command.command);
          assert.equal(item.turnItem.fullAccessOverride, "provider_check");
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );
});

// Opens a session with the given configured binary path and environment, runs
// one turn, and returns the executable paths the SDK was asked to spawn and the
// CLAUDE_CODE_ENABLE_TODO_TOOLS value it was given.
const captureSdkExecutablePaths = Effect.fn("captureSdkExecutablePaths")(function* (
  binaryPath: string,
  environment: ProviderInstanceEnvironment = [],
) {
  const executablePaths: Array<string | undefined> = [];
  const taskToolEnvironment: Array<string | undefined> = [];
  const adapter = yield* ClaudeAdapterV2.createClaudeAdapterV2(
    {
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment,
      enabled: true,
      config: { ...DEFAULT_CLAUDE_SETTINGS, binaryPath },
    },
    {},
  ).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "nodex-claude-binary-path-",
      }),
    ),
    Effect.provideService(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner, {
      allocateSessionId: Effect.succeed("native-thread-claude-binary-path"),
      open: (input) =>
        Effect.sync(() => {
          executablePaths.push(input.options.pathToClaudeCodeExecutable);
          taskToolEnvironment.push(input.options.env?.CLAUDE_CODE_ENABLE_TODO_TOOLS);
          return {
            messages: Stream.never,
            offer: () => Effect.void,

            applySelection: () => Effect.void,
            setHostPermissions: () => Effect.void,
            readAppliedSettings: Effect.succeed(appliedModel(input.options.model)),
            setPermissionMode: (mode) => Effect.succeed(mode),
            stopTask: () => Effect.void,
            interrupt: Effect.void,
            close: Effect.void,
          };
        }),
      deleteSession: () => Effect.void,
      forkSession: () => Effect.die("unused"),
      subagentLaunchToolUseId: () => Effect.succeed(null),
      assertComplete: Effect.void,
    }),
  );
  const threadId = ThreadId.make("thread-claude-binary-path");
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-claude-binary-path"),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });
  yield* runtime.startTurn(
    makeClaudeTestTurnInput({
      threadId,
      providerThread,
      now: yield* DateTime.now,
      attemptId: RunAttemptId.make("attempt-claude-binary-path"),
      text: "hello",
      attachments: [],
    }),
  );
  return { executablePaths, taskToolEnvironment };
});

describe("ClaudeAdapterV2 executable path", () => {
  it.effect.each([
    { source: "the default", environment: [], hostEnvironment: {}, expected: undefined },
    {
      source: "an instance opt-in",
      environment: [{ name: "CLAUDE_CODE_ENABLE_TODO_TOOLS", value: "1", sensitive: false }],
      hostEnvironment: {},
      expected: "1",
    },
    {
      source: "a host opt-in",
      environment: [],
      hostEnvironment: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
      expected: "1",
    },
  ])("expands the executable path and respects $source for task tools", (testCase) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { executablePaths, taskToolEnvironment } = yield* captureSdkExecutablePaths(
          "~/bin/claude",
          testCase.environment,
        );

        assert.deepEqual(executablePaths, [path.join(NodeOS.homedir(), "bin", "claude")]);
        assert.deepEqual(taskToolEnvironment, [testCase.expected]);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Environment, testCase.hostEnvironment),
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("follows a bare claude on Windows to the npm package executable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const npmDir = "C:\\Users\\dev\\AppData\\Roaming\\npm";
        const packageExe = `${npmDir}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
        const { executablePaths } = yield* captureSdkExecutablePaths("claude").pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(SpawnExecutableResolution, () => `${npmDir}\\claude.cmd`),
          Effect.provideService(ClaudeExecutableFileCheck, (filePath) => filePath === packageExe),
        );

        assert.deepEqual(executablePaths, [packageExe]);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );
});

describe("ClaudeAdapterV2 resume compaction", () => {
  it.effect("resolves and cancels the SDK resume dialog through structured runtime input", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-resume-",
        });
        let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-resume"),
            open: (input) =>
              Effect.sync(() => {
                openedOptions = input.options;
                return {
                  messages: Stream.never,
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(appliedModel(input.options.model)),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-resume");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-resume"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-resume"),
            text: "continue",
            attachments: [],
          }),
        );
        const callback = openedOptions?.onUserDialog;
        assert.isFunction(callback);
        const canUseTool = openedOptions?.canUseTool;
        assert.isFunction(canUseTool);
        const longQuestion = `Choose a deployment target: ${"region ".repeat(80)}`;
        const questionRequestEvent = yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "runtime_request.updated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        const questionResult = yield* Effect.promise(() =>
          canUseTool!(
            "AskUserQuestion",
            {
              questions: [
                {
                  header: "Target",
                  question: longQuestion,
                  options: [
                    { label: "Production", description: "Deploy to production." },
                    { label: "Staging", description: "Deploy to staging." },
                  ],
                  multiSelect: true,
                },
              ],
            },
            {
              signal: new AbortController().signal,
              toolUseID: "tool-question-full-access",
              requestId: "request-question-full-access",
            },
          ),
        ).pipe(Effect.forkScoped);
        const questionEvent = yield* Fiber.join(questionRequestEvent);
        assert.isTrue(Option.isSome(questionEvent));
        if (
          Option.isNone(questionEvent) ||
          questionEvent.value.type !== "runtime_request.updated"
        ) {
          return;
        }
        yield* runtime.respondToRuntimeRequest({
          requestId: questionEvent.value.runtimeRequest.id,
          answers: { [longQuestion]: ["Production", "Staging"] },
        });
        assert.deepEqual(yield* Fiber.join(questionResult), {
          behavior: "allow",
          updatedInput: {
            questions: [
              {
                header: "Target",
                question: longQuestion,
                options: [
                  { label: "Production", description: "Deploy to production." },
                  { label: "Staging", description: "Deploy to staging." },
                ],
                multiSelect: true,
              },
            ],
            answers: { [longQuestion]: "Production, Staging" },
          },
          toolUseID: "tool-question-full-access",
        });
        const longPlan = `# Deployment plan\n\n${"Validate every region before promotion.\n".repeat(120)}`;
        const proposedPlanEvent = yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "plan.updated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        const exitPlanResult = yield* Effect.promise(() =>
          canUseTool!(
            "ExitPlanMode",
            { plan: longPlan },
            {
              signal: new AbortController().signal,
              toolUseID: "tool-exit-plan-full-access",
              requestId: "request-exit-plan-full-access",
            },
          ),
        );
        assert.deepEqual(exitPlanResult, {
          behavior: "allow",
          updatedInput: { plan: longPlan },
          toolUseID: "tool-exit-plan-full-access",
        });
        const planEvent = yield* Fiber.join(proposedPlanEvent);
        assert.isTrue(Option.isSome(planEvent));
        if (Option.isSome(planEvent) && planEvent.value.type === "plan.updated") {
          assert.equal(planEvent.value.plan.kind, "proposed_plan");
          if (planEvent.value.plan.kind === "proposed_plan") {
            assert.equal(planEvent.value.plan.markdown, longPlan.trim());
          }
        }
        const requestEvent = yield* runtime.events
          .pipe(
            Stream.filter((event) => event.type === "runtime_request.updated"),
            Stream.runHead,
          )
          .pipe(Effect.forkScoped);
        const controller = new AbortController();
        const dialog = yield* Effect.promise(() =>
          callback!(
            {
              dialogKind: "resume_return",
              payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
            },
            { signal: controller.signal, requestId: "dialog-resume-1" },
          ),
        ).pipe(Effect.forkScoped);
        const event = yield* Fiber.join(requestEvent);
        assert.isTrue(Option.isSome(event));
        if (Option.isNone(event) || event.value.type !== "runtime_request.updated") return;
        const question = formatClaudeResumeCompactionQuestion({
          ageMinutes: 90,
          estimatedTokens: 120000,
        });
        yield* runtime.respondToRuntimeRequest({
          requestId: event.value.runtimeRequest.id,
          answers: { [question]: "Compact and continue" },
        });
        assert.deepEqual(yield* Fiber.join(dialog), { behavior: "completed", result: "compact" });

        const cancelledController = new AbortController();
        cancelledController.abort();
        assert.deepEqual(
          yield* Effect.promise(() =>
            callback!(
              {
                dialogKind: "resume_return",
                payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
              },
              { signal: cancelledController.signal, requestId: "dialog-resume-2" },
            ),
          ),
          { behavior: "cancelled" },
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );
});

describe("ClaudeAdapterV2 attachments", () => {
  it.effect("inlines the original on send and uses the stored copy after it disappears", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-attachments-",
        });
        const offeredMessages: Array<SDKUserMessage> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-attachments"),
            open: () =>
              Effect.succeed({
                messages: Stream.never,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }),

                applySelection: () => Effect.void,
                setHostPermissions: () => Effect.void,
                readAppliedSettings: Effect.succeed(
                  appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                ),
                setPermissionMode: (mode) => Effect.succeed(mode),
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-attachments");
        const providerSessionId = ProviderSessionId.make("provider-session-claude-attachments");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const originalPath = path.join(attachmentsDir, "design-original.png");
        const attachment = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-12345678-1234-1234-1234-123456789abc",
          ),
          name: "diagram.png",
          mimeType: "image/jpeg",
          sizeBytes: 2,
          width: 2048,
          height: 1152,
          original: { kind: "file", path: originalPath, mimeType: "image/png", sizeBytes: 4 },
        });
        const document = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-abcdefab-1234-1234-1234-123456789abc",
          ),
          name: "requirements.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        });
        yield* fileSystem.writeFile(originalPath, Uint8Array.of(1, 2, 3, 4));
        const storedPath = path.join(attachmentsDir, attachmentRelativePath(attachment)!);
        yield* fileSystem.writeFile(storedPath, Uint8Array.of(9, 10));
        yield* fileSystem.writeFile(
          path.join(attachmentsDir, attachmentRelativePath(document)!),
          Uint8Array.of(5, 6, 7, 8),
        );
        const attemptId = RunAttemptId.make("attempt-claude-attachments");
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId,
            text: "What's in this image?",
            attachments: [attachment, document],
          }),
        );

        const expectedImageBlock = {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        } as const;
        const expectedDocumentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
        assert.deepEqual(offeredMessages[0]?.message.content, [
          expectedImageBlock,
          {
            type: "text",
            text: `What's in this image?\n\n[Attached image "diagram.png" is saved at: ${originalPath}]\n\n[Attached file "requirements.pdf" is saved at: ${expectedDocumentPath}]`,
          },
        ]);

        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });
        yield* fileSystem.remove(originalPath);
        yield* runtime.steerTurn({
          delivery: "prompt",
          threadId,
          runId: RunId.make("run-claude-attachments"),
          providerThread,
          providerTurnId,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-claude-attachments-steer"),
            text: "Focus on the diagram labels.",
            attachments: [attachment, document],
          },
        });

        assert.equal(offeredMessages[1]?.priority, "now");
        assert.deepEqual(offeredMessages[1]?.message.content, [
          {
            type: "image",
            source: { type: "base64", media_type: "image/jpeg", data: "CQo=" },
          },
          {
            type: "text",
            text: `Focus on the diagram labels.\n\n[Attached image "diagram.png" is saved at: ${storedPath}]\n\n[Attached file "requirements.pdf" is saved at: ${expectedDocumentPath}]`,
          },
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("rejects unsupported image types before opening a provider query", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-unsupported-attachment-",
        });
        let openCount = 0;
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-unsupported-attachment"),
            open: () =>
              Effect.sync(() => {
                openCount += 1;
                return {
                  messages: Stream.never,
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(
                    appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                  ),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-unsupported-attachment");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-claude-unsupported-attachment",
          ),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const attachment = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-claude-unsupported-12345678-1234-1234-1234-123456789abc",
          ),
          name: "diagram.svg",
          mimeType: "image/svg+xml",
          sizeBytes: 4,
        });
        const now = yield* DateTime.now;

        const error = yield* runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-unsupported-attachment"),
              text: "Inspect this image.",
              attachments: [attachment],
            }),
          )
          .pipe(Effect.flip);

        assert.equal(error._tag, "ProviderAdapterTurnStartError");
        assert.include(String(error.cause), "Unsupported Claude image attachment type");
        assert.equal(openCount, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );
});

describe("ClaudeAdapterV2 native fork", () => {
  it.effect.each([
    {
      kind: "ordinary fork",
      sideChat: false,
      providerTurnOrdinal: 1,
      text: "Respond with fork ok",
    },
    {
      kind: "first side request",
      sideChat: true,
      providerTurnOrdinal: 1,
      text: "Respond with fork ok",
    },
    {
      kind: "later side request",
      sideChat: true,
      providerTurnOrdinal: 2,
      text: "Respond with fork ok",
    },
    { kind: "first side command", sideChat: true, providerTurnOrdinal: 1, text: "/compact" },
  ])("forks at the source cursor and resumes $kind with its own task boundary", (testCase) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-fork-attachments-",
        });
        const openedQueries: Array<ClaudeAdapterV2.ClaudeAgentSdkQueryOpenInput> = [];
        const offeredMessages: SDKUserMessage[] = [];
        const deletedSessions: ClaudeAdapterV2.ClaudeAgentSdkSessionDeleteInput[] = [];
        const forkCalls: Array<{
          readonly sessionId: string;
          readonly options: unknown;
          readonly threadId: ThreadId;
          readonly providerSessionId: ProviderSessionId;
        }> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("source-native-session"),
            open: (input) =>
              Effect.sync(() => {
                openedQueries.push(input);
                return {
                  messages: Stream.never,
                  offer: (message) =>
                    Effect.sync(() => {
                      offeredMessages.push(message);
                    }),

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(appliedModel(input.options.model)),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            deleteSession: (input) =>
              Effect.sync(() => {
                deletedSessions.push(input);
              }),
            forkSession: (input) =>
              Effect.sync(() => {
                forkCalls.push(input);
                return { sessionId: "forked-native-session" };
              }),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const providerSessionId = ProviderSessionId.make("provider-session-claude-fork");
        const sourceThreadId = ThreadId.make("thread-claude-fork-source");
        const targetThreadId = ThreadId.make("thread-claude-fork-target");
        const providerScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(providerScope, Exit.void));
        const runtime = yield* adapter
          .openSession({
            threadId: sourceThreadId,
            providerSessionId,
            modelSelection: {
              instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
              model: "claude-sonnet-4-6",
            },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: "/workspace",
            }),
          })
          .pipe(Scope.provide(providerScope));
        const sourceProviderThread = yield* runtime.ensureThread({
          threadId: sourceThreadId,
          modelSelection: {
            instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
            model: "claude-sonnet-4-6",
          },
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          }),
        });
        const now = yield* DateTime.now;
        const providerTurnId = ProviderTurnId.make("provider-turn-claude-source");
        const forkedProviderThread = yield* runtime.forkThread({
          sourceProviderThread: {
            ...sourceProviderThread,
            chatGrants: {
              runtimeMode: "full-access",
              rules: ["Bash"],
              directories: ["/reference"],
            },
          },
          sourceProviderTurns: [
            {
              id: providerTurnId,
              providerThreadId: sourceProviderThread.id,
              nodeId: NodeId.make("node-claude-source"),
              runAttemptId: RunAttemptId.make("run-attempt-claude-source"),
              nativeTurnRef: {
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeId: "assistant-message-cursor",
                strength: "weak",
              },
              ordinal: 1,
              status: "completed",
              startedAt: now,
              completedAt: now,
            },
          ],
          providerTurnId,
          targetThreadId,
        });

        assert.deepEqual(forkCalls, [
          {
            sessionId: "source-native-session",
            options: {
              dir: "/workspace",
              upToMessageId: "assistant-message-cursor",
            },
            threadId: targetThreadId,
            providerSessionId,
          },
        ]);
        assert.isUndefined(
          forkedProviderThread.chatGrants,
          "Forks start without the source chat grants",
        );
        assert.equal(forkedProviderThread.nativeThreadRef?.nativeId, "forked-native-session");
        assert.equal(forkedProviderThread.forkedFrom?.providerThreadId, sourceProviderThread.id);
        assert.equal(forkedProviderThread.forkedFrom?.providerTurnId, providerTurnId);

        yield* runtime.startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: targetThreadId,
            projectId: ProjectId.make("project-claude-fork-target"),
            title: "Claude fork target",
            providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
            modelSelection: {
              instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
              model: "claude-sonnet-4-6",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: forkedProviderThread.id,
            lineage: {
              parentThreadId: sourceThreadId,
              relationshipToParent: "fork",
              rootThreadId: sourceThreadId,
            },
            forkedFrom: null,
            ...(testCase.sideChat
              ? { sideChat: { sourceThreadId, sourceRunId: null, nativeFork: true } }
              : {}),
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId: targetThreadId,
          runId: RunId.make("run-claude-fork-target"),
          runOrdinal: 1,
          providerTurnOrdinal: testCase.providerTurnOrdinal,
          attemptId: RunAttemptId.make("run-attempt-claude-fork-target"),
          rootNodeId: NodeId.make("node-claude-fork-target-root"),
          providerThread: forkedProviderThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-claude-fork-target"),
            text: testCase.text,
            attachments: [],
          },
          modelSelection: {
            instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
            model: "claude-sonnet-4-6",
          },
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          }),
        });

        assert.equal(openedQueries[0]?.options.resume, "forked-native-session");
        assert.equal(openedQueries[0]?.options.sessionId, undefined);
        const prompt = offeredMessages[0]?.message.content;
        assert.deepEqual(
          prompt,
          testCase.sideChat && testCase.providerTurnOrdinal === 1
            ? [
                { type: "text", text: SIDE_CHAT_BOUNDARY_TEXT },
                { type: "text", text: testCase.text },
              ]
            : testCase.text,
        );
        yield* Scope.close(providerScope, Exit.void);
        assert.deepEqual(deletedSessions, []);
        yield* adapter.discardThread!({
          providerThread: forkedProviderThread,
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          }),
        });
        assert.deepEqual(
          deletedSessions.map((session) => session.sessionId),
          ["forked-native-session"],
        );
        assert.equal(openedQueries.length, 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );
});

// Stands in for the Claude CLI behind the SDK's spawn hook: records how it was
// started and answers stdin control requests, with optional initialize silence.
function makeFakeClaudeCli(answerInitialize = true) {
  const spawns: Array<SpawnOptions> = [];
  const controlRequests: Array<object> = [];
  const stdins: Array<NodeStream.PassThrough> = [];
  const spawn = (options: SpawnOptions): SpawnedProcess => {
    spawns.push(options);
    const stdin = new NodeStream.PassThrough();
    const stdout = new NodeStream.PassThrough();
    stdins.push(stdin);
    const child = Object.assign(new NodeEvents.EventEmitter(), {
      stdin,
      stdout,
      killed: false,
      exitCode: null as number | null,
      kill: () => {
        stdout.end();
        child.emit("exit", null, "SIGTERM");
        return true;
      },
    });
    let pending = "";
    stdin.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
        const frame = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (frame.type !== "control_request") continue;
        controlRequests.push(frame.request);
        const initialize = frame.request.subtype === "initialize";
        if (initialize && !answerInitialize) continue;
        const response = {
          subtype: "success",
          request_id: frame.request_id,
          response: initialize ? { mcp_servers_applied: true, claude_code_version: "2.1.341" } : {},
        };
        stdout.write(`${JSON.stringify({ type: "control_response", response })}\n`);
      }
    });
    stdin.on("end", () => {
      stdout.end();
      child.emit("exit", 0, null);
    });
    return child;
  };
  // The SDK closes the CLI by ending its stdin.
  const closed = () => stdins.length > 0 && stdins.every((stdin) => stdin.writableEnded);
  return { spawn, spawns, controlRequests, closed };
}

describe("Claude plugin query lifetime", () => {
  it("reuses the query only while its attachment revision stays current", () => {
    const decide = ClaudeAdapterV2.claudePluginQueryDecision;
    assert.equal(decide(null, "generation-a"), "open");
    assert.equal(decide({ key: "generation-a" }, "generation-a"), "reuse");
    assert.equal(decide({ key: "generation-a" }, "generation-b"), "revoke-and-reopen");
    assert.equal(decide({ key: "generation-a" }, null), "revoke-and-reopen");
  });

  it("adds plugins to a query that received none without forcing a reopen", () => {
    const decide = ClaudeAdapterV2.claudePluginQueryDecision;
    assert.equal(decide({ key: null }, null), "reuse");
    assert.equal(decide({ key: null }, "generation-a"), "add-when-idle");
  });
});

describe("ClaudeAdapterV2 MCP credential channel", () => {
  const nodexAppMcpServer = {
    type: "http" as const,
    url: "http://127.0.0.1:43123/mcp",
    headers: { Authorization: "Bearer dummy-mcp-credential" },
  };
  const openWith = (
    cli: ReturnType<typeof makeFakeClaudeCli>,
    sdkSettings?: Parameters<typeof ClaudeAdapterV2.makeClaudeQueryOptions>[0]["sdkSettings"],
    pluginOptions?: ReturnType<typeof ClaudeAdapterV2.withClaudePluginQueryOptions>,
  ) =>
    Effect.gen(function* () {
      const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
      return yield* runner.open({
        threadId: ThreadId.make("thread-claude-mcp-channel"),
        providerSessionId: ProviderSessionId.make("provider-session-claude-mcp-channel"),
        options: {
          ...ClaudeAdapterV2.makeClaudeQueryOptions({
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            nativeThreadId: "native-thread-claude-mcp-channel",
            resume: false,
            cwd: null,
            settings: { ...DEFAULT_CLAUDE_SETTINGS, binaryPath: "/opt/claude/cli.js" },
            environment: { PATH: "/usr/bin" },
            ...(pluginOptions ?? { mcpServers: { nodex_app: nodexAppMcpServer } }),
            ...(sdkSettings === undefined ? {} : { sdkSettings }),
          }),
          spawnClaudeCodeProcess: cli.spawn,
        },
      });
    }).pipe(
      Effect.provide(ClaudeAdapterV2.layerQueryRunner),
      Effect.provideService(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
      Effect.provide(NodeServices.layer),
    );

  it.effect("sends MCP servers over stdin, not argv or the environment", () =>
    Effect.gen(function* () {
      const cli = makeFakeClaudeCli();
      const session = yield* openWith(cli);
      yield* session.close;

      assert.deepInclude(cli.controlRequests[0], {
        subtype: "initialize",
        mcpServers: { nodex_app: nodexAppMcpServer },
      });
      const spawned = JSON.stringify(cli.spawns);
      assert.notInclude(spawned, "--mcp-config");
      assert.notInclude(spawned, "dummy-mcp-credential");
    }),
  );

  it.effect("loads plugin roots alongside brokered MCP servers", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-claude-plugin-options");
      const base = ClaudeAdapterV2.claudeMcpQueryOverrides({
        mcpSession: {
          environmentId: EnvironmentId.make("environment-claude-plugin-options"),
          threadId,
          providerSessionId: "mcp-session-claude-plugin-options",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer application-credential",
          browserToolsAvailable: true,
          desktopTools: {
            endpoint: "http://127.0.0.1:43124/mcp",
            pluginRoots: ["/managed/desktop-tools"],
            skills: [],
          },
        },
      });
      const plugin = {
        skillsRoot: "/managed/plugin-sessions/skills",
        skills: [],
        claudePlugins: [
          {
            pluginId: "native@nodex-mods",
            name: "native",
            root: "/managed/plugin-sessions/skills/plugins/native",
          },
        ],
        mcpServers: [
          {
            pluginId: "fixture@local",
            serverKey: "gauge",
            name: "nodex-fixture-gauge",
            url: "http://127.0.0.1:43125/plugin-mcp/lease",
            bearerToken: "plugin-credential",
          },
        ],
        pluginIds: ["fixture@local", "native@nodex-mods"],
        revision: "fixture-revision",
        codexDisabledPluginIds: [],
      };
      for (const plugins of [null, plugin]) {
        const options = ClaudeAdapterV2.withClaudePluginQueryOptions(base, plugins);
        const cli = makeFakeClaudeCli();
        const session = yield* openWith(cli, undefined, options);
        yield* session.close;
        assert.deepInclude(cli.controlRequests[0], {
          subtype: "initialize",
          mcpServers: {
            ...base.mcpServers,
            ...(plugins === null
              ? {}
              : {
                  "nodex-fixture-gauge": {
                    type: "http",
                    url: plugin.mcpServers[0]!.url,
                    headers: { Authorization: "Bearer plugin-credential" },
                  },
                }),
          },
        });
        assert.isDefined(options.mcpServers?.nodex_app);
        const roots =
          plugins === null
            ? ["/managed/desktop-tools"]
            : ["/managed/desktop-tools", plugin.skillsRoot, plugin.claudePlugins[0]!.root];
        assert.deepEqual(
          cli.spawns[0]!.args.filter((arg) => arg.startsWith("--plugin-dir")),
          roots.map((root) => "--plugin-dir-no-mcp=" + root),
        );
        const spawned = JSON.stringify(cli.spawns);
        assert.notInclude(spawned, "plugin-credential");
        assert.notInclude(spawned, "application-credential");
      }
    }),
  );

  it.effect("sends the complete live choice in one SDK control request", () =>
    Effect.gen(function* () {
      const cli = makeFakeClaudeCli();
      const session = yield* openWith(cli);
      const initialRequests = cli.controlRequests.length;
      const selection: ClaudeAdapterV2.ClaudeLiveSelection = {
        model: "claude-sonnet-5-5",
        effortLevel: "low",
        fastMode: null,
        ultracode: true,
      };
      yield* session.applySelection(selection);
      assert.deepEqual(cli.controlRequests.slice(initialRequests), [
        { subtype: "apply_flag_settings", settings: selection },
      ]);
      yield* session.close;
    }),
  );

  it.effect("replaces host grants and roots while preserving inline launch permissions", () =>
    Effect.gen(function* () {
      const cli = makeFakeClaudeCli();
      const session = yield* openWith(cli, {
        permissions: { allow: ["Read(/reference/**)"], additionalDirectories: ["/reference"] },
      });
      const initialRequests = cli.controlRequests.length;
      yield* session.setHostPermissions({
        sourceRoots: ["/source-a", "/source-b"],
        allow: ["Bash(echo:*)"],
        directories: ["/granted"],
      });
      yield* session.setHostPermissions({ sourceRoots: ["/source-b"], allow: [], directories: [] });
      assert.deepEqual(cli.controlRequests.slice(initialRequests), [
        {
          subtype: "apply_flag_settings",
          settings: {
            permissions: {
              allow: ["Read(/reference/**)", "Bash(echo:*)"],
              additionalDirectories: ["/reference", "/source-a", "/source-b", "/granted"],
            },
          },
        },
        {
          subtype: "apply_flag_settings",
          settings: {
            permissions: {
              allow: ["Read(/reference/**)"],
              additionalDirectories: ["/reference", "/source-b"],
            },
          },
        },
      ]);
      yield* session.close;
    }),
  );

  it.effect("clearing host grants sends a replacement permissions object without their rules", () =>
    Effect.gen(function* () {
      const cli = makeFakeClaudeCli();
      const session = yield* openWith(cli);
      const initialRequests = cli.controlRequests.length;
      yield* session.setHostPermissions({
        sourceRoots: ["/source"],
        allow: ["Bash(echo:*)"],
        directories: ["/granted"],
      });
      yield* session.setHostPermissions({ sourceRoots: ["/source"], allow: [], directories: [] });
      assert.deepEqual(cli.controlRequests.slice(initialRequests), [
        {
          subtype: "apply_flag_settings",
          settings: {
            permissions: {
              allow: ["Bash(echo:*)"],
              additionalDirectories: ["/source", "/granted"],
            },
          },
        },
        {
          subtype: "apply_flag_settings",
          settings: { permissions: { additionalDirectories: ["/source"] } },
        },
      ]);
      yield* session.close;
    }),
  );

  it.effect("closes the CLI when it never answers MCP initialization", () =>
    Effect.gen(function* () {
      const cli = makeFakeClaudeCli(false);
      const opening = yield* openWith(cli).pipe(Effect.result, Effect.forkChild);
      yield* TestClock.adjust("90 seconds");
      const opened = yield* Fiber.join(opening);

      assert.equal(opened._tag, "Failure");
      assert.isTrue(cli.closed());
    }),
  );
});

describe("ClaudeAdapterV2 native session identity", () => {
  const openTurnWithOrdinal = (providerTurnOrdinal: number, nativeThreadHasTurns?: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-session-identity-",
        });
        const openedQueries: Array<ClaudeAdapterV2.ClaudeAgentSdkQueryOpenInput> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-session-identity"),
            open: (input) =>
              Effect.sync(() => {
                openedQueries.push(input);
                return {
                  messages: Stream.never,
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(appliedModel(input.options.model)),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-session-identity");
        const providerSessionId = ProviderSessionId.make("provider-session-claude-identity");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("run-attempt-claude-session-identity"),
            text: "Respond with identity ok",
            attachments: [],
            providerTurnOrdinal,
            ...(nativeThreadHasTurns === undefined ? {} : { nativeThreadHasTurns }),
          }),
        );
        return openedQueries;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

  it.effect("creates the native session on the first provider turn", () =>
    Effect.gen(function* () {
      const openedQueries = yield* openTurnWithOrdinal(1);
      assert.equal(openedQueries.length, 1);
      assert.equal(openedQueries[0]?.options.sessionId, "native-session-identity");
      assert.equal(openedQueries[0]?.options.resume, undefined);
    }),
  );

  it.effect(
    "resumes the native session on a fresh session instance when prior provider turns exist",
    () =>
      Effect.gen(function* () {
        const openedQueries = yield* openTurnWithOrdinal(2);
        assert.equal(openedQueries.length, 1);
        assert.equal(openedQueries[0]?.options.resume, "native-session-identity");
        assert.equal(openedQueries[0]?.options.sessionId, undefined);
      }),
  );

  it.effect("creates a fresh native session despite earlier provider-thread turns", () =>
    Effect.gen(function* () {
      const openedQueries = yield* openTurnWithOrdinal(4, false);
      assert.equal(openedQueries[0]?.options.sessionId, "native-session-identity");
      assert.equal(openedQueries[0]?.options.resume, undefined);
    }),
  );
});

const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

describe("ClaudeAdapterV2 background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";
  // Background Bash ids and texts follow the claude_background_task_wake
  // recording, so the frames below have the shapes the CLI really sends.
  const WAKE_TASK_ID = "bdqirlcyw";
  const WAKE_TOOL_USE_ID = "toolu_01Rs6JNNf5SqHRxpq5DeJHrW";
  const WAKE_TASK_DESCRIPTION = "Background sleep test";
  const WAKE_SUMMARY = 'Background command "Background sleep test" completed (exit code 0)';
  const WAKE_ASSISTANT_TEXT = "WAKE_DONE";
  const WAKE_RESULT_TEXT = "WAKE_DONE";

  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }

  const wakeTaskStarted = claudeSdkFrame({
    type: "system",
    subtype: "task_started",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    description: WAKE_TASK_DESCRIPTION,
    is_backgrounded: true,
    task_type: "local_bash",
    uuid: "00000000-0000-4000-8000-000000000101",
    session_id: WAKE_NATIVE_SESSION,
  });
  const makeAssistantTextFrame = (input: {
    readonly uuid: string;
    readonly text: string;
    readonly model?: string;
    readonly inputTokens?: number;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: input.model ?? "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: input.text }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: input.inputTokens ?? 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const makeAssistantErrorFrame = (input: {
    readonly uuid: string;
    readonly error: "authentication_failed" | "rate_limit" | "server_error" | undefined;
    readonly parentToolUseId?: string | null;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "Claude could not complete this request." }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: input.parentToolUseId ?? null,
      ...(input.error === undefined ? {} : { error: input.error }),
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const makeResultFrame = (input: {
    readonly uuid: string;
    readonly result: string;
    readonly numTurns?: number;
    readonly origin?: { readonly kind: "task-notification" };
    readonly subtype?: string;
    readonly isError?: boolean;
    readonly errors?: ReadonlyArray<string>;
    readonly permissionDenials?: SDKResultMessage["permission_denials"];
    readonly apiErrorStatus?: number;
    readonly startupFailureReason?: SDKStartupFailureReason;
    // null omits the field, as the CLI does on a zero-turn result.
    readonly terminalReason?: SDKResultMessage["terminal_reason"] | null;
  }) =>
    claudeSdkFrame({
      type: "result",
      subtype: input.subtype ?? "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: input.isError ?? false,
      num_turns: input.numTurns ?? 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: input.permissionDenials ?? [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.errors === undefined ? {} : { errors: input.errors }),
      ...(input.apiErrorStatus === undefined ? {} : { api_error_status: input.apiErrorStatus }),
      ...(input.startupFailureReason === undefined
        ? {}
        : { startup_failure_reason: input.startupFailureReason }),
      ...(input.terminalReason === null
        ? {}
        : { terminal_reason: input.terminalReason ?? "completed" }),
    });
  const turnOneResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000102",
    result: "Kicked off the build in the background.",
  });
  const wakeNotification = claudeSdkFrame({
    type: "system",
    subtype: "task_notification",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    status: "completed",
    output_file: `/tmp/claude-replay/tasks/${WAKE_TASK_ID}.output`,
    summary: WAKE_SUMMARY,
    uuid: "00000000-0000-4000-8000-000000000103",
    session_id: WAKE_NATIVE_SESSION,
  });
  const wakeAssistant = makeAssistantTextFrame({
    uuid: "00000000-0000-4000-8000-000000000107",
    text: WAKE_ASSISTANT_TEXT,
  });
  // The CLI opens the wake turn with `init`, seconds before its first output.
  const wakeTurnInit = claudeSdkFrame({
    type: "system",
    subtype: "init",
    uuid: "00000000-0000-4000-8000-000000000110",
    session_id: WAKE_NATIVE_SESSION,
  });
  const wakeResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000104",
    result: WAKE_RESULT_TEXT,
    origin: { kind: "task-notification" },
  });
  const STALE_TASK_NOTIFICATION_RESULT_TEXT =
    "Stale task-notification origin text that must not appear.";
  // Shape seen live after interrupt recovery: zero turns, no terminal_reason.
  const staleTaskNotificationResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000106",
    result: STALE_TASK_NOTIFICATION_RESULT_TEXT,
    numTurns: 0,
    origin: { kind: "task-notification" },
    terminalReason: null,
  });

  const makeWakeHarnessWithOptions = (options?: {
    readonly modelCatalog?: ClaudeAdapterV2.ClaudeAdapterV2Options["modelCatalog"];
    readonly close?: (sdkMessages: Queue.Queue<SDKMessage>) => Effect.Effect<void>;
    readonly interrupt?: Effect.Effect<void>;
    readonly stopTask?: (taskId: string) => Effect.Effect<void>;
    readonly getTaskOutput?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["getTaskOutput"];
    readonly environment?: NodeJS.ProcessEnv;
    readonly subagentLaunchToolUseId?: string;
    readonly nativeSessionId?: string;
    readonly settings?: ClaudeSettings;
    // A CLI process opened after the first streams from its own queue, so the
    // first one can exit (Queue.shutdown) and a later turn can start another.
    readonly freshQueueOnReopen?: boolean;
    // What Claude Code reports it runs with after a change.
    readonly appliedSettings?: ClaudeAppliedSettings;
    readonly initialNativeModel?: string;
    readonly readContextUsage?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["readContextUsage"];
    readonly refuseLiveSelectionOnce?: boolean;
    readonly refuseSourceRootsOnce?: boolean;
    readonly onHostPermissions?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setHostPermissions"];
    readonly startupFrames?: ReadonlyArray<SDKMessage>;
    readonly appliedPermissionMode?: Parameters<
      ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setPermissionMode"]
    >[0];
    readonly onEventRecorded?: Effect.Effect<void>;
    readonly resolveSettings?: (typeof import("@anthropic-ai/claude-agent-sdk"))["resolveSettings"];
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "nodex-claude-v2-wake-",
      });
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (
        message: SDKMessage,
        offered?: Deferred.Deferred<void>,
      ) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(sdkMessages, message);
        if (offered !== undefined) yield* Deferred.succeed(offered, undefined);
        yield* Deferred.await(processed);
      });
      const offeredMessages: Array<SDKUserMessage> = [];
      const promptOffers = yield* Queue.unbounded<SDKUserMessage>();
      const liveChanges: Array<ClaudeAdapterV2.ClaudeLiveSelection> = [];
      let actualNativeModel = "";
      let refuseLiveSelection = options?.refuseLiveSelectionOnce === true;
      const nativeModelsAtOffer: string[] = [];
      const hostPermissionChanges: ClaudeAdapterV2.ClaudeHostPermissions[] = [];
      const hostPermissionsAtOffer: Array<ClaudeAdapterV2.ClaudeHostPermissions | null> = [];
      let nativeHostPermissions: ClaudeAdapterV2.ClaudeHostPermissions | null = null;
      const sourceRootChanges: string[][] = [];
      const sourceRootsAtOffer: string[][] = [];
      let nativeSourceRoots: string[] = [];
      let refuseSourceRoots = options?.refuseSourceRootsOnce === true;
      let startupFrames = options?.startupFrames ?? [];
      const liveQuery = {
        setHostPermissions: (permissions: ClaudeAdapterV2.ClaudeHostPermissions) =>
          Effect.suspend(() => {
            nativeSourceRoots = [...permissions.sourceRoots];
            nativeHostPermissions = permissions;
            hostPermissionChanges.push(permissions);
            sourceRootChanges.push([...permissions.sourceRoots]);
            if (options?.onHostPermissions) return options.onHostPermissions(permissions);
            const frames = startupFrames;
            startupFrames = [];
            if (!refuseSourceRoots)
              return Effect.forEach(frames, (frame) => offerAndWait(frame), { discard: true });
            refuseSourceRoots = false;
            return Effect.fail(
              new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                method: "setHostPermissions",
                cause: "The native process could not confirm its directories.",
              }),
            );
          }),
        applySelection: (selection: ClaudeAdapterV2.ClaudeLiveSelection) =>
          Effect.suspend(() => {
            // A native control can take effect before its acknowledgement is lost.
            actualNativeModel = selection.model;
            liveChanges.push(selection);
            if (!refuseLiveSelection) return Effect.void;
            refuseLiveSelection = false;
            return Effect.fail(
              new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                method: "applyFlagSettings",
                cause: "The native process could not confirm the change.",
              }),
            );
          }),
        ...(options?.readContextUsage === undefined
          ? {}
          : { readContextUsage: options.readContextUsage }),
        readAppliedSettings: Effect.sync(
          () => options?.appliedSettings ?? appliedModel(actualNativeModel),
        ),
      };
      const permissionModeChanges: Array<string> = [];
      const nativeModesAtOffer: Array<string> = [];
      let nativeMode = "";
      const approvalReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn_item.updated" }>
        >();
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const continuationReceipts =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const terminalReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>
        >();
      const providerThreadReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "provider_thread.updated" }>
        >();
      const subagentReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "subagent.updated" }>
        >();
      const systemNoticeReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn_item.updated" }>
        >();
      const messageDeliveryReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "message.delivery.updated" }>
        >();
      const offer = Effect.fnUntraced(function* (message: SDKUserMessage) {
        offeredMessages.push(message);
        nativeModesAtOffer.push(nativeMode);
        sourceRootsAtOffer.push([...nativeSourceRoots]);
        hostPermissionsAtOffer.push(nativeHostPermissions);
        nativeModelsAtOffer.push(actualNativeModel);
        yield* Queue.offer(promptOffers, message);
      });
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: options?.settings ?? DEFAULT_CLAUDE_SETTINGS,
        ...(options?.modelCatalog ? { modelCatalog: options.modelCatalog } : {}),
        resolveSettings:
          options?.resolveSettings ??
          (async () => ({ effective: {}, sources: [], provenance: {} })),
        environment: options?.environment ?? {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        crypto: yield* Crypto.Crypto,
        idAllocator,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(Effect.andThen(Queue.offer(continuationReceipts, request))),
        },
        queryRunner: {
          allocateSessionId: Effect.succeed(options?.nativeSessionId ?? WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.gen(function* () {
              openedOptions = input.options;
              nativeHostPermissions = null;
              nativeSourceRoots = [];
              nativeMode = input.options.permissionMode;
              actualNativeModel = options?.initialNativeModel ?? input.options.model;
              if (options?.freshQueueOnReopen === true && processQueues.length > 0) {
                const processMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(processMessages);
                return {
                  messages: Stream.fromQueue(processMessages),
                  offer,
                  ...liveQuery,
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: options?.stopTask ?? (() => Effect.void),
                  ...(options?.getTaskOutput === undefined
                    ? {}
                    : { getTaskOutput: options.getTaskOutput }),
                  interrupt: Effect.void,
                  close: Queue.shutdown(processMessages),
                };
              }
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages).pipe(
                  Stream.flatMap((message) =>
                    Stream.make(message).pipe(
                      // The next pull happens after runForEach finishes handling this frame.
                      Stream.concat(
                        Stream.fromEffect(
                          Effect.suspend(() => {
                            const processed = processedMessages.get(message);
                            return processed === undefined
                              ? Effect.void
                              : Deferred.succeed(processed, undefined);
                          }),
                        ).pipe(Stream.drain),
                      ),
                    ),
                  ),
                ),
                offer,
                ...liveQuery,
                setPermissionMode: (mode) =>
                  Effect.sync(() => {
                    permissionModeChanges.push(mode);
                    const applied = options?.appliedPermissionMode ?? mode;
                    nativeMode = applied;
                    return applied;
                  }),
                stopTask: options?.stopTask ?? (() => Effect.void),
                ...(options?.getTaskOutput === undefined
                  ? {}
                  : { getTaskOutput: options.getTaskOutput }),
                interrupt: options?.interrupt ?? Effect.void,
                close: options?.close?.(sdkMessages) ?? Effect.void,
              };
            }),
          deleteSession: () => Effect.void,
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(options?.subagentLaunchToolUseId ?? null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turn_item.updated" && event.turnItem.type === "approval_request")
              yield* Queue.offer(approvalReceipts, event);
            if (event.type === "provider_thread.updated")
              yield* Queue.offer(providerThreadReceipts, event);
            if (event.type === "subagent.updated") {
              yield* Queue.offer(subagentReceipts, event);
            }
            if (event.type === "turn.terminal") {
              yield* Queue.offer(terminalReceipts, event);
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") {
              yield* Queue.offer(systemNoticeReceipts, event);
            }
            if (event.type === "message.delivery.updated") {
              yield* Queue.offer(messageDeliveryReceipts, event);
            }
            if (options?.onEventRecorded !== undefined) yield* options.onEventRecorded;
          }),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        throw new Error("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      return {
        runtime,
        providerThread,
        threadId,
        sdkMessages,
        processQueues,
        offerAndWait,
        offeredMessages,
        promptOffers,
        // The uuid Claude echoes on the turn answering the nth offered prompt.
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          if (uuid === undefined) throw new Error(`No prompt offered at index ${index}.`);
          return uuid;
        },
        permissionModeChanges,
        nativeModesAtOffer,
        approvalReceipts,
        continuationRequests,
        continuationReceipts,
        events,
        terminalReceipts,
        subagentReceipts,
        providerThreadReceipts,
        systemNoticeReceipts,
        messageDeliveryReceipts,
        getOpenedOptions: () => openedOptions,
        liveChanges,
        nativeModelsAtOffer,
        hostPermissionChanges,
        hostPermissionsAtOffer,
        sourceRootChanges,
        sourceRootsAtOffer,
        terminalEvents,
        hasPendingBackgroundWork,
      };
    });
  const makeWakeHarness = makeWakeHarnessWithOptions();

  it.effect.each([true, false])(
    "verifies a substituted model before dispatch (recoverable: %s)",
    (recoverable) =>
      Effect.scoped(
        Effect.gen(function* () {
          const requested = "claude-fable-5-2";
          const substituted = "claude-haiku-5-5";
          const harness = yield* makeWakeHarnessWithOptions(
            recoverable
              ? { initialNativeModel: substituted }
              : { appliedSettings: appliedModel(substituted) },
          );
          const outcome = yield* Effect.result(
            harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("model-restriction-recovery"),
                text: "Continue.",
                attachments: [],
                modelSelection: { ...CLAUDE_TEST_MODEL_SELECTION, model: requested },
              }),
            ),
          );
          if (recoverable) {
            assert.equal(outcome._tag, "Success");
            assert.deepEqual(harness.nativeModelsAtOffer, [requested]);
            return;
          }
          assert.equal(outcome._tag, "Failure");
          if (outcome._tag !== "Failure") return;
          assert.instanceOf(outcome.failure.cause, ClaudeAdapterV2.ClaudeModelNotAppliedError);
          assert.isEmpty(harness.nativeModelsAtOffer);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("moves a chat to an updated Claude Code at its next message", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-updated-",
        });
        const binaryPath = path.join(directory, "claude");
        yield* fileSystem.writeFileString(binaryPath, "old", { mode: 0o755 });
        const harness = yield* makeWakeHarnessWithOptions({
          settings: { ...DEFAULT_CLAUDE_SETTINGS, binaryPath },
          freshQueueOnReopen: true,
        });
        const processesAfterTurn = Effect.fnUntraced(function* (ordinal: number) {
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`updated-claude-${ordinal}`),
              text: "Continue.",
              attachments: [],
              providerTurnOrdinal: ordinal,
            }),
          );
          yield* Queue.offer(
            harness.processQueues.at(-1)!,
            makeResultFrame({
              uuid: `00000000-0000-4000-8000-00000000032${ordinal}`,
              result: "Done.",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          return harness.processQueues.length;
        });
        assert.equal(yield* processesAfterTurn(1), 1);
        assert.equal(yield* processesAfterTurn(2), 1);
        yield* fileSystem.writeFileString(binaryPath, "updated", { mode: 0o755 });
        assert.equal(yield* processesAfterTurn(3), 2);
        // An updater replacing the file right now is no reason to stop a working process.
        yield* fileSystem.remove(binaryPath);
        assert.equal(yield* processesAfterTurn(4), 2);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("records the actual model once when Claude changes models after sending", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("model-changed-after-dispatch"),
            text: "Continue.",
            attachments: [],
            modelSelection: { ...CLAUDE_TEST_MODEL_SELECTION, model: "claude-fable-5-2" },
          }),
        );
        for (const [id, model] of [
          ["311", "<synthetic>"],
          ["312", "claude-haiku-5-5"],
          ["313", "claude-haiku-5-5"],
        ] as const) {
          yield* Queue.offer(
            harness.sdkMessages,
            makeAssistantTextFrame({
              uuid: `00000000-0000-4000-8000-000000000${id}`,
              text: "Working.",
              model,
            }),
          );
        }
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000314", result: "Done." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const notices = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
            ? [event.turnItem.message]
            : [],
        );
        assert.deepEqual(notices, ["Used Claude Haiku 5.5 · Selected Claude Fable 5.2"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "refreshes the effective catalog after session creation before compiling a discovered model",
    () =>
      Effect.gen(function* () {
        let catalog = BUNDLED_CLAUDE_MODEL_CATALOG;
        const harness = yield* makeWakeHarnessWithOptions({
          modelCatalog: Effect.sync(() => catalog),
        });
        catalog = applyClaudeModelLineup(
          catalog,
          parseClaudeModelLineup([
            { value: "fable", resolvedModel: "claude-fable-5-3", supportedEffortLevels: ["high"] },
          ]),
        );
        yield* harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("discovered-model"),
            text: "Continue.",
            attachments: [],
          }),
          modelSelection: { ...CLAUDE_TEST_MODEL_SELECTION, model: "fable" },
        });
        assert.equal(harness.getOpenedOptions()?.model, "claude-fable-5-3");
        assert.equal(harness.getOpenedOptions()?.effort, "high");
        assert.equal(
          harness.runtime.getModelContextWindow?.({
            ...CLAUDE_TEST_MODEL_SELECTION,
            model: "fable",
          }),
          1_000_000,
        );
        const usageFrame = makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000000710",
          text: "Considering.",
        });
        yield* harness.offerAndWait(usageFrame);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "compact_boundary",
            compact_metadata: { trigger: "manual", pre_tokens: 1500, post_tokens: 400 },
            uuid: "00000000-0000-4000-8000-000000000711",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000712", result: "Done." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const usage = harness.events.findLast(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.tokenUsage?.usedTokens === 2,
        );
        assert.equal(
          usage?.type === "provider_turn.updated"
            ? usage.providerTurn.tokenUsage?.maxTokens
            : undefined,
          1_000_000,
        );
        const compacted = harness.events.findLast(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.tokenUsage?.usedTokens === 400,
        );
        assert.equal(
          compacted?.type === "provider_turn.updated"
            ? compacted.providerTurn.tokenUsage?.maxTokens
            : undefined,
          1_000_000,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  const sessionPlugins = (revision: string) => ({
    revision,
    skillsRoot: "/plugins/" + revision,
    skills: [],
    claudePlugins: [],
    mcpServers: [],
    pluginIds: [],
    codexDisabledPluginIds: [],
  });
  const pluginTurns = Effect.fn(function* (
    openPlugins: (
      request: ExecutionHost.OpenSessionPluginsRequest,
    ) => Effect.Effect<ExecutionHost.SessionPluginAttachment, never, Scope.Scope>,
    options?: Parameters<typeof makeWakeHarnessWithOptions>[0],
  ) {
    const harness = yield* makeWakeHarnessWithOptions({
      ...options,
      freshQueueOnReopen: true,
    }).pipe(
      Effect.provideService(ExecutionHost.ExecutionHost, {
        prepareTurn: () => Effect.succeed({}),
        openPlugins,
      }),
    );
    const turn = (ordinal: number) => {
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: DateTime.makeUnsafe("2026-11-06T00:00:00Z"),
        attemptId: RunAttemptId.make("plugin-" + ordinal),
        providerTurnOrdinal: ordinal,
        text: "Hello.",
        attachments: [],
      });
      return harness.runtime
        .startTurn({
          ...input,
          hostExecutionIdentity: {
            threadId: harness.threadId,
            projectId: ProjectId.make("project-plugins"),
            providerSessionId: harness.runtime.providerSession.id,
            providerInstanceId: harness.runtime.instanceId,
            providerThreadId: harness.providerThread.id,
            nativeGeneration: 1,
            nativeThreadRef: harness.providerThread.nativeThreadRef,
            runId: input.runId,
            attemptId: input.attemptId,
            cwd: input.runtimePolicy.cwd,
          },
        })
        .pipe(
          Effect.andThen(
            Effect.suspend(() =>
              Queue.offer(
                harness.processQueues.at(-1)!,
                makeResultFrame({ uuid: "plugin-result-" + ordinal, result: "Done" }),
              ),
            ),
          ),
          Effect.andThen(Queue.take(harness.terminalReceipts)),
        );
    };
    return { harness, turn };
  });

  it.effect("suppresses a native duplicate by manifest name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const installPath = path.join(home, "plugins", "duplicate");
      const manifestDir = path.join(installPath, ".claude-plugin");
      yield* fs.makeDirectory(manifestDir, { recursive: true });
      yield* fs.writeFileString(path.join(manifestDir, "plugin.json"), '{"name":"formatter"}');
      yield* fs.writeFileString(
        path.join(home, "plugins", "installed_plugins.json"),
        JSON.stringify({ plugins: { "market-listing@existing": [{ installPath }] } }),
      );
      yield* fs.writeFileString(
        path.join(home, "settings.json"),
        JSON.stringify({
          enabledPlugins: { "market-listing@existing": true, "different@existing": true },
        }),
      );
      const pluginId = "registered-alias@nodex-mods";
      const root = "/managed/session/plugins/formatter";
      const { harness, turn } = yield* pluginTurns(
        () =>
          Effect.succeed({
            revision: Effect.succeed("one"),
            plugins: {
              ...sessionPlugins("one"),
              claudePlugins: [{ pluginId, name: "formatter", root }],
              pluginIds: [pluginId],
            },
          }),
        { environment: { CLAUDE_CONFIG_DIR: home } },
      );
      yield* turn(1);
      const options = harness.getOpenedOptions();
      assert.deepInclude(options?.plugins ?? [], {
        type: "local",
        path: root,
        skipMcpDiscovery: true,
      });
      assert.deepInclude(options?.settings, {
        enabledPlugins: { "market-listing@existing": false },
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("resumes in a fresh Claude query after the Host plugin revision changes", () =>
    Effect.gen(function* () {
      let revision = "one";
      const closed: string[] = [];
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const { harness, turn } = yield* pluginTurns(
        () =>
          Effect.gen(function* () {
            const opened = revision;
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                closed.push(opened);
              }),
            );
            return {
              revision: Effect.sync(() => revision),
              plugins: {
                ...sessionPlugins(opened),
                claudePlugins: [
                  {
                    pluginId: "native@nodex-mods",
                    name: "native",
                    root: `/plugins/${opened}/native`,
                  },
                ],
                pluginIds: ["native@nodex-mods"],
              },
            };
          }),
        { environment: { CLAUDE_CONFIG_DIR: home } },
      );
      yield* turn(1);
      yield* turn(2);
      assert.equal(harness.processQueues.length, 1);
      revision = "two";
      yield* turn(3);
      assert.equal(harness.processQueues.length, 2);
      assert.deepEqual(closed, ["one"]);
      assert.equal(
        harness.getOpenedOptions()?.resume,
        harness.providerThread.nativeThreadRef?.nativeId,
      );
      assert.deepEqual(harness.getOpenedOptions()?.plugins, [
        { type: "local", path: "/plugins/two", skipMcpDiscovery: true },
        { type: "local", path: "/plugins/two/native", skipMcpDiscovery: true },
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("adds plugins the Host could not prepare when the Claude query opened", () =>
    Effect.gen(function* () {
      let revision: string | null = null;
      const { harness, turn } = yield* pluginTurns(() =>
        Effect.succeed({
          revision: Effect.sync(() => revision),
          plugins: revision === null ? null : sessionPlugins(revision),
        }),
      );
      yield* turn(1);
      yield* turn(2);
      assert.equal(harness.processQueues.length, 1);
      assert.notDeepInclude(harness.getOpenedOptions()?.plugins ?? [], {
        type: "local",
        path: "/plugins/one",
        skipMcpDiscovery: true,
      });
      revision = "one";
      yield* turn(3);
      assert.equal(harness.processQueues.length, 2);
      assert.deepInclude(harness.getOpenedOptions()?.plugins ?? [], {
        type: "local",
        path: "/plugins/one",
        skipMcpDiscovery: true,
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("adds and removes Desktop Tools between prompted Turns", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const session = {
        environmentId: EnvironmentId.make("desktop-environment"),
        threadId: harness.threadId,
        providerSessionId: "desktop-mcp",
        providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer fixture-only",
        browserToolsAvailable: true,
        registeredToolNames: ["read_page"],
      };
      const skill = {
        name: "browser:control-in-app-browser",
        path: "/plugins/browser/skills/control-in-app-browser/SKILL.md",
        description: "Use the in-app browser",
      };
      const desktopTools = {
        endpoint: "http://127.0.0.1:43123/mcp/node_repl",
        pluginRoots: ["/plugins/browser"],
        skills: [skill],
      };
      const unavailable: string[] = [];
      const start = (ordinal: number) => {
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: DateTime.makeUnsafe("2026-11-06T00:00:00Z"),
          attemptId: RunAttemptId.make(`desktop-${ordinal}`),
          providerTurnOrdinal: ordinal,
          text: `$${skill.name} Inspect this page.`,
          attachments: [],
        });
        return harness.runtime.startTurn({
          ...input,
          message: {
            ...input.message,
            skillInvocations: [
              { ...skill, cwd: "/workspace", instanceId: session.providerInstanceId },
            ],
          },
          reportUnavailableSkills: (names) =>
            Effect.sync(() => {
              unavailable.push(...names);
            }),
        });
      };
      const finish = (ordinal: number) =>
        Queue.offer(
          harness.processQueues.at(-1)!,
          makeResultFrame({ uuid: `desktop-result-${ordinal}`, result: "Done" }),
        ).pipe(Effect.andThen(Queue.take(harness.terminalReceipts)));
      const assertAppOnly = () => {
        const options = harness.getOpenedOptions();
        assert.deepEqual(Object.keys(options?.mcpServers ?? {}), ["nodex_app"]);
        assert.include(options?.allowedTools ?? [], "mcp__nodex_app__read_page");
        assert.notInclude(options?.allowedTools ?? [], "mcp__node_repl__*");
        assert.isUndefined(options?.plugins);
      };

      yield* sessions.set(session);
      yield* start(1);
      assertAppOnly();
      assert.equal((yield* finish(1)).status, "completed");

      yield* sessions.set({ ...session, desktopTools });
      yield* start(2);
      const options = harness.getOpenedOptions();
      assert.include(
        JSON.stringify(harness.offeredMessages.at(-1)?.message.content),
        "/browser:control-in-app-browser Inspect this page.",
      );
      assert.equal(harness.processQueues.length, 2);
      assert.deepEqual(options?.mcpServers, {
        nodex_app: {
          type: "http",
          url: session.endpoint,
          headers: { Authorization: session.authorizationHeader },
          timeout: 65 * 60_000,
        },
        node_repl: {
          type: "http",
          url: desktopTools.endpoint,
          headers: { Authorization: session.authorizationHeader },
          timeout: 65 * 60_000,
        },
      });
      assert.includeMembers(options?.allowedTools ?? [], [
        "mcp__nodex_app__read_page",
        "mcp__node_repl__*",
      ]);
      assert.deepEqual(options?.plugins, [
        { type: "local", path: "/plugins/browser", skipMcpDiscovery: true },
      ]);
      assert.equal((yield* finish(2)).status, "completed");

      yield* start(3);
      assert.equal(harness.processQueues.length, 2);
      assert.equal((yield* finish(3)).status, "completed");

      yield* sessions.set(session);
      yield* start(4);
      assert.equal(harness.processQueues.length, 3);
      assertAppOnly();
      assert.notInclude(
        JSON.stringify(harness.offeredMessages.at(-1)?.message.content),
        "/browser:control-in-app-browser",
      );
      assert.deepEqual(unavailable, [skill.name, skill.name]);
      assert.equal((yield* finish(4)).status, "completed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("applies Session execution mode changes on the live query before the next prompt", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      for (const [index, runtimeMode] of (
        ["approval-required", "auto", "full-access", "approval-required"] as const
      ).entries()) {
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`mode-${index}`),
            providerTurnOrdinal: index + 1,
            text: "Continue",
            attachments: [],
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              ...CLAUDE_TEST_RUNTIME_POLICY,
              runtimeMode,
            }),
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: `mode-result-${index}`, result: "Done" }),
        );
        yield* Queue.take(harness.terminalReceipts);
      }
      assert.lengthOf(harness.processQueues, 1);
      assert.deepEqual(harness.permissionModeChanges, ["auto", "bypassPermissions", "acceptEdits"]);
      assert.deepEqual(harness.nativeModesAtOffer, [
        "acceptEdits",
        "auto",
        "bypassPermissions",
        "acceptEdits",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["accept", "acceptForSession", "decline", "cancel"] as const)(
    "delivers %s and feedback to the native approval callback",
    (decision) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const turn = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("approval"),
          text: "Run a command",
          attachments: [],
        });
        yield* harness.runtime.startTurn({
          ...turn,
          hostCliShell: {
            taskId: "task",
            bin: "/nodex/bin",
            skill: "/nodex/skill",
          },
        });
        const canUseTool = harness.getOpenedOptions()!.canUseTool!;
        const input = { command: "npm publish" };
        const result = yield* Effect.promise(() =>
          canUseTool("Bash", input, {
            toolUseID: "publish",
            requestId: "request-publish",
            signal: new AbortController().signal,
            title: "Publish package",
            decisionReason: "\u001b[33mAn ask rule applies\u001b[0m",
            matchedAskRule: { source: "userSettings", toolName: "Bash" },
            suggestions: [
              {
                type: "addRules",
                behavior: "allow",
                destination: "userSettings",
                rules: [{ toolName: "Bash", ruleContent: "npm publish:*" }],
              },
            ],
          }),
        ).pipe(Effect.forkScoped);
        const event = yield* Queue.take(harness.approvalReceipts);
        assert.equal(event.turnItem.type, "approval_request");
        if (event.turnItem.type !== "approval_request") return;
        const item = event.turnItem;
        assert.equal(item.prompt, "npm publish");
        assert.equal(item.reason, "An ask rule applies");
        assert.equal(item.fullAccessOverride, "ask_rule");
        assert.deepInclude(item.options ?? [], {
          decision: "acceptForSession",
          label: "Allow Bash(npm publish:*) for this chat",
        });
        const request = harness.events.find(
          (entry) =>
            entry.type === "runtime_request.updated" && entry.runtimeRequest.id === item.requestId,
        );
        assert.isDefined(request);
        if (request?.type === "runtime_request.updated")
          assert.deepEqual(request.runtimeRequest.responseCapability, {
            type: "live",
            providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
            supportsFeedback: true,
          });
        yield* harness.runtime.respondToRuntimeRequest({
          requestId: item.requestId,
          decision,
          ...(decision === "decline" ? { feedback: "Run npm pack first." } : {}),
        });
        assert.deepEqual(yield* Fiber.join(result), {
          ...ClaudeAdapterV2.permissionResultFromDecision({
            toolName: "Bash",
            toolInput: { command: "npm publish" },
            toolUseID: "publish",
            decision,
            ...(decision === "decline" ? { feedback: "Run npm pack first." } : {}),
          }),
          ...(decision === "acceptForSession" ? { updatedPermissions: [] } : {}),
        });
        if (decision === "acceptForSession")
          assert.include(harness.hostPermissionChanges.at(-1)?.allow ?? [], "Bash(npm publish:*)");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  const startApprovalTestTurn = Effect.fnUntraced(function* (
    harness: Effect.Success<typeof makeWakeHarness>,
    runtimeMode: "full-access" | "approval-required",
    ordinal = 1,
  ) {
    yield* harness.runtime.startTurn(
      makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make(`approvals-${ordinal}`),
        providerTurnOrdinal: ordinal,
        text: "Run a command",
        attachments: [],
        runtimePolicy: { ...CLAUDE_TEST_RUNTIME_POLICY, runtimeMode },
      }),
    );
  });

  it.effect("declines a Full access command at once when Claude Code's own check stops it", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* startApprovalTestTurn(harness, "full-access");
      const result = yield* scriptClaudeToolApproval(
        harness.getOpenedOptions()!.canUseTool!,
        {
          toolName: "Bash",
          input: { command: "cd ./out; rm -f ../cache/*" },
          options: {
            toolUseID: "checked-command",
            decisionReason: "\u001b[31mNative safety check\u001b[0m",
            decisionReasonType: "safetyCheck",
          },
        },
        new AbortController().signal,
      );
      assert.deepEqual(result, {
        behavior: "deny",
        message: ClaudeAdapterV2.claudeSafetyCheckDeclineMessage("Native safety check"),
        toolUseID: "checked-command",
      });

      const { turnItem } = yield* Queue.take(harness.approvalReceipts);
      if (turnItem.type !== "approval_request") throw new Error("Expected a command approval.");
      assert.include(turnItem, { status: "cancelled", decision: "decline", autoDeclined: true });
      // The request is only ever recorded as settled, so nothing asks the person about it.
      assert.equal(Queue.sizeUnsafe(harness.approvalReceipts), 0);
      assert.deepEqual(
        harness.events.flatMap((event): Array<string | undefined> => {
          if (event.type === "node.updated" && event.node.id === turnItem.nodeId)
            return [event.node.status];
          if (
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.id === turnItem.requestId
          )
            return [event.runtimeRequest.status, event.runtimeRequest.decision];
          return [];
        }),
        ["cancelled", "resolved", "decline"],
      );
      const response = yield* Effect.exit(
        harness.runtime.respondToRuntimeRequest({
          requestId: turnItem.requestId,
          decision: "accept",
        }),
      );
      assert.isTrue(Exit.isFailure(response));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    {
      name: "an ask rule",
      override: "ask_rule",
      options: { decisionReasonType: "rule" },
    },
    {
      name: "an ask rule on a checked command",
      override: "ask_rule",
      options: {
        decisionReason: "Native safety check",
        decisionReasonType: "safetyCheck",
        matchedAskRule: { source: "userSettings", toolName: "Bash" },
      },
    },
    {
      name: "a setting that asks without a reason",
      override: "provider_check",
      options: { decisionReasonType: "safetyCheck" },
    },
    {
      name: "another mode",
      runtimeMode: "approval-required",
      options: { decisionReason: "Native safety check", decisionReasonType: "safetyCheck" },
    },
    {
      name: "another request kind",
      override: "provider_check",
      toolName: "Read",
      options: { decisionReason: "Native safety check", decisionReasonType: "safetyCheck" },
    },
  ] as const)("waits for the person's choice for $name", (scenario) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* startApprovalTestTurn(
        harness,
        "runtimeMode" in scenario ? scenario.runtimeMode : "full-access",
      );
      const result = yield* scriptClaudeToolApproval(
        harness.getOpenedOptions()!.canUseTool!,
        {
          ...("toolName" in scenario
            ? { toolName: scenario.toolName, input: { file_path: "/tmp/notes.txt" } }
            : { toolName: "Bash", input: { command: "pwd" } }),
          options: { toolUseID: "answered-command", ...scenario.options },
        },
        new AbortController().signal,
      ).pipe(Effect.forkScoped);
      const { turnItem } = yield* Queue.take(harness.approvalReceipts);
      if (turnItem.type !== "approval_request") throw new Error("Expected an approval.");
      assert.equal(turnItem.status, "waiting");
      assert.equal(
        turnItem.fullAccessOverride,
        "override" in scenario ? scenario.override : undefined,
      );
      yield* TestClock.adjust("1 hour");
      assert.isUndefined(result.pollUnsafe());
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: turnItem.requestId,
        decision: "accept",
      });
      assert.include(yield* Fiber.join(result), {
        behavior: "allow",
        decisionClassification: "user_temporary",
      });
      assert.equal(Queue.sizeUnsafe(harness.approvalReceipts), 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  const chatGrants = {
    runtimeMode: "approval-required" as const,
    rules: ["Bash(echo:*)"],
    directories: ["/reference"],
  };
  const makeChatGrantHarness = Effect.fnUntraced(function* (
    onHostPermissions?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setHostPermissions"],
  ) {
    const harness = yield* makeWakeHarnessWithOptions({
      freshQueueOnReopen: true,
      close: (messages) => Queue.shutdown(messages),
      ...(onHostPermissions === undefined ? {} : { onHostPermissions }),
    });
    const input = (
      ordinal: number,
      providerThread = harness.providerThread,
      runtimeMode: ProviderAdapter.ProviderAdapterV2RuntimePolicy["runtimeMode"] = "approval-required",
    ) => ({
      ...makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread,
        now: DateTime.makeUnsafe("2026-11-06T00:00:00Z"),
        attemptId: RunAttemptId.make(`chat-grant-${ordinal}`),
        providerTurnOrdinal: ordinal,
        text: "Continue",
        attachments: [],
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          ...CLAUDE_TEST_RUNTIME_POLICY,
          runtimeMode,
        }),
      }),
      hostSourceRoots: ["/source"],
    });
    const latestThread = () =>
      harness.events.findLast((event) => event.type === "provider_thread.updated")
        ?.providerThread ?? harness.providerThread;
    const finish = Effect.fnUntraced(function* (ordinal: number) {
      yield* Queue.offer(
        harness.processQueues.at(-1)!,
        makeResultFrame({
          uuid: `chat-grant-result-${ordinal}`,
          result: "Done",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      return latestThread();
    });
    const approve = Effect.fnUntraced(function* (decision: ProviderApprovalDecision) {
      const pending = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          "Bash",
          { command: "echo hello" },
          {
            signal: new AbortController().signal,
            toolUseID: "chat-grant-tool",
            requestId: "chat-grant-request",
            suggestions: [
              {
                type: "addRules",
                behavior: "allow",
                rules: [{ toolName: "Bash", ruleContent: "echo:*" }],
                destination: "session",
              },
              { type: "addDirectories", directories: ["/reference"], destination: "session" },
              { type: "setMode", mode: "default", destination: "session" },
            ],
          },
        ),
      ).pipe(Effect.forkScoped);
      const { turnItem } = yield* Queue.take(harness.approvalReceipts);
      if (turnItem.type !== "approval_request") return yield* Effect.die("Expected approval");
      yield* harness.runtime.respondToRuntimeRequest({ requestId: turnItem.requestId, decision });
      return yield* Fiber.join(pending);
    });
    return { ...harness, input, latestThread, finish, approve };
  });
  const withChatGrantServices = Effect.provide(
    Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
  );

  it.effect(
    "persists chat grants before Turn end, preserves them at terminal, and reuses the live process",
    () =>
      Effect.gen(function* () {
        const applied = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const harness = yield* makeChatGrantHarness((permissions) =>
          permissions.allow.length === 0
            ? Effect.void
            : Deferred.succeed(applied, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        yield* harness.runtime.startTurn(harness.input(1));
        let answered = false;
        const approval = yield* harness.approve("acceptForSession").pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              answered = true;
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(applied);
        assert.isFalse(answered, "The permission answer waits for the live apply acknowledgement");
        assert.deepEqual(harness.hostPermissionChanges.at(-1), {
          sourceRoots: ["/source"],
          allow: chatGrants.rules,
          directories: chatGrants.directories,
        });
        yield* awaitUntil(
          () => harness.latestThread().chatGrants !== undefined,
          "immediate chat grants",
        );
        assert.deepEqual(harness.latestThread().chatGrants, chatGrants);
        assert.lengthOf(
          harness.terminalEvents(),
          0,
          "The grant must be durable before any terminal frame",
        );
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(approval);
        assert.equal(result?.behavior, "allow");
        if (result?.behavior !== "allow") return;
        assert.deepEqual(result.updatedPermissions, [
          { type: "setMode", mode: "default", destination: "session" },
        ]);
        const persisted = yield* harness.finish(1);
        assert.deepEqual(
          persisted.chatGrants,
          chatGrants,
          "Terminal updates must not spread a stale grant snapshot",
        );
        yield* harness.runtime.startTurn(harness.input(2, persisted));
        assert.lengthOf(harness.processQueues, 1, "A new grant must not change launch identity");
        assert.deepEqual((yield* harness.finish(2)).chatGrants, chatGrants);
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect(
    "applies chat grants before the post-Stop prompt, keeping them out of launch options",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeChatGrantHarness();
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        yield* sessions.set({
          threadId: harness.threadId,
          environmentId: EnvironmentId.make("local"),
          providerSessionId: "provider-session-claude-wake",
          registeredToolNames: ["read_page"],
          providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          browserToolsAvailable: false,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer test",
        });
        const input = harness.input(1);
        yield* harness.runtime.startTurn(input);
        const allocator = yield* IdAllocator.IdAllocatorV2;
        yield* harness.approve("acceptForSession");
        yield* harness.runtime.interruptTurn({
          providerThread: harness.latestThread(),
          providerTurnId: allocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${input.attemptId}`,
          }),
          requestRuntimeRestart: true,
        });
        yield* Queue.take(harness.terminalReceipts);
        yield* harness.runtime.startTurn(harness.input(2, harness.latestThread()));
        assert.lengthOf(harness.processQueues, 2);
        assert.deepEqual(harness.hostPermissionsAtOffer.at(-1), {
          sourceRoots: ["/source"],
          allow: chatGrants.rules,
          directories: chatGrants.directories,
        });
        assert.deepEqual(harness.getOpenedOptions()?.allowedTools, ["mcp__nodex_app__read_page"]);
        assert.isDefined(harness.getOpenedOptions()?.mcpServers?.nodex_app);
        const contentPermission = yield* Effect.promise(() =>
          harness.getOpenedOptions()!.canUseTool!(
            "mcp__nodex_app__read_page",
            {},
            {
              signal: new AbortController().signal,
              toolUseID: "content-after-stop",
              requestId: "content-after-stop",
              mcpServer: { name: "nodex_app", source: "sdk" },
            },
          ),
        );
        assert.equal(contentPermission?.behavior, "allow");
        assert.equal(Queue.sizeUnsafe(harness.approvalReceipts), 0);
        assert.notInclude(harness.getOpenedOptions()?.additionalDirectories ?? [], "/reference");
        const persisted = yield* harness.finish(2);
        yield* harness.runtime.startTurn({
          ...harness.input(3, persisted),
          hostSourceRoots: ["/new-source"],
        });
        assert.lengthOf(harness.processQueues, 2);
        assert.deepEqual(harness.hostPermissionsAtOffer.at(-1), {
          sourceRoots: ["/new-source"],
          allow: chatGrants.rules,
          directories: chatGrants.directories,
        });
        yield* harness.finish(3);
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect(
    "delivers a late suggestion only to its completed root and negotiates opt-out on the next prompt",
    () =>
      Effect.gen(function* () {
        const received = yield* Deferred.make<void>();
        const predictions = makeClaudePredictions(true, () =>
          Deferred.succeed(received, undefined).pipe(Effect.asVoid),
        );
        const harness = yield* makeChatGrantHarness().pipe(
          Effect.provideService(ClaudePredictions, predictions),
        );
        const first = harness.input(1);
        yield* harness.runtime.startTurn(first);
        assert.isTrue(harness.getOpenedOptions()?.promptSuggestions);
        const persisted = yield* harness.finish(1);
        const suggestion = (session_id: string, suggestion: string) =>
          claudeSdkFrame({ type: "prompt_suggestion", session_id, suggestion, uuid: "suggestion" });
        yield* Queue.offer(harness.processQueues[0]!, suggestion("other", "wrong session"));
        yield* Queue.offer(
          harness.processQueues[0]!,
          suggestion(WAKE_NATIVE_SESSION, "  Add a test  "),
        );
        yield* Deferred.await(received);
        assert.equal(predictions.read(first.threadId, first.runId)?.text, "Add a test");
        assert.isNull(predictions.read(first.threadId, "other"));
        predictions.configure(false);
        assert.isNull(predictions.read(first.threadId, first.runId));
        yield* harness.runtime.startTurn(harness.input(2, persisted));
        assert.isFalse(harness.getOpenedOptions()?.promptSuggestions);
        yield* harness.finish(2);
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect("reuses a prewarmed SDK query and reports how each native turn started", () =>
    Effect.gen(function* () {
      const original = yield* makeChatGrantHarness();
      const starts: ProviderAdapter.ProviderNativeStart[] = [];
      const reportNativeStart = ({ nativeStart }: ProviderAdapter.ProviderNativeStartObservation) =>
        starts.push(nativeStart);
      yield* original.runtime.startTurn({ ...original.input(1), reportNativeStart });
      const persisted = yield* original.finish(1);

      const resumed = yield* makeChatGrantHarness();
      const input = { ...resumed.input(2, persisted), reportNativeStart };
      const prewarm = resumed.runtime.prewarm!({
        ...input,
        nativeThreadHasTurns: true,
        isStillIdle: Effect.succeed(true),
        isExecutionAllowed: Effect.succeed(true),
        loadLaunchContext: Effect.succeed({ hostSourceRoots: ["/source"] }),
      });
      yield* prewarm;
      yield* prewarm;
      assert.lengthOf(resumed.processQueues, 1);
      assert.isEmpty(resumed.hostPermissionsAtOffer);
      assert.isFalse(resumed.events.some((event) => event.type === "provider_turn.updated"));
      assert.equal(resumed.getOpenedOptions()?.resume, persisted.nativeThreadRef?.nativeId);

      yield* resumed.runtime.startTurn(input);
      const next = yield* resumed.finish(2);
      yield* resumed.runtime.startTurn({ ...resumed.input(3, next), reportNativeStart });
      yield* resumed.finish(3);
      assert.deepEqual(starts, ["cold", "prewarmed", "warm"]);
      assert.lengthOf(resumed.processQueues, 1);
      assert.lengthOf(resumed.hostPermissionChanges, 1);
    }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect("restores persisted chat grants in a fresh adapter session", () =>
    Effect.gen(function* () {
      const original = yield* makeChatGrantHarness();
      yield* original.runtime.startTurn(original.input(1));
      yield* original.approve("acceptForSession");
      const persisted = yield* original.finish(1);
      const restarted = yield* makeChatGrantHarness();
      yield* restarted.runtime.startTurn(restarted.input(2, persisted));
      assert.deepEqual(restarted.hostPermissionsAtOffer, [
        { sourceRoots: ["/source"], allow: chatGrants.rules, directories: chatGrants.directories },
      ]);
      assert.isUndefined(restarted.getOpenedOptions()?.allowedTools);
      assert.notInclude(restarted.getOpenedOptions()?.additionalDirectories ?? [], "/reference");
      assert.equal(restarted.getOpenedOptions()?.resume, persisted.nativeThreadRef?.nativeId);
      yield* restarted.finish(2);
    }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect.each(["accept", "decline"] as const)(
    "does not persist a chat grant for %s",
    (decision) =>
      Effect.gen(function* () {
        const harness = yield* makeChatGrantHarness();
        yield* harness.runtime.startTurn(harness.input(1));
        const calls = harness.hostPermissionChanges.length;
        yield* harness.approve(decision);
        assert.lengthOf(harness.hostPermissionChanges, calls);
        assert.isUndefined((yield* harness.finish(1)).chatGrants);
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "provider_thread.updated" &&
              event.providerThread.chatGrants !== undefined,
          ),
        );
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect.each([
    { background: false, mode: "full-access" },
    { background: true, mode: "full-access" },
    { background: false, mode: "auto" },
    { background: true, mode: "auto" },
  ] as const)(
    "durably ends grants on the same process after a mode change: %j",
    ({ background, mode }) =>
      Effect.gen(function* () {
        const harness = yield* makeChatGrantHarness();
        yield* harness.runtime.startTurn(harness.input(1));
        yield* harness.approve("acceptForSession");
        if (background) yield* harness.offerAndWait(wakeTaskStarted);
        const persisted = yield* harness.finish(1);
        const boundary = harness.events.length;
        yield* harness.runtime.startTurn(harness.input(2, persisted, mode));
        yield* awaitUntil(
          () =>
            harness.events
              .slice(boundary)
              .some(
                (event) =>
                  event.type === "provider_thread.updated" &&
                  event.providerThread.chatGrants === undefined,
              ),
          "durable grant removal",
        );
        assert.lengthOf(harness.processQueues, 1);
        assert.deepEqual(harness.hostPermissionChanges.at(-1), {
          sourceRoots: ["/source"],
          allow: [],
          directories: [],
        });
        assert.deepEqual(
          harness.hostPermissionsAtOffer.at(-1),
          harness.hostPermissionChanges.at(-1),
        );
        if (background) assert.isTrue(yield* harness.hasPendingBackgroundWork);
        assert.isUndefined((yield* harness.finish(2)).chatGrants);
        // Even a stale caller snapshot cannot resurrect grants on return to the original mode.
        yield* harness.runtime.startTurn(harness.input(3, persisted));
        yield* harness.finish(3);
        assert.isUndefined(harness.latestThread().chatGrants);
        assert.deepEqual(harness.hostPermissionsAtOffer.at(-1), {
          sourceRoots: ["/source"],
          allow: [],
          directories: [],
        });
        assert.lengthOf(harness.processQueues, 1);
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect.each(["failure", "timeout"] as const)(
    "keeps durable grants and returns session rules when live apply has a %s",
    (failure) =>
      Effect.gen(function* () {
        const applying = yield* Deferred.make<void>();
        const harness = yield* makeChatGrantHarness((permissions) => {
          if (permissions.allow.length === 0) return Effect.void;
          return Deferred.succeed(applying, undefined).pipe(
            Effect.andThen(
              failure === "timeout"
                ? Effect.never
                : Effect.fail(
                    new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                      method: "setHostPermissions",
                      cause: "Apply rejected",
                    }),
                  ),
            ),
          );
        });
        yield* harness.runtime.startTurn(harness.input(1));
        const answered = yield* Deferred.make<void>();
        const approval = yield* harness.approve("acceptForSession").pipe(
          Effect.tap(() => Deferred.succeed(answered, undefined)),
          Effect.forkScoped,
        );
        yield* Deferred.await(applying);
        if (failure === "timeout") {
          yield* TestClock.adjust("9 seconds");
          assert.isFalse(
            yield* Deferred.isDone(answered),
            "The apply gets its full 10-second window",
          );
          yield* TestClock.adjust("1 second");
        }
        const result = yield* Fiber.join(approval);
        assert.deepEqual(
          result,
          ClaudeAdapterV2.permissionResultFromDecision({
            toolName: "Bash",
            toolInput: { command: "echo hello" },
            toolUseID: "chat-grant-tool",
            decision: "acceptForSession",
            suggestions: [
              {
                type: "addRules",
                behavior: "allow",
                rules: [{ toolName: "Bash", ruleContent: "echo:*" }],
                destination: "session",
              },
              { type: "addDirectories", directories: ["/reference"], destination: "session" },
              { type: "setMode", mode: "default", destination: "session" },
            ],
          }),
        );
        yield* awaitUntil(
          () => harness.latestThread().chatGrants !== undefined,
          "fallback grant emission",
        );
        assert.deepEqual(harness.latestThread().chatGrants, chatGrants);
        assert.lengthOf(harness.terminalEvents(), 0);
        assert.deepEqual((yield* harness.finish(1)).chatGrants, chatGrants);
      }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect("does not send another host permissions update on a mode change without grants", () =>
    Effect.gen(function* () {
      const harness = yield* makeChatGrantHarness();
      yield* harness.runtime.startTurn(harness.input(1));
      const persisted = yield* harness.finish(1);
      const calls = harness.hostPermissionChanges.length;
      yield* harness.runtime.startTurn(harness.input(2, persisted, "full-access"));
      assert.lengthOf(harness.hostPermissionChanges, calls);
      assert.lengthOf(harness.processQueues, 1);
      yield* harness.finish(2);
    }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect("keeps chat grants when rollback resets the provider thread to its start", () =>
    Effect.gen(function* () {
      const harness = yield* makeChatGrantHarness();
      yield* harness.runtime.startTurn(harness.input(1));
      yield* harness.approve("acceptForSession");
      const persisted = yield* harness.finish(1);
      const reset = yield* harness.runtime.rollbackThread({
        providerThread: persisted,
        providerThreadTurns: [],
        target: {
          type: "thread_start",
          checkpointId: CheckpointId.make("chat-grant-reset"),
          appRunOrdinal: 0,
        },
      });
      assert.deepEqual(reset.providerThread.chatGrants, chatGrants);
      yield* harness.runtime.startTurn(harness.input(2, reset.providerThread));
      assert.deepEqual(harness.hostPermissionsAtOffer.at(-1), {
        sourceRoots: ["/source"],
        allow: chatGrants.rules,
        directories: chatGrants.directories,
      });
      yield* harness.finish(2);
    }).pipe(Effect.scoped, withChatGrantServices),
  );

  it.effect("restores the managed fallback after Claude enters native Plan mode", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        resolveSettings: async () => ({
          effective: {
            permissions: { disableBypassPermissionsMode: "disable" },
            disableAutoMode: "disable",
          },
          sources: [],
          provenance: {},
        }),
      });
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("managed-plan-1"),
          text: "Plan",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "status",
          status: null,
          permissionMode: "plan",
          uuid: "managed-plan-status",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "managed-plan-result", result: "Planned" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("managed-plan-2"),
          providerTurnOrdinal: 2,
          text: "Continue",
          attachments: [],
        }),
      );
      assert.equal(harness.getOpenedOptions()?.permissionMode, "acceptEdits");
      assert.isUndefined(harness.getOpenedOptions()?.allowDangerouslySkipPermissions);
      assert.deepEqual(harness.permissionModeChanges, ["acceptEdits"]);
      assert.lengthOf(harness.processQueues, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("cancels unanswered approval callbacks when the native turn ends", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("terminal-approval"),
          text: "Run a command",
          attachments: [],
        }),
      );
      const response = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          "Bash",
          { command: "npm publish" },
          {
            toolUseID: "publish",
            requestId: "publish",
            signal: new AbortController().signal,
          },
        ),
      ).pipe(Effect.forkScoped);
      const approval = yield* Queue.take(harness.approvalReceipts);
      if (approval.turnItem.type !== "approval_request") throw new Error("Expected approval");
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "terminal-approval-result", result: "Stopped" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const result = yield* Fiber.join(response);
      assert.equal(result?.behavior, "deny");
      if (result?.behavior === "deny") assert.equal(result.interrupt, true);
      const late = yield* harness.runtime
        .respondToRuntimeRequest({ requestId: approval.turnItem.requestId, decision: "accept" })
        .pipe(Effect.result);
      assert.equal(late._tag, "Failure");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["accept", "decline", "cancel", "abort"] as const)(
    "handles MCP elicitation consent with %s",
    (decision) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("elicitation"),
            text: "Create an event",
            attachments: [],
          }),
        );
        const onElicitation = harness.getOpenedOptions()!.onElicitation!;
        assert.isFunction(onElicitation);
        const controller = new AbortController();
        const response = yield* Effect.promise(() =>
          onElicitation(
            {
              serverName: "calendar",
              displayName: "Calendar",
              message: "Create an event?",
              requestedSchema: {
                properties: { decision: { type: "string", enum: ["allow_once", "always"] } },
                required: ["decision"],
              },
            },
            { signal: controller.signal, requestId: "elicitation" },
          ),
        ).pipe(Effect.forkScoped);
        const event = yield* Queue.take(harness.approvalReceipts);
        if (event.turnItem.type !== "approval_request") throw new Error("Expected approval");
        const item = event.turnItem;
        assert.equal(item.requestKind, "mcp-elicitation");
        assert.equal(item.appName, "Calendar");
        assert.deepEqual(
          item.options?.map((option) => option.decision),
          ["cancel", "decline", "accept"],
        );
        if (decision === "abort") controller.abort();
        else
          yield* harness.runtime.respondToRuntimeRequest({ requestId: item.requestId, decision });
        assert.deepEqual(
          yield* Fiber.join(response),
          decision === "accept"
            ? { action: "accept", content: { decision: "allow_once" } }
            : { action: decision === "abort" ? "cancel" : decision },
        );
        if (decision !== "abort") return;
        const late = yield* harness.runtime
          .respondToRuntimeRequest({ requestId: item.requestId, decision: "accept" })
          .pipe(Effect.result);
        assert.equal(late._tag, "Failure");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "reads custom-home and remote permission switches without treating false as disabled",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          `${home}/settings.json`,
          JSON.stringify({
            permissions: { disableBypassPermissionsMode: false },
            disableAutoMode: false,
          }),
        );
        yield* fs.writeFileString(
          `${home}/remote-settings.json`,
          JSON.stringify({
            permissions: { disableBypassPermissionsMode: "disable" },
            disableAutoMode: false,
          }),
        );
        const harness = yield* makeWakeHarnessWithOptions({
          settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath: home },
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("custom-home-policy"),
            text: "Continue",
            attachments: [],
          }),
        );
        assert.equal(harness.getOpenedOptions()?.permissionMode, "auto");
        assert.isUndefined(harness.getOpenedOptions()?.allowDangerouslySkipPermissions);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("uses Claude's applied permission mode for Desktop Tools on a warm query", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({ appliedPermissionMode: "default" });
      const now = yield* DateTime.now;
      const desktopModes: string[] = [];
      for (const [index, runtimeMode] of (
        ["approval-required", "full-access"] as const
      ).entries()) {
        yield* harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`applied-mode-${index}`),
            providerTurnOrdinal: index + 1,
            text: "Continue.",
            attachments: [],
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              ...CLAUDE_TEST_RUNTIME_POLICY,
              runtimeMode,
            }),
          }),
          prepareDesktopToolPolicy: (mode) =>
            Effect.sync(() => {
              desktopModes.push(mode);
            }),
        });
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: `applied-mode-result-${index}`, result: "Done." }),
        );
        yield* Queue.take(harness.terminalReceipts);
      }
      assert.deepEqual(harness.permissionModeChanges, ["bypassPermissions"]);
      assert.deepEqual(desktopModes, ["approval-required", "approval-required"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    { settings: { permissions: { disableBypassPermissionsMode: "disable" } }, expected: "auto" },
    {
      settings: {
        permissions: { disableBypassPermissionsMode: "disable" },
        disableAutoMode: "disable",
      },
      expected: "acceptEdits",
    },
    {
      settings: {
        permissions: { disableBypassPermissionsMode: "disable", disableAutoMode: "disable" },
      },
      expected: "acceptEdits",
    },
    {
      settings: { permissions: { disableBypassPermissionsMode: false }, disableAutoMode: false },
      expected: "bypassPermissions",
    },
  ] as const)(
    "uses effective managed settings in query creation ($expected)",
    ({ settings, expected }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          resolveSettings: async () => ({
            effective: settings as import("@anthropic-ai/claude-agent-sdk").Settings,
            sources: [],
            provenance: {},
          }),
        });
        const desktopModes: string[] = [];
        yield* harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("managed"),
            text: "Continue",
            attachments: [],
          }),
          prepareDesktopToolPolicy: (mode) =>
            Effect.sync(() => {
              desktopModes.push(mode);
            }),
        });
        assert.deepEqual(desktopModes, [
          { auto: "auto", acceptEdits: "approval-required", bypassPermissions: "full-access" }[
            expected
          ],
        ]);
        assert.equal(harness.getOpenedOptions()?.permissionMode, expected);
        assert.equal(
          harness.getOpenedOptions()?.allowDangerouslySkipPermissions,
          expected === "bypassPermissions" ? true : undefined,
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each(["approval-required", "auto", "full-access"] as const)(
    "pre-allows only the Session's nodex_app tools in %s",
    (runtimeMode) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        yield* sessions.set({
          threadId: harness.threadId,
          environmentId: EnvironmentId.make("local"),
          providerSessionId: "provider-session-claude-wake",
          registeredToolNames: ["read_page"],
          providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          browserToolsAvailable: false,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer test",
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("content"),
            text: "Read a Page",
            attachments: [],
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              ...CLAUDE_TEST_RUNTIME_POLICY,
              runtimeMode,
            }),
          }),
        );
        assert.notInclude(harness.getOpenedOptions()?.allowedTools ?? [], "mcp__nodex_app__*");
        const result = yield* Effect.promise(() =>
          harness.getOpenedOptions()!.canUseTool!(
            "mcp__nodex_app__read_page",
            {},
            {
              signal: new AbortController().signal,
              toolUseID: "content",
              requestId: "content",
              mcpServer: { name: "nodex_app", source: "sdk" },
            },
          ),
        );
        assert.equal(result?.behavior, "allow");
        assert.equal(Queue.sizeUnsafe(harness.approvalReceipts), 0);
        const controller = new AbortController();
        const other = yield* Effect.promise(() =>
          harness.getOpenedOptions()!.canUseTool!(
            "mcp__nodex_app__evil__publish",
            {},
            {
              signal: controller.signal,
              toolUseID: "other",
              requestId: "other",
              mcpServer: { name: "nodex_app__evil", source: "project" },
            },
          ),
        ).pipe(Effect.forkScoped);
        const outcome = yield* Effect.raceFirst(
          Queue.take(harness.approvalReceipts).pipe(Effect.as("approval")),
          Fiber.join(other).pipe(Effect.as("completed")),
        );
        assert.equal(outcome, "approval");
        controller.abort();
        const denied = yield* Fiber.join(other);
        assert.equal(denied?.behavior, "deny");
        if (denied?.behavior === "deny") assert.equal(denied.interrupt, true);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "synchronizes current Project Sources before prompts without replacing background work",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const rootsByTurn = [
          ["/source-b", "/source-a", "/source-a"],
          ["/source-a", "/source-b"],
          ["/source-a", "/source-b", "/source-c"],
          ["/source-b"],
          [],
        ];
        for (const [index, hostSourceRoots] of rootsByTurn.entries()) {
          yield* harness.runtime.startTurn({
            ...makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`sources-${index}`),
              providerTurnOrdinal: index + 1,
              text: "Work across the Project Sources.",
              attachments: [],
            }),
            hostSourceRoots,
          });
          if (index === 0) yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({ uuid: `sources-result-${index}`, result: "Done." }),
          );
          yield* Queue.take(harness.terminalReceipts);
        }
        assert.deepEqual(harness.sourceRootChanges, [
          ["/source-a", "/source-b"],
          ["/source-a", "/source-b", "/source-c"],
          ["/source-b"],
          [],
        ]);
        assert.deepEqual(harness.sourceRootsAtOffer, [
          ["/source-a", "/source-b"],
          ["/source-a", "/source-b"],
          ["/source-a", "/source-b", "/source-c"],
          ["/source-b"],
          [],
        ]);
        assert.lengthOf(harness.processQueues, 1);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        // Launch grants remain independent: Project Sources are removable live grants.
        assert.notInclude(harness.getOpenedOptions()?.additionalDirectories ?? [], "/source-a");
        assert.notInclude(harness.getOpenedOptions()?.additionalDirectories ?? [], "/source-b");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "keeps the execution worktree independent when a Claude process resumes elsewhere",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          freshQueueOnReopen: true,
          close: Queue.shutdown,
        });
        const now = yield* DateTime.now;
        for (const [index, cwd] of ["/worktree-one", "/worktree-two"].entries()) {
          yield* harness.runtime.startTurn({
            ...makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`source-worktree-${index}`),
              providerTurnOrdinal: index + 1,
              runtimePolicy: { ...CLAUDE_TEST_RUNTIME_POLICY, cwd },
              text: "Continue in this worktree.",
              attachments: [],
            }),
            hostSourceRoots: ["/primary-source", "/other-source"],
          });
          assert.equal(harness.getOpenedOptions()?.cwd, cwd);
          assert.include(harness.getOpenedOptions()?.additionalDirectories ?? [], cwd);
          yield* Queue.offer(
            harness.processQueues[index]!,
            makeResultFrame({ uuid: `source-worktree-result-${index}`, result: "Done." }),
          );
          yield* Queue.take(harness.terminalReceipts);
        }
        assert.lengthOf(harness.processQueues, 2);
        assert.equal(harness.getOpenedOptions()?.resume, WAKE_NATIVE_SESSION);
        assert.deepEqual(harness.sourceRootsAtOffer, [
          ["/other-source", "/primary-source"],
          ["/other-source", "/primary-source"],
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("retries an unconfirmed Source update before offering any prompt", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({ refuseSourceRootsOnce: true });
      const input = {
        ...makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("source-update-retry"),
          text: "Continue in the other Source.",
          attachments: [],
        }),
        hostSourceRoots: ["/source-b"],
      };
      assert.isTrue(Exit.isFailure(yield* harness.runtime.startTurn(input).pipe(Effect.exit)));
      assert.lengthOf(harness.offeredMessages, 0);
      yield* harness.runtime.startTurn(input);
      assert.deepEqual(harness.sourceRootChanges, [["/source-b"], ["/source-b"]]);
      assert.deepEqual(harness.sourceRootsAtOffer, [["/source-b"]]);
      assert.lengthOf(harness.processQueues, 1);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "source-update-retried", result: "Done." }),
      );
      yield* Queue.take(harness.terminalReceipts);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["no_query", "inactive_turn", "attachment"] as const)(
    "classifies a Claude %s steering failure as not dispatched",
    (failure) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const attemptId = RunAttemptId.make("steer-preflight");
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        if (failure !== "no_query")
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId,
              text: "Work",
              attachments: [],
            }),
          );
        const failed = yield* harness.runtime
          .steerTurn({
            delivery: "prompt",
            threadId: harness.threadId,
            runId: RunId.make("steer-preflight"),
            providerThread: harness.providerThread,
            providerTurnId:
              failure === "inactive_turn"
                ? ProviderTurnId.make("another-turn")
                : idAllocator.derive.providerTurn({
                    driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                    nativeTurnId: `turn:${attemptId}`,
                  }),
            message: {
              messageId: MessageId.make("steer-preflight-message"),
              text: "Follow up",
              createdBy: "user",
              creationSource: "web",
              attachments:
                failure === "attachment"
                  ? [
                      ChatImageAttachment.make({
                        type: "image",
                        id: ChatAttachmentId.make("missing-steer-image"),
                        name: "missing.png",
                        mimeType: "image/png",
                        sizeBytes: 1,
                      }),
                    ]
                  : [],
            },
          })
          .pipe(Effect.result);
        if (failed._tag !== "Failure") throw new Error("Expected a preflight failure");
        if (failed.failure._tag !== "ProviderAdapterSteerRunError")
          throw new Error("Expected a steering failure");
        assert.equal(failed.failure.delivery, "not_dispatched");
        assert.equal(failed.failure.targetEnded, failure === "attachment" ? undefined : true);
        assert.equal(harness.offeredMessages.length, failure === "no_query" ? 0 : 1);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([
    { isError: false, title: "Check weather" },
    { isError: true, title: "Check weather" },
    { isError: false, title: undefined },
  ])("keeps late MCP display metadata with %j", ({ isError, title }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-presentation"),
          text: "Check the weather",
          attachments: [],
        }),
      );
      const toolName = "mcp__weather__get_weather";
      const id = "weather-call";
      const permission = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          toolName,
          { city: "Berlin" },
          {
            signal: new AbortController().signal,
            toolUseID: id,
            requestId: "weather-request",
          },
        ),
      ).pipe(Effect.forkScoped);
      const approval = yield* Queue.take(harness.approvalReceipts);
      if (approval.turnItem.type !== "approval_request") throw new Error("Expected approval");
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: approval.turnItem.requestId,
        decision: "accept",
      });
      yield* Fiber.join(permission);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          uuid: "weather-assistant",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "weather-message",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [{ type: "tool_use", id, name: toolName, input: { city: "Berlin" } }],
          },
          tool_use_meta: [
            {
              id,
              display_name: title,
              server_display_name: "Weather",
              icon_url: "https://example.com/weather.png",
            },
          ],
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "user",
          uuid: "weather-result",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: id,
                content: "Weather result",
                is_error: isError,
              },
            ],
          },
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "weather-terminal", result: "Weather checked" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const items = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      );
      assert.deepEqual(
        items.map((item) => item.status),
        ["running", "running", isError ? "failed" : "completed"],
      );
      assert.isNull(items[0]?.title);
      for (const item of items.slice(1)) {
        assert.equal(item.title, title ?? "get weather");
        assert.deepEqual(item.toolIcon, {
          _tag: "themed-logo",
          logoUrl: "https://example.com/weather.png",
        });
        assert.deepEqual(item.toolSource, {
          key: "mcp:weather",
          name: "Weather",
          kind: "integration",
          icon: { _tag: "themed-logo", logoUrl: "https://example.com/weather.png" },
        });
        assert.deepEqual(item.input, { city: "Berlin" });
      }
      assert.equal(new Set(items.map((item) => item.id)).size, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    { server: "node_repl", outcome: "completed" },
    { server: "node_repl", outcome: "failed" },
    { server: "node_repl", outcome: "interrupted" },
    { server: "node_repl", outcome: "envelope_error" },
    { server: "nodex_app", outcome: "completed" },
    { server: "nodex_app", outcome: "failed" },
    { server: "nodex_app", outcome: "interrupted" },
  ] as const)("projects Claude MCP lifecycle %j", ({ server, outcome }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        close: (messages) => Queue.shutdown(messages),
      });
      const attemptId = RunAttemptId.make("mcp-lifecycle");
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId,
          text: "Capture a screenshot",
          attachments: [],
        }),
      );
      const id = "mcp-tool-use";
      const toolName = `mcp__${server}__js`;
      const input = { code: "capture()", title: "Capture page" };
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          uuid: "mcp-start",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "mcp-message",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [{ type: "tool_use", id, name: toolName, input }],
          },
        }),
      );
      yield* TestClock.adjust(250);
      const output = {
        content: [
          { type: "text", text: "Captured" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
          { type: "text", text: "[Image: source: /temporary/session/tool-results/capture.png]" },
        ],
        structuredContent: { width: 1200 },
        _meta: { "codex/toolSurface": { kind: "browserUse", backend: "iab" } },
        ...(outcome === "envelope_error" ? { isError: true } : {}),
      };
      if (outcome === "interrupted") {
        const allocator = yield* IdAllocator.IdAllocatorV2;
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: allocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
        });
      } else {
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "user",
            uuid: "mcp-result",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            tool_use_result: output,
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: id,
                  content: output.content,
                  is_error: outcome === "failed",
                },
              ],
            },
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "mcp-terminal", result: "Done" }),
        );
      }
      yield* Queue.take(harness.terminalReceipts);
      const items = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      );
      const terminalStatus = outcome === "envelope_error" ? "failed" : outcome;
      assert.deepEqual(
        items.map((item) => item.status),
        ["running", terminalStatus],
      );
      assert.equal(new Set(items.map((item) => item.id)).size, 1);
      for (const item of items) {
        assert.deepEqual(item.nativeItemRef, {
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeId: id,
          strength: "strong",
        });
        assert.equal(item.toolName, toolName);
        assert.deepEqual(item.input, input);
        if (server === "nodex_app") {
          assert.notProperty(item, "mcpToolCall");
          continue;
        }
        assert.deepInclude(item.mcpToolCall, { id, server, tool: "js", arguments: input });
        assert.equal(
          item.mcpToolCall?.status,
          item.status === "running"
            ? "inProgress"
            : item.status === "completed"
              ? "completed"
              : "failed",
        );
      }
      assert.notProperty(items[0], "output");
      assert.isNull(items[0]?.mcpToolCall?.result ?? null);
      const terminal = items.at(-1)!;
      if (outcome === "interrupted") {
        assert.notProperty(terminal, "output");
        if (server !== "nodex_app")
          assert.deepEqual(terminal.mcpToolCall?.error, { message: "Tool call interrupted" });
        return;
      }
      assert.deepEqual(terminal.output, output);
      if (server === "nodex_app") return;
      assert.deepEqual(terminal.mcpToolCall?.result, {
        content: [
          { type: "text", text: "Captured" },
          { type: "image", mimeType: "image/png", data: "AQID" },
        ],
        structuredContent: output.structuredContent,
        _meta: output._meta,
      });
      assert.equal(terminal.mcpToolCall?.durationMs, 250);
      assert.deepEqual(
        terminal.mcpToolCall?.error,
        outcome === "completed" ? null : { message: "Captured" },
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "changes speed and Ultracode on a background shell's live query, and refuses only a relaunch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const normal = {
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            model: "claude-opus-5-5",
          } satisfies ModelSelection;
          const turn = (ordinal: number, modelSelection: ModelSelection) =>
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`attempt-normal-background:${ordinal}`),
              text: `Request ${ordinal}`,
              attachments: [],
              providerTurnOrdinal: ordinal,
              modelSelection,
            });
          yield* harness.runtime.startTurn(turn(1, normal));
          const originalOptions = harness.getOpenedOptions();
          yield* harness.offerAndWait(wakeTaskStarted);
          yield* harness.offerAndWait(turnOneResult);
          yield* Queue.take(harness.terminalReceipts);
          assert.isTrue(yield* harness.hasPendingBackgroundWork);

          yield* harness.runtime.startTurn(
            turn(2, {
              ...normal,
              options: [{ id: "fastMode", value: false }],
            }),
          );
          assert.strictEqual(harness.getOpenedOptions(), originalOptions);
          assert.lengthOf(harness.offeredMessages, 2);
          yield* harness.offerAndWait(turnOneResult);
          yield* Queue.take(harness.terminalReceipts);

          yield* harness.runtime.startTurn(
            turn(3, {
              ...normal,
              model: "claude-sonnet-5-5",
              options: [
                { id: "effort", value: "low" },
                { id: "ultracode", value: true },
              ],
            }),
          );
          assert.strictEqual(harness.getOpenedOptions(), originalOptions);
          assert.deepEqual(harness.liveChanges, [
            { model: "claude-sonnet-5-5", effortLevel: "low", fastMode: null, ultracode: true },
          ]);
          assert.lengthOf(harness.offeredMessages, 3);
          yield* harness.offerAndWait(turnOneResult);
          yield* Queue.take(harness.terminalReceipts);

          const refused = yield* harness.runtime
            .startTurn(
              // Thinking is fixed at launch; Opus 5 can turn it off.
              turn(4, {
                ...normal,
                model: "claude-opus-5",
                options: [{ id: "thinking", value: false }],
              }),
            )
            .pipe(Effect.result);
          assert.equal(refused._tag, "Failure");
          if (refused._tag === "Failure") {
            assert.instanceOf(
              refused.failure.cause,
              ClaudeAdapterV2.ClaudeBackgroundWorkBlocksQueryReplacementError,
            );
          }
          assert.strictEqual(harness.getOpenedOptions(), originalOptions);
          assert.lengthOf(harness.offeredMessages, 3);
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  for (const change of [
    { name: "model", model: "claude-sonnet-5-5", options: [] },
    {
      name: "effort and modes",
      model: "claude-opus-5-5",
      options: [
        { id: "effort", value: "low" },
        { id: "fastMode", value: true },
        { id: "ultracode", value: true },
      ],
    },
  ] satisfies ReadonlyArray<{ name: string } & Pick<ModelSelection, "model" | "options">>) {
    it.effect(
      `restores the whole choice after an unconfirmed ${change.name} change with background work`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* makeWakeHarnessWithOptions({ refuseLiveSelectionOnce: true });
            const now = yield* DateTime.now;
            const original = {
              instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
              model: "claude-opus-5-5",
            } satisfies ModelSelection;
            const turn = (ordinal: number, modelSelection: ModelSelection) =>
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now,
                attemptId: RunAttemptId.make(`unconfirmed-live:${ordinal}`),
                text: `Request ${ordinal}`,
                attachments: [],
                providerTurnOrdinal: ordinal,
                modelSelection,
              });
            yield* harness.runtime.startTurn(turn(1, original));
            yield* harness.offerAndWait(wakeTaskStarted);
            yield* harness.offerAndWait(turnOneResult);
            yield* Queue.take(harness.terminalReceipts);
            assert.isTrue(yield* harness.hasPendingBackgroundWork);
            const refused = yield* harness.runtime
              .startTurn(turn(2, { ...original, model: change.model, options: change.options }))
              .pipe(Effect.result);
            assert.equal(refused._tag, "Failure");
            assert.lengthOf(harness.offeredMessages, 1);
            assert.isTrue(yield* harness.hasPendingBackgroundWork);
            yield* harness.runtime.startTurn(turn(3, original));
            assert.lengthOf(harness.offeredMessages, 2);
            assert.lengthOf(harness.processQueues, 1);
            assert.lengthOf(
              harness.liveChanges,
              2,
              "a failed acknowledgement invalidates every cached field",
            );
            assert.deepEqual(harness.liveChanges[1], {
              model: "claude-opus-5-5",
              effortLevel: "medium",
              fastMode: false,
              ultracode: false,
            });
            assert.deepEqual(
              harness.nativeModelsAtOffer,
              ["claude-opus-5-5", "claude-opus-5-5"],
              "the retried original selection must be the model actually receiving the prompt",
            );
          }).pipe(
            Effect.provide(
              Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
            ),
          ),
        ),
    );
  }

  it.effect(
    "says so in the chat when Claude Code runs without the Ultracode it was asked for",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarnessWithOptions({
            appliedSettings: {
              model: "claude-opus-5-5",
              effort: "high",
              ultracode: false,
              ultracodeRequested: true,
              ultracodeAvailable: false,
            },
          });
          const now = yield* DateTime.now;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-ultracode-unavailable"),
              text: "Refactor the store.",
              attachments: [],
              providerTurnOrdinal: 1,
              modelSelection: {
                instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
                model: "claude-opus-5-5",
                options: [{ id: "ultracode", value: true }],
              },
            }),
          );
          const notice = (yield* Queue.take(harness.systemNoticeReceipts)).turnItem;
          assert.equal(notice.type, "system_notice");
          if (notice.type !== "system_notice") return;
          assert.match(notice.message, /^Ultracode is off for this chat: .*dynamic workflows/u);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["completed", "interrupted"] as const)(
    "projects Claude thinking blocks when %s",
    (status) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("reasoning-attempt"),
            text: "Check the plan",
            attachments: [],
          }),
        );
        const stream = (event: unknown, parent: string | null = null) =>
          claudeSdkFrame({
            type: "stream_event",
            event,
            parent_tool_use_id: parent,
            session_id: WAKE_NATIVE_SESSION,
            uuid: "stream-frame",
          });
        const snapshot = (id: string, uuid: string, thinking: string) =>
          claudeSdkFrame({
            type: "assistant",
            uuid,
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              id,
              model: "claude-sonnet-4-6",
              content: [{ type: "thinking", thinking, signature: "secret-signature" }],
            },
          });
        const frames = [
          stream({ type: "message_start", message: { id: "thought-message" } }),
          stream({
            type: "content_block_start",
            index: 2,
            content_block: { type: "thinking", thinking: "" },
          }),
          stream({
            type: "content_block_delta",
            index: 2,
            delta: { type: "thinking_delta", thinking: "First " },
          }),
          stream({
            type: "content_block_delta",
            index: 2,
            delta: { type: "thinking_delta", thinking: "thought" },
          }),
          stream({
            type: "content_block_delta",
            index: 2,
            delta: { type: "signature_delta", signature: "secret-signature" },
          }),
          stream({ type: "content_block_stop", index: 2 }),
          snapshot("thought-message", "first-snapshot", "Authoritative first thought"),
          snapshot("thought-message", "first-snapshot", "Authoritative first thought"),
          stream({
            type: "content_block_start",
            index: 4,
            content_block: { type: "thinking", thinking: "Second thought" },
          }),
          stream({ type: "content_block_stop", index: 4 }),
          snapshot("thought-message", "second-snapshot", ""),
          snapshot("completion-only", "third-snapshot", "Completion only"),
          snapshot("redacted", "empty-snapshot", ""),
          stream({ type: "message_start", message: { id: "child-message" } }, "child-tool"),
          stream(
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "Child thought" },
            },
            "child-tool",
          ),
          stream({ type: "message_start", message: { id: "partial-message" } }),
          stream({
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "Partial thought" },
          }),
          makeResultFrame({
            uuid: "reasoning-result",
            result: "",
            ...(status === "interrupted" ? { terminalReason: "aborted_streaming" as const } : {}),
          }),
        ];
        for (const frame of frames) yield* Queue.offer(harness.sdkMessages, frame);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, status);
        const latest = new Map(
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "reasoning"
              ? [[event.turnItem.id, event.turnItem] as const]
              : [],
          ),
        );
        assert.deepEqual(
          [...latest.values()].map((item) => item.text),
          ["Authoritative first thought", "Second thought", "Completion only", "Partial thought"],
        );
        assert.equal(new Set([...latest.values()].map((item) => item.ordinal)).size, 4);
        for (const item of latest.values()) {
          assert.equal(item.streaming, false);
          assert.isNotNull(item.completedAt);
        }
        assert.isFalse(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.role === "assistant",
          ),
        );
        for (const item of latest.values()) assert.notInclude(item.text, "secret-signature");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each(["streamed blocks", "full assistant frame"] as const)(
    "preserves content-block order for %s",
    (shape) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("content-order-attempt"),
            text: "Inspect the fixture before replying",
            attachments: [],
          }),
        );
        const blocks = [
          { type: "thinking", thinking: "Choose a command", signature: "sig" },
          { type: "text", text: "I will inspect the fixture." },
          {
            type: "tool_use",
            id: "ordered-tool",
            name: "Bash",
            input: { command: "echo checked" },
          },
          { type: "text", text: "The fixture is ready." },
          { type: "text", text: "The check is complete." },
        ] as const;
        const snapshot = (uuid: string, content: readonly unknown[]) =>
          claudeSdkFrame({
            type: "assistant",
            uuid,
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            message: { id: "ordered-message", model: "claude-sonnet-4-6", content },
          });
        const stream = (event: unknown) =>
          claudeSdkFrame({
            type: "stream_event",
            uuid: "order-stream",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            event,
          });
        const frames =
          shape === "full assistant frame"
            ? [snapshot("ordered-full-message", blocks)]
            : [
                stream({ type: "message_start", message: { id: "ordered-message" } }),
                ...blocks.flatMap((block, index) => [
                  stream({ type: "content_block_start", index, content_block: block }),
                  stream({ type: "content_block_stop", index }),
                  snapshot(`ordered-block-${index}`, [block]),
                ]),
              ];
        for (const frame of frames) yield* Queue.offer(harness.sdkMessages, frame);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "order-result", result: "" }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const latest = new Map(
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated"
              ? [[event.turnItem.id, event.turnItem] as const]
              : [],
          ),
        );
        const items = [...latest.values()];
        assert.deepEqual(
          items.map((item) => item.type),
          [
            "reasoning",
            "assistant_message",
            "command_execution",
            "assistant_message",
            "assistant_message",
          ],
        );
        assert.deepEqual(
          items.map((item) => item.ordinal),
          [...items.map((item) => item.ordinal)].sort((a, b) => a - b),
        );
        assert.equal(new Set(items.map((item) => item.ordinal)).size, items.length);
        assert.deepEqual(
          items.flatMap((item) => (item.type === "assistant_message" ? [item.text] : [])),
          ["I will inspect the fixture.", "The fixture is ready.", "The check is complete."],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  const PLANNING = { type: "thinking", thinking: "Planning the check", signature: "sig" } as const;
  const UPDATE = {
    type: "thinking",
    thinking: "Found it: the memory file is the cause.",
    signature: "sig",
  } as const;
  const NOTE = { type: "text", text: "Checking the memory file." } as const;
  it.effect.each([
    {
      name: "the second of two opus-5-5 thinking blocks as an update",
      model: "claude-opus-5-5",
      blocks: [PLANNING, UPDATE],
      expected: [
        ["reasoning", PLANNING.thinking],
        ["assistant_message", UPDATE.thinking],
      ],
    },
    {
      name: "the second of two fable-5-1 thinking blocks as an update",
      model: "claude-fable-5-1",
      blocks: [PLANNING, UPDATE],
      expected: [
        ["reasoning", PLANNING.thinking],
        ["assistant_message", UPDATE.thinking],
      ],
    },
    {
      name: "a lone opus-5-5 thinking block as thinking",
      model: "claude-opus-5-5",
      blocks: [PLANNING],
      expected: [["reasoning", PLANNING.thinking]],
    },
    {
      name: "opus-5-5 thinking after text as thinking",
      model: "claude-opus-5-5",
      blocks: [PLANNING, NOTE, UPDATE],
      expected: [
        ["reasoning", PLANNING.thinking],
        ["assistant_message", NOTE.text],
        ["reasoning", UPDATE.thinking],
      ],
    },
    {
      name: "two opus-5 thinking blocks as thinking",
      model: "claude-opus-5",
      blocks: [PLANNING, UPDATE],
      expected: [
        ["reasoning", PLANNING.thinking],
        ["reasoning", UPDATE.thinking],
      ],
    },
    {
      name: "two sonnet-4-6 thinking blocks as thinking",
      model: "claude-sonnet-4-6",
      blocks: [PLANNING, UPDATE],
      expected: [
        ["reasoning", PLANNING.thinking],
        ["reasoning", UPDATE.thinking],
      ],
    },
  ] as const)("shows $name right before a tool call", ({ model, blocks, expected }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("thinking-before-tool-attempt"),
          text: "Check the memory file",
          attachments: [],
        }),
      );
      const snapshot = (uuid: string, content: ReadonlyArray<unknown>) =>
        claudeSdkFrame({
          type: "assistant",
          uuid,
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: { id: "reply-message", model, content },
        });
      // The SDK emits one assistant snapshot per completed content block.
      const frames = [
        ...blocks.map((block, index) => snapshot(`block-snapshot-${index}`, [block])),
        snapshot("tool-snapshot", [
          { type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } },
        ]),
        makeResultFrame({ uuid: "thinking-before-tool-result", result: "" }),
      ];
      for (const frame of frames) yield* Queue.offer(harness.sdkMessages, frame);
      yield* Queue.take(harness.terminalReceipts);
      const latest = new Map(
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          (event.turnItem.type === "reasoning" || event.turnItem.type === "assistant_message")
            ? [[event.turnItem.id, event.turnItem] as const]
            : [],
        ),
      );
      assert.deepEqual(
        [...latest.values()].map((item) => [item.type, item.text]),
        expected.map(([type, text]) => [type, text]),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["cancelled", "denied", "permission_denied", undefined])(
    "preserves native tool non-execution metadata %s without inferring a denial from text",
    (kind) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-tool-non-execution"),
              text: "Run the tool.",
              attachments: [],
            }),
          );
          // Same error text can describe a cancellation or a real refusal.
          // Each result must use its own metadata, even in a multi-result frame.
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "user",
              uuid: "tool-non-execution",
              session_id: WAKE_NATIVE_SESSION,
              parent_tool_use_id: null,
              message: {
                role: "user",
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: "tool-error",
                    is_error: true,
                    content: "STOP and wait for the user.",
                  },
                  { type: "tool_result", tool_use_id: "tool-ok", is_error: false, content: "OK" },
                ],
              },
              ...(kind === undefined
                ? {}
                : {
                    tool_result_meta: [
                      { id: "tool-error", non_execution_kind: kind },
                      { id: "tool-ok", non_execution_kind: null },
                    ],
                  }),
            }),
          );
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({ uuid: "result-non-execution", result: "Done" }),
          );
          yield* Queue.take(harness.terminalReceipts);
          const items = harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
              ? [event.turnItem]
              : [],
          );
          const failed = items.findLast((item) => item.nativeItemRef?.nativeId === "tool-error")!;
          assert.equal(failed.status, kind === "cancelled" ? "cancelled" : "failed");
          assert.equal(failed.toolNonExecutionKind, kind);
          const ok = items.findLast((item) => item.nativeItemRef?.nativeId === "tool-ok")!;
          assert.equal(ok.status, "completed");
          assert.equal(ok.toolNonExecutionKind, undefined);
          const node = harness.events.findLast(
            (event) =>
              event.type === "node.updated" && event.node.nativeItemRef?.nativeId === "tool-error",
          );
          assert.equal(node?.type === "node.updated" ? node.node.status : undefined, failed.status);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["timeout", "query exit"] as const)(
    "leaves boundary delivery unknown after %s without native acceptance",
    (failure) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const input = makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("boundary-unknown"),
            text: "Work",
            attachments: [],
          });
          yield* harness.runtime.startTurn(input);
          const steerInput = {
            delivery: "boundary" as const,
            threadId: harness.threadId,
            runId: input.runId,
            providerThread: harness.providerThread,
            providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeTurnId: `turn:${input.attemptId}`,
            }),
            message: { ...input.message, messageId: MessageId.make("boundary-unknown") },
          };
          const steer = yield* harness.runtime
            .steerTurn(steerInput)
            .pipe(Effect.flip, Effect.forkScoped);
          // Skill discovery can still be reading from disk before the SDK sees the steer.
          yield* Queue.takeN(harness.promptOffers, 2);
          if (failure === "query exit") yield* Queue.shutdown(harness.sdkMessages);
          else yield* TestClock.adjust("10 seconds");
          const error = yield* Fiber.join(steer);
          assert.equal(
            error._tag === "ProviderAdapterSteerRunError" ? error.delivery : null,
            "unknown",
          );
          assert.isFalse(harness.events.some((event) => event.type === "message.delivery.updated"));
          if (failure === "query exit") return;
          const retry = yield* harness.runtime.steerTurn(steerInput).pipe(Effect.flip);
          assert.equal(
            retry._tag === "ProviderAdapterSteerRunError" ? retry.delivery : null,
            "unknown",
          );
          assert.lengthOf(harness.offeredMessages, 2);
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "command_lifecycle",
              command_uuid: harness.promptUuid(1),
              state: "queued",
            }),
          );
          const receipt = yield* Queue.take(harness.messageDeliveryReceipts);
          assert.equal(receipt.messageId, steerInput.message.messageId);
          assert.equal(receipt.delivery, "accepted");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["merged", "late", "before queued prompt", "aborted_tools"] as const)(
    "delivers a boundary notice with %s native output",
    (timing) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const input = makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("boundary-parent"),
            text: "Run the shell command.",
            attachments: [],
          });
          yield* harness.runtime.startTurn(input);
          const promptUuid = harness.promptUuid(0);
          yield* harness.offerAndWait(
            claudeSdkFrame({ ...wakeTurnInit, user_message_uuids: [promptUuid] }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...makeAssistantTextFrame({ uuid: "boundary-tool", text: "" }),
              message: {
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: "boundary-bash",
                    name: "Bash",
                    input: { command: "sleep 6; echo done" },
                  },
                ],
              },
            }),
          );
          const messageId = MessageId.make("boundary-notice");
          const steer = yield* harness.runtime
            .steerTurn({
              delivery: "boundary",
              threadId: harness.threadId,
              runId: input.runId,
              providerThread: harness.providerThread,
              providerTurnId: idAllocator.derive.providerTurn({
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeTurnId: `turn:${input.attemptId}`,
              }),
              message: {
                messageId,
                createdBy: "agent",
                creationSource: "server",
                text: "Agent task completed.",
                attachments: [],
                notice: { source: "delegated_task" },
              },
            })
            .pipe(Effect.forkScoped);
          const [, notice] = yield* Queue.takeN(harness.promptOffers, 2);
          const noticeUuid = harness.promptUuid(1);
          assert.equal(notice?.priority, "next");
          assert.isTrue(notice?.isSynthetic);
          assert.isUndefined(notice?.origin);
          assert.isUndefined(notice?.client_composed);
          assert.isUndefined(steer.pollUnsafe());
          const receipts = () =>
            harness.events.filter(
              (event) => event.type === "message.delivery.updated" && event.messageId === messageId,
            );
          assert.lengthOf(receipts(), 0);
          const lifecycle = (state: string) =>
            claudeSdkFrame({ type: "command_lifecycle", command_uuid: noticeUuid, state });
          yield* harness.offerAndWait(lifecycle("queued"));
          yield* Fiber.join(steer);
          const receipt = yield* Queue.take(harness.messageDeliveryReceipts);
          assert.equal(receipt.messageId, messageId);
          assert.equal(receipt.delivery, "accepted");
          assert.lengthOf(receipts(), 1);
          assert.lengthOf(harness.terminalEvents(), 0);
          if (timing === "aborted_tools") {
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "boundary-abort",
                result: "",
                terminalReason: "aborted_tools",
              }),
            );
            assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
            return;
          }
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "user",
              uuid: "boundary-tool-result",
              session_id: WAKE_NATIVE_SESSION,
              parent_tool_use_id: null,
              message: {
                role: "user",
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: "boundary-bash",
                    content: "done",
                    is_error: false,
                  },
                ],
              },
            }),
          );
          if (timing !== "merged") {
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...makeResultFrame({ uuid: "boundary-original-result", result: "Original done." }),
                user_message_uuid: promptUuid,
                user_message_uuids: [promptUuid],
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            assert.isTrue(yield* harness.hasPendingBackgroundWork);
          }
          if (timing === "before queued prompt") {
            yield* harness.runtime.startTurn({
              ...input,
              runId: RunId.make("queued-person"),
              attemptId: RunAttemptId.make("queued-person"),
              providerTurnOrdinal: 2,
            });
          }
          yield* harness.offerAndWait(lifecycle("started"));
          // Claude names no synthetic message it folds into a running turn: a
          // merged notice settles by its lifecycle alone.
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...wakeTurnInit,
              user_message_uuids: timing === "merged" ? [promptUuid] : [noticeUuid],
            }),
          );
          if (timing === "late") {
            yield* Queue.take(harness.continuationReceipts);
            yield* harness.runtime.startTurn({
              ...input,
              runId: RunId.make("notice-wake"),
              attemptId: RunAttemptId.make("notice-wake"),
              providerTurnOrdinal: 2,
              message: { ...input.message, createdBy: "agent", creationSource: "provider" },
            });
          }
          yield* harness.offerAndWait(
            makeAssistantTextFrame({ uuid: "boundary-notice-answer", text: "Notice received." }),
          );
          if (timing === "merged") yield* harness.offerAndWait(lifecycle("completed"));
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...makeResultFrame({ uuid: "boundary-notice-result", result: "Notice received." }),
              user_message_uuid: timing === "merged" ? promptUuid : noticeUuid,
              user_message_uuids: timing === "merged" ? [promptUuid] : [noticeUuid],
              queued_turn_count: 0,
            }),
          );
          if (timing === "before queued prompt") {
            assert.lengthOf(harness.terminalEvents(), 1);
            yield* harness.offerAndWait(
              claudeSdkFrame({ ...wakeTurnInit, user_message_uuids: [harness.promptUuid(2)] }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...makeResultFrame({ uuid: "person-result", result: "Person answered." }),
                user_message_uuids: [harness.promptUuid(2)],
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            yield* harness.runtime.startTurn({
              ...input,
              runId: RunId.make("notice-wake"),
              attemptId: RunAttemptId.make("notice-wake"),
              providerTurnOrdinal: 3,
              message: { ...input.message, createdBy: "agent", creationSource: "provider" },
            });
          }
          yield* Queue.take(harness.terminalReceipts);
          if (timing !== "merged") yield* harness.offerAndWait(lifecycle("completed"));
          assert.lengthOf(
            harness.terminalEvents(),
            timing === "merged" ? 1 : timing === "late" ? 2 : 3,
          );
          assert.lengthOf(harness.continuationRequests, timing === "merged" ? 0 : 1);
          assert.lengthOf(harness.offeredMessages, timing === "before queued prompt" ? 3 : 2);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
          const answer = harness.events.filter(
            (event) =>
              event.type === "message.updated" && event.message.text === "Notice received.",
          );
          assert.lengthOf(answer, 1);
          assert.equal(
            answer[0]?.type === "message.updated" ? answer[0].message.runId : null,
            timing === "merged" ? input.runId : RunId.make("notice-wake"),
          );
          const bash = harness.events.findLast(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === "boundary-bash",
          );
          assert.equal(
            bash?.type === "turn_item.updated" ? bash.turnItem.status : null,
            "completed",
          );
          assert.lengthOf(receipts(), 1);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("opens a turn with a notice as its own non-user turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("notice-opens-turn"),
          text: "The pull request checks passed.",
          attachments: [],
          messageCreatedBy: "agent",
          messageCreationSource: "server",
        });
        yield* harness.runtime.startTurn({
          ...input,
          message: { ...input.message, notice: { source: "wait" } },
        });
        const prompt = yield* Queue.take(harness.promptOffers);
        // `later` keeps it out of a turn Claude runs on its own, which would not name it.
        assert.equal(prompt.priority, "later");
        assert.isTrue(prompt.isSynthetic);
        assert.isUndefined(prompt.client_composed);
        const noticeUuid = harness.promptUuid(0);
        const lifecycle = (state: string) =>
          claudeSdkFrame({ type: "command_lifecycle", command_uuid: noticeUuid, state });
        yield* harness.offerAndWait(lifecycle("queued"));
        yield* harness.offerAndWait(lifecycle("started"));
        yield* harness.offerAndWait(
          claudeSdkFrame({ ...wakeTurnInit, user_message_uuids: [noticeUuid] }),
        );
        yield* harness.offerAndWait(
          makeAssistantTextFrame({ uuid: "notice-opens-answer", text: "Checks passed." }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...makeResultFrame({ uuid: "notice-opens-result", result: "Checks passed." }),
            user_message_uuid: noticeUuid,
            user_message_uuids: [noticeUuid],
          }),
        );
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
        yield* harness.offerAndWait(lifecycle("completed"));
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(
    (["aborted_tools", "aborted_streaming"] as const).flatMap((terminalReason) =>
      [true, false].map((steered) => ({ terminalReason, steered })),
    ),
  )("handles $terminalReason with active steering=$steered", ({ terminalReason, steered }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attemptId = RunAttemptId.make("attempt-steering-abort");
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId,
          text: "Audit the settings pages.",
          attachments: [],
        });
        yield* harness.runtime.startTurn(input);
        if (steered) {
          yield* harness.runtime.steerTurn({
            delivery: "prompt",
            threadId: harness.threadId,
            runId: input.runId,
            providerThread: harness.providerThread,
            providerTurnId: idAllocator.derive.providerTurn({
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeTurnId: `turn:${attemptId}`,
            }),
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: MessageId.make("message-steering-abort"),
              text: "Include the hierarchy mock.",
              attachments: [],
            },
          });
          assert.equal(harness.offeredMessages[1]?.priority, "now");
        }
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000901",
            result: "",
            terminalReason,
          }),
        );
        if (steered) {
          yield* Queue.offer(harness.sdkMessages, wakeAssistant);
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000902",
              result: "Audit finished after the steer.",
            }),
          );
        }
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, steered ? "completed" : "interrupted");
        if (steered) {
          assert.isTrue(
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "assistant_message" &&
                event.turnItem.text === WAKE_ASSISTANT_TEXT,
            ),
          );
        }
        assert.lengthOf(harness.terminalEvents(), 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("announces usage-limit pauses once per window and again on a new turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const resetsAt = Math.floor(DateTime.toEpochMillis(now) / 1000) + 7_200;
      const limit = (rateLimitType: "five_hour" | "seven_day" = "five_hour") =>
        claudeSdkFrame({
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected", rateLimitType, resetsAt },
          uuid: "00000000-0000-4000-8000-000000000601",
          session_id: WAKE_NATIVE_SESSION,
        });
      const start = (ordinal: number) =>
        harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`attempt-claude-limit-${ordinal}`),
            providerTurnOrdinal: ordinal,
            text: "Continue.",
            attachments: [],
          }),
        );
      yield* start(1);
      yield* harness.offerAndWait(limit());
      yield* TestClock.adjust("5 seconds");
      const pause = (yield* Queue.take(harness.systemNoticeReceipts)).turnItem;
      assert.equal(pause.type, "system_notice");
      if (pause.type !== "system_notice") return;
      assert.equal(
        pause.message,
        "Claude usage limit reached. This turn is paused until the 5-hour limit resets in 2h.",
      );
      assert.lengthOf(harness.terminalEvents(), 0);
      for (const frame of [limit(), limit("seven_day"), limit()])
        yield* harness.offerAndWait(frame);
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(harness.systemNoticeReceipts);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000602",
          result: "Recovered.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const notices = () =>
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
            ? [event.turnItem]
            : [],
        );
      assert.lengthOf(notices(), 2);
      yield* start(2);
      yield* harness.offerAndWait(limit());
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(harness.systemNoticeReceipts);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000603",
          result: "Done.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      assert.lengthOf(notices(), 3);
      assert.notEqual(notices()[0]?.id, notices()[2]?.id);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("keeps usage warnings and provisioned overage silent", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-overage"),
          text: "Continue.",
          attachments: [],
        }),
      );
      for (const rate_limit_info of [
        { status: "allowed_warning" },
        { status: "rejected", overageStatus: "allowed" },
        { status: "rejected", overageStatus: "allowed_warning" },
        { status: "rejected", isUsingOverage: true },
        { status: "rejected", overageInUse: true },
      ]) {
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info,
            session_id: WAKE_NATIVE_SESSION,
            uuid: "00000000-0000-4000-8000-000000000604",
          }),
        );
      }
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000605",
          result: "Done.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      assert.isFalse(
        harness.events.some(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
        ),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  for (const reason of [
    "sandbox_required_unavailable",
    "initialize_not_first",
    "config_file_invalid",
    "managed_settings_not_delivered",
    "initialize_fields_not_delivered",
    "sideload_flags_disabled",
    "resume_target_not_found",
    "consumer_terms_review_in_terminal",
    "consumer_terms_accept_on_web",
    "org_signin_ended",
  ] as const) {
    it.effect(`reports ${reason} before any model turn`, () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const message = "Claude Code could not start. Review the details before trying again.";
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("sandbox-startup-failure"),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, {
          ...makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000611",
            result: "",
            numTurns: 0,
            subtype: "error_during_execution",
            isError: true,
            errors: [message],
            terminalReason: null,
            startupFailureReason: reason,
          }),
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        } as SDKMessage);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(terminal.failure.message, message);
        assert.equal(terminal.failure.class, "provider_error");
        assert.equal(terminal.failure.code, reason);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );
  }

  it.effect("reports a startup failure received while preparing the first prompt", () =>
    Effect.gen(function* () {
      const detail = "Your Claude organization sign-in has ended. Sign in again.";
      const harness = yield* makeWakeHarnessWithOptions({
        startupFrames: [
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000612",
            result: "",
            numTurns: 0,
            subtype: "error_during_execution",
            isError: true,
            errors: [detail],
            terminalReason: null,
            startupFailureReason: "org_signin_ended",
          }),
        ],
      });
      const result = yield* Effect.result(
        harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("early-claude-startup-failure"),
            text: "Continue.",
            attachments: [],
          }),
          hostSourceRoots: ["/workspace"],
        }),
      );
      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") return;
      assert.include(String(result.failure.cause), detail);
      const failure = makeProviderFailure({ cause: result.failure });
      assert.equal(failure.message, detail);
      assert.equal(failure.code, "org_signin_ended");
      assert.lengthOf(harness.offeredMessages, 0);
      assert.lengthOf(harness.continuationRequests, 0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("shows a startup warning without failing the reply", () =>
    Effect.gen(function* () {
      const warning = "Claude Code could not start the sandbox. Commands may require approval.";
      const harness = yield* makeWakeHarnessWithOptions({
        startupFrames: [
          claudeSdkFrame({
            type: "system",
            subtype: "informational",
            content: warning,
            level: "warning",
            uuid: "00000000-0000-4000-8000-000000000614",
            session_id: WAKE_NATIVE_SESSION,
          }),
        ],
      });
      yield* harness.runtime.startTurn({
        ...makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("claude-startup-warning"),
          text: "Continue.",
          attachments: [],
        }),
        hostSourceRoots: ["/workspace"],
      });
      const { turnItem } = yield* Queue.take(harness.systemNoticeReceipts);
      assert.equal(turnItem.type, "system_notice");
      if (turnItem.type === "system_notice") assert.equal(turnItem.message, warning);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000615", result: "Done." }),
      );
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("fails an Auto mode reply when Claude could not check a tool call", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("unchecked-claude-action"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000613",
          result: "I could not run the tool.",
          isError: true,
          permissionDenials: [
            {
              tool_name: "Bash",
              tool_use_id: "unchecked-action",
              tool_input: {},
              auto_mode_unchecked: "no_check_in_session",
            },
          ],
        }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.code, "auto_mode_unchecked");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("names an expired Claude login instead of the terminal API error", () =>
    Effect.gen(function* () {
      const configDir = "/synthetic/Claude config";
      // The adapter resolves the cwd on the host, which adds a drive letter on Windows.
      const cwd = NodePath.resolve("/synthetic/project");
      const harness = yield* makeWakeHarnessWithOptions({
        environment: { CLAUDE_CONFIG_DIR: configDir },
      });
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-auth-failure"),
          text: "Continue.",
          attachments: [],
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd,
          }),
        }),
      );
      yield* Queue.offerAll(harness.sdkMessages, [
        makeAssistantErrorFrame({
          uuid: "00000000-0000-4000-8000-000000000606",
          error: "authentication_failed",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000607",
          result: "API Error",
          terminalReason: "api_error",
        }),
      ]);

      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.include(terminal.failure.message, "run `claude auth login`");
      assert.include(terminal.failure.message, configDir);
      // The message quotes its paths, which escapes Windows separators.
      assert.include(terminal.failure.message, JSON.stringify(cwd));
      assert.notInclude(terminal.failure.message, "repeated API errors");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    { recovered: false, expected: "Claude usage limit reached" },
    { recovered: true, expected: "Claude gave up after repeated API errors" },
  ])("tracks whether a rejected usage window recovered ($recovered)", ({ recovered, expected }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-window-${recovered}`),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected", rateLimitType: "five_hour" },
          uuid: "00000000-0000-4000-8000-000000000608",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      if (recovered) {
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info: { status: "allowed", rateLimitType: "five_hour" },
            uuid: "00000000-0000-4000-8000-000000000609",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      }
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000610",
          result: "API Error",
          terminalReason: "api_error",
        }),
      );

      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.include(terminal.failure.message, expected);
      assert.equal(terminal.failure.class, recovered ? "provider_error" : "usage_limit");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    { name: "parent limit", parentErrors: ["rate_limit"], expectedLimit: true },
    {
      name: "parent limit then nested response",
      parentErrors: ["rate_limit", "nested-ok"],
      expectedLimit: true,
    },
    { name: "nested limit", parentErrors: ["nested-limit"], expectedLimit: false },
    {
      name: "parent limit then parent response",
      parentErrors: ["rate_limit", "ok"],
      expectedLimit: false,
    },
  ])("classifies retried terminal API failures after $name", ({ parentErrors, expectedLimit }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-retry-${parentErrors.join("-")}`),
          text: "Continue.",
          attachments: [],
        }),
      );
      for (const [index, evidence] of parentErrors.entries()) {
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantErrorFrame({
            uuid: `00000000-0000-4000-8000-00000000062${index}`,
            error: evidence.includes("limit") ? "rate_limit" : undefined,
            parentToolUseId: evidence.startsWith("nested") ? "nested-tool" : null,
          }),
        );
      }
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000629",
          result: "API Error",
          isError: true,
          terminalReason: "api_error",
        }),
      );

      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.class, expectedLimit ? "usage_limit" : "provider_error");
      assert.equal(
        terminal.failure.message,
        expectedLimit ? "Claude usage limit reached." : "Claude gave up after repeated API errors.",
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([
    { status: 503, cooldown: "4m 6s", seconds: 246 },
    { status: 503, cooldown: "1h 2m 3s", seconds: 3723 },
    { status: 503, cooldown: "7s", seconds: 7 },
    { status: 503, cooldown: "0s", seconds: 0 },
    { status: 503, cooldown: "unknown", seconds: 0 },
    { status: 503, cooldown: "999999999999999999999999h", seconds: 0 },
    { status: 503, cooldown: "4m 6s", seconds: 0, errorType: "overloaded_error" },
    { status: 401, cooldown: "4m 6s", seconds: 0 },
  ])("recovers wrapped gateway limits with status $status and cooldown $cooldown", (input) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-gateway-limit"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offerAll(harness.sdkMessages, [
        makeAssistantErrorFrame({
          uuid: "00000000-0000-4000-8000-000000000652",
          error: "server_error",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000653",
          result: `API Error: ${input.status} [claude/claude-opus-5-5] [429]: {"type":"error","error":{"type":"${input.errorType ?? "rate_limit_error"}","message":"Please try again later."}} (reset after ${input.cooldown}).`,
          terminalReason: "api_error",
          isError: true,
          apiErrorStatus: input.status,
        }),
      ]);
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.class, "provider_error");
      if (input.seconds > 0) {
        assert.equal(terminal.failure.retryable, true);
        assert.equal(
          terminal.failure.resetAt,
          DateTime.formatIso(
            DateTime.makeUnsafe(DateTime.toEpochMillis(now) + input.seconds * 1_000),
          ),
        );
      } else {
        assert.isUndefined(terminal.failure.resetAt);
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["api_error", "blocking_limit"] as const)(
    "distinguishes Claude 429 with %s evidence",
    (reason) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-429-${reason}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000659",
            result: "Request rate limited",
            terminalReason: reason,
            isError: true,
            apiErrorStatus: 429,
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(
          terminal.failure.class,
          reason === "blocking_limit" ? "usage_limit" : "provider_error",
        );
        assert.equal(terminal.failure.httpStatusCode, 429);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([429, 401, 503, 529])(
    "classifies the current Claude API status %s after rate-limit evidence",
    (apiErrorStatus) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-status-${apiErrorStatus}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000650",
            error: "rate_limit",
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000651",
            result: "API Error",
            terminalReason: "api_error",
            isError: true,
            apiErrorStatus,
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(
          terminal.failure.class,
          apiErrorStatus === 429 ? "usage_limit" : "provider_error",
        );
        if (apiErrorStatus !== 429)
          assert.notInclude(terminal.failure.message.toLowerCase(), "usage limit");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("leaves a usage limit that ends the turn to its failure", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-limit-context"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000660", text: "Working." }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected", rateLimitType: "five_hour" },
          uuid: "00000000-0000-4000-8000-000000000663",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      // The CLI answers a 429 with a locally generated frame that reports no usage.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "<synthetic>",
            id: "00000000-0000-4000-8000-000000000661",
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "You've hit your session limit" }],
            stop_reason: "stop_sequence",
            stop_sequence: "",
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
          parent_tool_use_id: null,
          error: "rate_limit",
          uuid: "00000000-0000-4000-8000-000000000661",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000662",
          result: "You've hit your session limit",
          terminalReason: "api_error",
          isError: true,
          apiErrorStatus: 429,
        }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      const reportedContext = harness.events.flatMap((event) =>
        event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
          ? [event.providerTurn.tokenUsage.usedTokens]
          : [],
      );
      assert.deepEqual(reportedContext, [2]);
      // Neither the CLI's own words nor a pause notice repeats what the failure says.
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          (event.turnItem.type === "assistant_message" || event.turnItem.type === "system_notice")
            ? [
                event.turnItem.type === "system_notice"
                  ? event.turnItem.message
                  : event.turnItem.text,
              ]
            : [],
        ),
        ["Working."],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("surfaces a Claude safety model fallback without failing the turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("claude-safety-fallback-attempt"),
          text: "Continue the audit",
          attachments: [],
        }),
      );
      const notice = "Safeguards flagged this message. Switched to Opus 4.8.";
      const uuid = "00000000-0000-4000-8000-000000000301";
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "model_refusal_fallback",
          trigger: "refusal",
          direction: "retry",
          original_model: "claude-fable-5",
          fallback_model: "claude-opus-4-8",
          request_id: "request-safety-fallback",
          api_refusal_category: "cyber",
          api_refusal_explanation: null,
          content: notice,
          session_id: WAKE_NATIVE_SESSION,
          uuid,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000302",
          result: "Audit complete.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const notices = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
          ? [event.turnItem]
          : [],
      );
      assert.lengthOf(notices, 1);
      assert.equal(notices[0]?.message, notice);
      assert.equal(notices[0]?.status, "completed");
      assert.equal(notices[0]?.nativeItemRef?.nativeId, uuid);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.isFalse(
        harness.events.some(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer),
      ),
    ),
  );

  it.effect("resumes the same native identity for compaction after a query transport exit", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        freshQueueOnReopen: true,
        readContextUsage: () => Effect.succeed({ usedTokens: 4_000, maxTokens: 1_000_000 }),
      });
      const turn = (ordinal: number, text: string) =>
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: DateTime.makeUnsafe("2026-10-31T00:00:00Z"),
          attemptId: RunAttemptId.make(`transport-resume:${ordinal}`),
          text,
          attachments: [],
          providerTurnOrdinal: ordinal,
          ...(ordinal > 1 ? { nativeThreadHasTurns: true } : {}),
        });
      yield* harness.runtime.startTurn(turn(1, "Original work"));
      yield* Queue.shutdown(harness.sdkMessages);
      const failed = yield* Queue.take(harness.terminalReceipts);
      assert.equal(failed.status, "failed");
      assert.equal(failed.failure?.class, "transport_error");
      assert.equal(harness.providerThread.nativeThreadRef?.nativeId, WAKE_NATIVE_SESSION);
      yield* harness.runtime.compactThread!(turn(2, "/compact"));
      assert.equal(harness.getOpenedOptions()?.resume, WAKE_NATIVE_SESSION);
      assert.equal(harness.getOpenedOptions()?.sessionId, undefined);
      yield* Queue.offer(
        harness.processQueues[1]!,
        claudeSdkFrame({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "manual", pre_tokens: 804_183 },
          uuid: "00000000-0000-4000-8000-000000000701",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.processQueues[1]!,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000702", result: "Compacted." }),
      );
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      const compactUsage = harness.events.flatMap((event) =>
        event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
          ? [event.providerTurn.tokenUsage.usedTokens]
          : [],
      );
      assert.include(compactUsage, 4_000);
      yield* harness.runtime.startTurn(turn(3, "Retained request"));
      assert.deepEqual(
        harness.offeredMessages.map((message) => message.message.content),
        ["Original work", "/compact", "Retained request"],
      );
      assert.lengthOf(harness.processQueues, 2);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  const usageReadings = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    events.flatMap((event) =>
      event.type === "provider_turn.updated" && event.providerTurn.tokenUsage
        ? [[event.providerTurn.tokenUsage.usedTokens, event.providerTurn.tokenUsage.maxTokens]]
        : [],
    );

  it.effect("measures usage against the window Claude Code compacts at", () =>
    Effect.gen(function* () {
      // A long conversation resumes with the model's whole window and gets the
      // smaller automatic one when it compacts, within the same turn.
      let maxTokens = 1_000_000;
      const harness = yield* makeWakeHarnessWithOptions({
        readContextUsage: () => Effect.sync(() => ({ usedTokens: 9_000, maxTokens })),
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("claude-effective-window"),
          text: "Continue.",
          attachments: [],
        }),
      );
      // The turn's first frame echoes its prompt, so output streams as it arrives.
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, user_message_uuids: [harness.promptUuid(0)] }),
      );
      yield* harness.offerAndWait(
        makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000721", text: "Before." }),
      );
      const readings = () => usageReadings(harness.events);
      yield* awaitUntil(() => readings().length === 1, "the first usage reading");
      maxTokens = 400_000;
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 973_835, post_tokens: 400 },
          uuid: "00000000-0000-4000-8000-000000000722",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* awaitUntil(() => readings().length === 2, "the reading after compacting");
      yield* harness.offerAndWait(
        makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000723", text: "After." }),
      );
      yield* awaitUntil(() => readings().length === 3, "three usage readings");
      assert.deepEqual(readings(), [
        [2, 1_000_000],
        [400, 400_000],
        [2, 400_000],
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("goes on with a reply while Claude Code is yet to say how full its context is", () =>
    Effect.gen(function* () {
      type Measured = { readonly usedTokens: number; readonly maxTokens: number };
      const questions =
        yield* Queue.unbounded<readonly ["summary" | "full", Deferred.Deferred<Measured>]>();
      const harness = yield* makeWakeHarnessWithOptions({
        readContextUsage: (detail) =>
          Effect.gen(function* () {
            const answer = yield* Deferred.make<Measured>();
            yield* Queue.offer(questions, [detail, answer]);
            return yield* Deferred.await(answer);
          }),
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("claude-busy-context"),
          text: "Continue.",
          attachments: [],
        }),
      );
      const reply = (id: string, inputTokens: number) =>
        harness.offerAndWait(
          makeAssistantTextFrame({
            uuid: `00000000-0000-4000-8000-000000000${id}`,
            text: `Reply ${id}.`,
            inputTokens,
          }),
        );
      const replies = () =>
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
            ? [event.turnItem.text]
            : [],
        );
      const compactions = () =>
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "compaction"
            ? [event.turnItem.afterTokenCount]
            : [],
        );
      const readings = () => usageReadings(harness.events);

      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, user_message_uuids: [harness.promptUuid(0)] }),
      );
      yield* reply("731", 100);
      yield* reply("732", 200);
      yield* awaitUntil(() => replies().length === 2, "two replies");
      assert.deepEqual(readings(), []);

      // The answer from before compacting no longer counts, and Claude did not say what is left.
      const [firstDetail, beforeCompacting] = yield* Queue.take(questions);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 973_835 },
          uuid: "00000000-0000-4000-8000-000000000733",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      const [secondDetail, afterCompacting] = yield* Queue.take(questions);
      assert.deepEqual([firstDetail, secondDetail], ["summary", "full"]);
      yield* Deferred.succeed(beforeCompacting, { usedTokens: 200, maxTokens: 1_000_000 });
      yield* reply("734", 300);
      yield* reply("735", 400);
      yield* awaitUntil(() => replies().length === 4, "four replies");
      assert.deepEqual(compactions(), [undefined]);
      assert.deepEqual(readings(), []);

      // The Turn's end waits until its newest usage is measured, once, against the window of now.
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000736", result: "Done." }),
      );
      yield* awaitUntil(() => Queue.sizeUnsafe(harness.sdkMessages) === 0, "the result to arrive");
      yield* Deferred.succeed(afterCompacting, { usedTokens: 350, maxTokens: 400_000 });
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      assert.deepEqual(readings(), [[401, 400_000]]);
      assert.deepEqual(compactions(), [undefined, 350]);
      assert.equal(
        harness.events.findLast((event) => event.type === "provider_turn.updated")?.providerTurn
          .status,
        "completed",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "runs native compaction and keeps its context watermark separate from billed usage",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const compact = harness.runtime.compactThread;
        assert.isDefined(compact);
        if (compact === undefined) return;
        yield* compact(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("claude-native-compact-attempt"),
            text: " /COMPACT ",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "compact_boundary",
            compact_metadata: { trigger: "manual", pre_tokens: 1500, post_tokens: 400 },
            uuid: "00000000-0000-4000-8000-000000000201",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000202",
            result: "Compacted conversation.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);

        assert.deepEqual(harness.offeredMessages[0]?.message.content, "/compact");
        const compaction = harness.events.find(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        );
        assert.isDefined(compaction);
        if (compaction?.type === "turn_item.updated" && compaction.turnItem.type === "compaction") {
          assert.equal(compaction.turnItem.beforeTokenCount, 1500);
          assert.equal(compaction.turnItem.afterTokenCount, 400);
          assert.equal(compaction.turnItem.status, "completed");
        }
        const watermark = harness.events.find(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.tokenUsage?.usedTokens === 400,
        );
        assert.isDefined(watermark);
        const completed = harness.events.findLast(
          (event) => event.type === "provider_turn.updated",
        );
        assert.equal(completed?.type, "provider_turn.updated");
        if (completed?.type === "provider_turn.updated") {
          assert.deepEqual(completed.providerTurn.turnTokenUsage, {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 1,
            outputTokens: 1,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
          });
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer),
        ),
      ),
  );

  it.effect("titles Claude reads, searches, and skills on tool completion", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-read-images"),
          text: "Read the files",
          attachments: [],
        }),
      );
      const viewedPng = Buffer.concat([
        Buffer.from("89504e470d0a1a0a", "hex"),
        Buffer.alloc(64, 1),
      ]).toString("base64");
      const fs = yield* FileSystem.FileSystem;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "claude-fallback-image-" });
      const fallbackPath = `${workspace}/fallback.png`;
      const missingPath = `${workspace}/missing.png`;
      yield* fs.writeFile(fallbackPath, Buffer.from(viewedPng, "base64"));
      const tools = [
        { id: "image", name: "Read", input: { file_path: " /workspace/reference.png " } },
        { id: "fallback", name: "Read", input: { file_path: fallbackPath } },
        { id: "missing", name: "Read", input: { file_path: missingPath } },
        { id: "text", name: "Read", input: { file_path: "/workspace/README.md" } },
        { id: "search", name: "Grep", input: { pattern: "TODO", path: "/workspace/src" } },
        { id: "skill", name: "Skill", input: { skill: "full-send" } },
        {
          id: "write",
          name: "Write",
          input: { file_path: "/workspace/output.png", content: "text" },
        },
      ];
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "assistant",
          uuid: "00000000-0000-4000-8000-000000000601",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "msg_image_reads",
            model: "claude-sonnet-4-6",
            type: "message",
            role: "assistant",
            content: tools.map((tool) => ({ type: "tool_use", ...tool })),
            stop_reason: "tool_use",
            stop_sequence: null,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "user",
          uuid: "00000000-0000-4000-8000-000000000602",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: tools.map((tool) => ({
              type: "tool_result",
              tool_use_id: tool.id,
              content:
                tool.id === "image"
                  ? [
                      {
                        type: "image",
                        source: { type: "base64", media_type: "image/png", data: viewedPng },
                      },
                    ]
                  : "ok",
            })),
          },
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000603", result: "Read files" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const items = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.status === "completed"
          ? [event.turnItem]
          : [],
      );
      const image = items.find((item) => item.nativeItemRef?.nativeId === "image");
      assert.equal(image?.type, "dynamic_tool");
      if (image?.type === "dynamic_tool") {
        assert.equal(image.viewedImagePath, "/workspace/reference.png");
        // What the Agent saw stays with the chat, so no Device reads it from this machine's path.
        assert.deepInclude(image.attachments?.[0], {
          type: "image",
          name: "reference.png",
          mimeType: "image/png",
        });
      }
      assert.equal(image?.title, "Read /workspace/reference.png");
      assert.equal(
        items.find((item) => item.nativeItemRef?.nativeId === "text")?.title,
        "Read /workspace/README.md",
      );
      assert.equal(
        items.find((item) => item.nativeItemRef?.nativeId === "search")?.title,
        "Searched TODO in src",
      );
      assert.equal(
        items.find((item) => item.nativeItemRef?.nativeId === "skill")?.title,
        "Skill: full-send",
      );
      const fallback = items.find((item) => item.nativeItemRef?.nativeId === "fallback");
      assert.equal(
        fallback?.type === "dynamic_tool" ? fallback.viewedImagePath : undefined,
        fallbackPath,
      );
      assert.deepInclude(
        fallback?.type === "dynamic_tool" ? fallback.attachments?.[0] : undefined,
        { type: "image", name: "fallback.png", sizeBytes: Buffer.from(viewedPng, "base64").length },
      );
      const missing = items.find((item) => item.nativeItemRef?.nativeId === "missing");
      assert.equal(
        missing?.type === "dynamic_tool" ? missing.viewedImagePath : undefined,
        missingPath,
      );
      assert.deepEqual(missing?.unavailableImages, [
        { name: "missing.png", sourcePath: missingPath, reason: "source_missing" },
      ]);
      for (const item of items.filter(
        (item) => !["image", "fallback", "missing"].includes(item.nativeItemRef?.nativeId ?? ""),
      ))
        assert.notProperty(item, "viewedImagePath");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer),
      ),
    ),
  );

  it.effect("preserves typed Claude plans and todos through generic tool completion", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const assistantTools = (
          uuid: string,
          tools: ReadonlyArray<Record<string, unknown>>,
          parentToolUseId: string | null = null,
        ) =>
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: `msg_${uuid}`,
              type: "message",
              role: "assistant",
              content: tools.map((tool) => ({ type: "tool_use", ...tool })),
              stop_reason: "tool_use",
              stop_sequence: null,
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
            },
            parent_tool_use_id: parentToolUseId,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          });
        const toolResults = (uuid: string, toolUseIds: ReadonlyArray<string>) =>
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: toolUseIds.map((toolUseId) => ({
                type: "tool_result",
                tool_use_id: toolUseId,
                content: "ok",
              })),
            },
            parent_tool_use_id: null,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-plan-lifecycle-1"),
            text: "Plan the work.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          assistantTools("00000000-0000-4000-8000-000000000501", [
            {
              id: "tool-todo-1",
              name: "TodoWrite",
              input: { todos: [{ content: "Inspect", status: "in_progress" }] },
            },
          ]),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          assistantTools("00000000-0000-4000-8000-000000000501", [
            {
              id: "tool-todo-1",
              name: "TodoWrite",
              input: { todos: [{ content: "Inspect", status: "in_progress" }] },
            },
          ]),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          toolResults("00000000-0000-4000-8000-000000000502", ["tool-todo-1"]),
        );
        // Claude entered plan mode on its own (EnterPlanMode).
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "status",
            status: null,
            permissionMode: "plan",
            uuid: "00000000-0000-4000-8000-000000000508",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000503",
            result: "Todo recorded.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-plan-lifecycle-2"),
            providerTurnOrdinal: 2,
            text: "Finish the plan.",
            attachments: [],
          }),
        );
        const canUseTool = harness.getOpenedOptions()?.canUseTool;
        assert.isFunction(canUseTool);
        const planMarkdown = "# Ready to implement\n\n1. Ship it.";
        yield* Effect.promise(() =>
          canUseTool!(
            "ExitPlanMode",
            { plan: planMarkdown },
            {
              signal: new AbortController().signal,
              toolUseID: "tool-exit-plan-1",
              requestId: "request-exit-plan-1",
            },
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          assistantTools("00000000-0000-4000-8000-000000000504", [
            {
              id: "tool-todo-2",
              name: "TodoWrite",
              input: { todos: [{ content: "Inspect", status: "completed" }] },
            },
            { id: "tool-exit-plan-1", name: "ExitPlanMode", input: { plan: planMarkdown } },
          ]),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          assistantTools(
            "00000000-0000-4000-8000-000000000507",
            [
              {
                id: "tool-subagent-todo",
                name: "TodoWrite",
                input: { todos: [{ content: "Child-only work", status: "in_progress" }] },
              },
            ],
            "tool-parent-agent",
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          toolResults("00000000-0000-4000-8000-000000000505", ["tool-todo-2", "tool-exit-plan-1"]),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000506",
            result: "Plan captured.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);

        const items = new Map(
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" ? [[String(event.turnItem.id), event.turnItem]] : [],
          ),
        );
        const plans = new Map(
          harness.events.flatMap((event) =>
            event.type === "plan.updated" ? [[String(event.plan.id), event.plan]] : [],
          ),
        );
        const todoItems = [...items.values()].filter((item) => item.type === "todo_list");
        const proposedItems = [...items.values()].filter((item) => item.type === "proposed_plan");
        assert.lengthOf(todoItems, 2);
        assert.lengthOf(proposedItems, 1);
        assert.equal(
          proposedItems[0]?.type === "proposed_plan" && proposedItems[0].markdown,
          planMarkdown,
        );
        assert.isTrue(
          [...items.values()].some(
            (item) =>
              item.type === "dynamic_tool" && item.nativeItemRef?.nativeId === "tool-todo-2",
          ),
        );
        assert.isTrue(
          [...items.values()].some(
            (item) =>
              item.type === "dynamic_tool" && item.nativeItemRef?.nativeId === "tool-exit-plan-1",
          ),
        );
        assert.deepEqual(
          [...plans.values()]
            .filter((plan) => plan.kind === "todo_list")
            .map((plan) => plan.status),
          ["superseded", "completed"],
        );
        const proposedPlan = [...plans.values()].find((plan) => plan.kind === "proposed_plan");
        assert.equal(proposedPlan?.status, "active");
        // The second prompt reuses the live process, which is still in the
        // plan mode Claude entered, so it is put back in the thread's mode.
        assert.deepEqual(harness.permissionModeChanges, ["bypassPermissions"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  type TaskToolCall =
    | { name: "TaskCreate"; input: TaskCreateInput; output: TaskCreateOutput }
    | { name: "TaskUpdate"; input: TaskUpdateInput; output: TaskUpdateOutput }
    | { name: "TaskList"; input: Record<string, never>; output: TaskListOutput }
    | { name: "Edit"; input: FileEditInput; output: FileEditOutput | string }
    | { name: "Write"; input: FileWriteInput; output: FileWriteOutput };

  function taskToolFrames(
    tool: TaskToolCall,
    nextUuid: () => string,
    options?: { parentToolUseId?: string; isError?: boolean; extraToolResult?: boolean },
  ): ReadonlyArray<SDKMessage> {
    const uuid = nextUuid();
    const toolUseId = `tool-${uuid}`;
    const parentToolUseId = options?.parentToolUseId ?? null;
    return [
      claudeSdkFrame({
        type: "assistant",
        message: {
          id: `msg_${uuid}`,
          model: "claude-sonnet-4-6",
          type: "message",
          role: "assistant",
          content: [{ type: "tool_use", id: toolUseId, name: tool.name, input: tool.input }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
        parent_tool_use_id: parentToolUseId,
        uuid,
        session_id: WAKE_NATIVE_SESSION,
      }),
      claudeSdkFrame({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolUseId,
              content: "Task tool finished.",
              is_error: options?.isError ?? false,
            },
            ...(options?.extraToolResult
              ? [{ type: "tool_result", tool_use_id: "unrelated-tool", content: "ok" }]
              : []),
          ],
        },
        tool_use_result: tool.output,
        parent_tool_use_id: parentToolUseId,
        uuid: nextUuid(),
        session_id: WAKE_NATIVE_SESSION,
      }),
    ];
  }

  const makeTaskToolHarness = Effect.gen(function* () {
    const harness = yield* makeWakeHarness;
    let sequence = 600;
    let turn = 0;
    const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
    const startTurn = Effect.fnUntraced(function* () {
      turn++;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make(`attempt-claude-task-tools-${turn}`),
          providerTurnOrdinal: turn,
          text: "Update the task list.",
          attachments: [],
        }),
      );
    });
    const call = Effect.fnUntraced(function* (
      tool: TaskToolCall,
      options?: { parentToolUseId?: string; isError?: boolean; extraToolResult?: boolean },
    ) {
      for (const frame of taskToolFrames(tool, nextUuid, options)) {
        yield* harness.offerAndWait(frame);
      }
    });
    const finishTurn = Effect.fnUntraced(function* () {
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: nextUuid(), result: "Task list updated." }),
      );
      yield* Queue.take(harness.terminalReceipts);
    });
    const plans = () =>
      harness.events.flatMap((event) =>
        event.type === "plan.updated" && event.plan.kind === "todo_list" ? [event.plan] : [],
      );
    const fileChanges = () =>
      new Map(
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "file_change"
            ? [[event.turnItem.nativeItemRef?.nativeId, event.turnItem] as const]
            : [],
        ),
      );
    return { startTurn, call, finishTurn, plans, fileChanges };
  });

  const createTask = (id: string, subject: string): TaskToolCall => ({
    name: "TaskCreate",
    input: { subject: `Requested ${subject}`, description: `Work on ${subject}.` },
    output: { task: { id, subject } },
  });
  const updateTask = (input: TaskUpdateInput, success = true): TaskToolCall => ({
    name: "TaskUpdate",
    input,
    output: { success, taskId: input.taskId, updatedFields: ["status"] },
  });

  it.effect("records each Claude edit's file from its structured result", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call({
        name: "Edit",
        input: { file_path: "/workspace/a.ts", old_string: "a", new_string: "b" },
        output: {
          filePath: "/workspace/a.ts",
          oldString: "a",
          newString: "b",
          originalFile: "x\na\ny\n",
          structuredPatch: [
            { oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [" x", "-a", "+b", " y"] },
          ],
          userModified: false,
          replaceAll: false,
        },
      });
      yield* harness.call({
        name: "Write",
        input: { file_path: "/workspace/new.ts", content: "one\ntwo\n" },
        output: {
          type: "create",
          filePath: "/workspace/new.ts",
          content: "one\ntwo\n",
          structuredPatch: [],
          originalFile: null,
        },
      });
      yield* harness.call(
        {
          name: "Edit",
          input: { file_path: "/workspace/b.ts", old_string: "q", new_string: "r" },
          output: "String to replace not found in file.",
        },
        { isError: true },
      );
      // An empty patch for a rewrite Claude Code could not diff is not an empty change.
      yield* harness.call({
        name: "Write",
        input: { file_path: "/workspace/large.ts", content: "next\n" },
        output: {
          type: "update",
          filePath: "/workspace/large.ts",
          content: "next\n",
          structuredPatch: [],
          originalFile: "previous\n",
        },
      });
      yield* harness.finishTurn();
      const [edit, write, failed, undiffed] = [...harness.fileChanges().values()];
      assert.deepInclude(edit, {
        status: "completed",
        fileName: "/workspace/a.ts",
        additions: 1,
        deletions: 1,
        changes: [
          {
            operation: "modify",
            path: "/workspace/a.ts",
            diff: "@@ -1,3 +1,3 @@\n x\n-a\n+b\n y\n",
            additions: 1,
            deletions: 1,
          },
        ],
      });
      assert.notProperty(edit, "diffStr");
      assert.deepInclude(write, {
        fileName: "/workspace/new.ts",
        changes: [
          {
            operation: "add",
            path: "/workspace/new.ts",
            diff: "one\ntwo\n",
            additions: 2,
            deletions: 0,
          },
        ],
      });
      assert.deepInclude(failed, {
        status: "failed",
        fileName: "/workspace/b.ts",
        diffStr: "String to replace not found in file.",
      });
      assert.notProperty(failed, "changes");
      assert.deepInclude(undiffed, {
        fileName: "/workspace/large.ts",
        changes: [{ operation: "modify", path: "/workspace/large.ts" }],
      });
      assert.notProperty(undiffed, "additions");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("persists a todo_list from inline Claude task-tool frames", () =>
    Effect.gen(function* () {
      let sequence = 700;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
      const prompt = "Track a synthetic task.";
      const transcript = yield* ClaudeOrchestratorReplayHarness.decodeTranscript({
        provider: "claudeAgent",
        protocol: "claude-agent-sdk.query",
        version: "1",
        scenario: "claude_task_tools_inline",
        metadata: { nativeSessionId: WAKE_NATIVE_SESSION },
        entries: [
          {
            type: "expect_outbound",
            frame: {
              type: "query.open",
              options: {
                model: "claude-sonnet-4-6",
                tools: { type: "preset", preset: "claude_code" },
                permissionMode: "bypassPermissions",
                allowDangerouslySkipPermissions: true,

                settings: { showThinkingSummaries: true },
                sessionId: WAKE_NATIVE_SESSION,
              },
            },
          },
          {
            type: "expect_outbound",
            frame: {
              type: "prompt.offer",
              message: {
                type: "user",
                message: { role: "user", content: prompt },
                parent_tool_use_id: null,
              },
            },
          },
          ...[
            ...taskToolFrames(createTask("1", "Inspect"), nextUuid),
            ...taskToolFrames(updateTask({ taskId: "1", status: "in_progress" }), nextUuid),
            makeResultFrame({ uuid: nextUuid(), result: "Task recorded." }),
          ].map((frame) => ({ type: "emit_inbound" as const, frame })),
        ],
      } satisfies ProviderReplayTranscript);
      const materialized = yield* materializeFixtureInput({
        scenario: transcript.scenario,
        fixtureInput: { steps: [{ type: "message", text: prompt }] },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
      const scenario = { name: transcript.scenario, transcript, ...materialized };
      yield* Effect.gen(function* () {
        const result = yield* runOrchestratorV2Scenario(scenario);
        assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
        const projection = projectionFor(result, transcript.scenario);
        assertSemanticProjectionIntegrity(projection);
        const plans = projection.plans.filter((plan) => plan.kind === "todo_list");
        assert.lengthOf(plans, 1);
        // Claude left the task in progress, so the end of its reply finished it.
        assert.deepEqual(
          plans[0]?.steps.map(({ durationMs: _durationMs, ...step }) => step),
          [{ id: "task-1", text: "Inspect", status: "completed", finishedByReply: true }],
        );
        assert.lengthOf(
          projection.turnItems.filter((item) => item.type === "todo_list"),
          1,
        );
      }).pipe(
        Effect.provide(layerProviderReplay(scenario, ClaudeOrchestratorReplayHarness)),
        provideDeterministicTestRuntime,
        Effect.scoped,
      );
    }),
  );

  it.effect(
    "projects TaskCreate and TaskUpdate into one plan per turn and supersedes it later",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeTaskToolHarness;
        yield* harness.startTurn();
        yield* harness.call(createTask("1", "Inspect"));
        yield* harness.call(createTask("2", "Implement"));
        yield* harness.call(updateTask({ taskId: "1", status: "in_progress" }));
        yield* harness.finishTurn();

        const firstTurnPlans = harness.plans();
        assert.lengthOf(firstTurnPlans, 3);
        assert.equal(new Set(firstTurnPlans.map((plan) => plan.id)).size, 1);
        assert.deepEqual(firstTurnPlans.at(-1)?.steps, [
          { id: "task-1", text: "Inspect", status: "running" },
          { id: "task-2", text: "Implement", status: "pending" },
        ]);
        const firstPlan = firstTurnPlans.at(-1)!;

        yield* harness.startTurn();
        yield* harness.call(updateTask({ taskId: "1", status: "completed", subject: "Inspected" }));
        yield* harness.finishTurn();

        const laterPlans = harness.plans().slice(firstTurnPlans.length);
        assert.lengthOf(laterPlans, 2);
        assert.equal(laterPlans[0]?.id, firstPlan.id);
        assert.equal(laterPlans[0]?.status, "superseded");
        const newPlan = laterPlans[1]!;
        assert.notEqual(newPlan.id, firstPlan.id);
        assert.notEqual(newPlan.runId, firstPlan.runId);
        assert.deepEqual(newPlan.steps, [
          { id: "task-1", text: "Inspected", status: "completed" },
          { id: "task-2", text: "Implement", status: "pending" },
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("removes deleted tasks without resurrecting them on later updates or turns", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Discard"));
      yield* harness.call(createTask("2", "Keep"));
      yield* harness.call(updateTask({ taskId: "1", status: "deleted" }));
      yield* harness.call(updateTask({ taskId: "1", status: "pending" }));
      yield* harness.finishTurn();
      assert.lengthOf(harness.plans(), 3);
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-2", text: "Keep", status: "pending" },
      ]);

      yield* harness.startTurn();
      yield* harness.call(updateTask({ taskId: "2", status: "in_progress" }));
      yield* harness.finishTurn();
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-2", text: "Keep", status: "running" },
      ]);
      for (const plan of harness.plans().slice(2)) {
        assert.isFalse(plan.steps.some((step) => step.id === "task-1"));
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["success false", "error result", "unknown id"] as const)(
    "does not emit a plan update for TaskUpdate with %s",
    (reason) =>
      Effect.gen(function* () {
        const harness = yield* makeTaskToolHarness;
        yield* harness.startTurn();
        yield* harness.call(createTask("1", "Inspect"));
        yield* harness.call(
          updateTask(
            { taskId: reason === "unknown id" ? "missing" : "1", status: "completed" },
            reason !== "success false",
          ),
          { isError: reason === "error result" },
        );
        yield* harness.finishTurn();
        assert.lengthOf(harness.plans(), 1);
        assert.deepEqual(harness.plans()[0]?.steps, [
          { id: "task-1", text: "Inspect", status: "pending" },
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("replaces task state with TaskList, including an empty list", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Stale"));
      yield* harness.call({
        name: "TaskList",
        input: {},
        output: {
          tasks: [
            { id: "2", subject: "Queued", status: "pending", blockedBy: [] },
            { id: "3", subject: "Working", status: "in_progress", blockedBy: [] },
            { id: "4", subject: "Done", status: "completed", blockedBy: [] },
          ],
        },
      });
      yield* harness.call(updateTask({ taskId: "1", status: "in_progress" }));
      yield* harness.call(updateTask({ taskId: "2", status: "in_progress" }));
      yield* harness.call({ name: "TaskList", input: {}, output: { tasks: [] } });
      yield* harness.call(updateTask({ taskId: "2", status: "pending" }));
      yield* harness.finishTurn();
      const plans = harness.plans();
      assert.lengthOf(plans, 4);
      assert.deepEqual(plans[1]?.steps, [
        { id: "task-2", text: "Queued", status: "pending" },
        { id: "task-3", text: "Working", status: "running" },
        { id: "task-4", text: "Done", status: "completed" },
      ]);
      assert.deepEqual(plans[2]?.steps, [
        { id: "task-2", text: "Queued", status: "running" },
        { id: "task-3", text: "Working", status: "running" },
        { id: "task-4", text: "Done", status: "completed" },
      ]);
      assert.deepEqual(plans[3]?.steps, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("keeps subagent TaskCreate, TaskUpdate and TaskList out of the main plan", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Main task"));
      const child = { parentToolUseId: "tool-parent-agent" };
      yield* harness.call(createTask("2", "Child task"), child);
      yield* harness.call(updateTask({ taskId: "1", status: "completed" }), child);
      yield* harness.call({ name: "TaskList", input: {}, output: { tasks: [] } }, child);
      yield* harness.call(updateTask({ taskId: "1", status: "in_progress" }));
      yield* harness.finishTurn();
      assert.lengthOf(harness.plans(), 2);
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-1", text: "Main task", status: "running" },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("does not associate structured task output with multiple tool results", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Ambiguous"), { extraToolResult: true });
      yield* harness.finishTurn();
      assert.deepEqual(harness.plans(), []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["unknown", "billing_error"] as const)(
    "retains %s retry evidence when the terminal result omits HTTP details",
    (error) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-terminal-${error}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offerAll(harness.sdkMessages, [
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 2,
            max_retries: 2,
            retry_delay_ms: 1_500,
            error_status: null,
            error,
            uuid: "00000000-0000-4000-8000-000000000657",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000658",
            result: "API error",
            isError: true,
            terminalReason: "api_error",
          }),
        ]);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(
          terminal.failure.class,
          error === "billing_error" ? "usage_limit" : "transport_error",
        );
        if (error !== "billing_error") assert.equal(terminal.failure.retryAfterMs, 1_500);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("resolves API retries on resumed assistant activity", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-api-retry"),
            text: "Open github.com.",
            attachments: [],
          }),
        );

        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 2,
            max_retries: 10,
            retry_delay_ms: 1_500,
            error_status: 529,
            error: "overloaded",
            uuid: "00000000-0000-4000-8000-000000000201",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        const retryItems = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "error" &&
            event.turnItem.retry !== undefined
              ? [event.turnItem]
              : [],
          );
        yield* awaitUntil(() => retryItems().length === 1, "Claude retry item");
        const runningRetry = retryItems()[0];
        assert.equal(runningRetry?.status, "running");
        assert.equal(runningRetry?.failure.code, "api_error_529");
        assert.deepEqual(runningRetry?.retry, {
          attempt: 2,
          maxAttempts: 10,
          retryDelayMs: 1_500,
        });

        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000202",
            text: "Opening GitHub.",
          }),
        );
        yield* awaitUntil(() => retryItems().length === 2, "resolved Claude retry item");
        assert.lengthOf(harness.terminalEvents(), 0);
        const recoveredRetry = retryItems()[1];
        assert.equal(recoveredRetry?.id, runningRetry?.id);
        assert.equal(recoveredRetry?.status, "completed");
        assert.equal(recoveredRetry?.title, "Provider recovered");

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000203",
            result: "Opened GitHub.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "recovered Claude turn");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("carries exhausted retry progress into the terminal provider error", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-api-retry-exhausted"),
            text: "Open github.com.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 10,
            max_retries: 10,
            retry_delay_ms: 38_010,
            error_status: 529,
            error: "overloaded",
            uuid: "00000000-0000-4000-8000-000000000203",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000204",
            result: "Claude is temporarily overloaded.",
            isError: true,
            apiErrorStatus: 529,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed Claude turn");

        const terminal = harness.terminalEvents()[0];
        assert.equal(terminal?.status, "failed");
        if (terminal?.status !== "failed") return;
        assert.deepEqual(terminal.retry, {
          attempt: 10,
          maxAttempts: 10,
          retryDelayMs: 38_010,
        });
        assert.isDefined(terminal.retryStartedAt);
        assert.equal(terminal.failure.code, "api_error_529");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    "api_error",
    "malformed_tool_use_exhausted",
    "budget_exhausted",
    "structured_output_retry_exhausted",
    "tool_deferred_unavailable",
    "turn_setup_failed",
    "blocking_limit",
    "rapid_refill_breaker",
    "prompt_too_long",
    "image_error",
    "model_error",
    "overloaded_status",
  ] as const)("fails a success-shaped Claude result with %s", (terminalReason) =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-structured-terminal-failure"),
            text: "Complete the task.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000205",
            result: "Provider failure details.",
            isError: false,
            ...(terminalReason === "overloaded_status"
              ? { apiErrorStatus: 529 }
              : { terminalReason }),
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.isNotEmpty(terminal.failure.message);
        assert.equal(
          terminal.failure.class,
          terminalReason === "blocking_limit" ? "usage_limit" : "provider_error",
        );
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === "Provider failure details.",
          ),
        );
        assert.equal(
          terminal.failure.code,
          terminalReason === "overloaded_status" ? "api_error_529" : terminalReason,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const providerThreadRosterEvents = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<
        ProviderAdapter.ProviderAdapterV2Event,
        { type: "provider_thread.updated" }
      > => event.type === "provider_thread.updated",
    );

  it.effect(
    "stops a background shell through its live query and reads only its bounded output",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const stops: Array<string> = [];
          const reads: Array<string> = [];
          const harness = yield* makeWakeHarnessWithOptions({
            stopTask: (taskId) =>
              Effect.sync(() => {
                stops.push(taskId);
              }),
            getTaskOutput: (taskId) =>
              Effect.sync(() => {
                reads.push(taskId);
                return { output: "tail\n", total_bytes: 9000, truncated: true };
              }),
            interrupt: Effect.die("Stopping a task must not interrupt its foreground turn"),
          });
          const now = yield* DateTime.now;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-background-stop"),
              text: "Start a shell",
              attachments: [],
            }),
          );
          const command = "printf '%s\\n' ready; sleep 60";
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: "msg-background-command",
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: WAKE_TOOL_USE_ID,
                    name: "Bash",
                    input: { command, run_in_background: true },
                  },
                ],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 1 },
              },
              parent_tool_use_id: null,
              uuid: "00000000-0000-4000-8000-000000001900",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* harness.offerAndWait(wakeTaskStarted);
          let receipt = yield* Queue.take(harness.providerThreadReceipts);
          while (
            !receipt.providerThread.pendingBackgroundTasks?.some(
              (task) => task.taskId === WAKE_TASK_ID,
            )
          )
            receipt = yield* Queue.take(harness.providerThreadReceipts);
          const before = receipt.providerThread;
          const facts = before.pendingBackgroundTasks![0]!;
          assert.isDefined(facts.startedAt);
          assert.equal(facts.command, command);
          const ids = yield* IdAllocator.IdAllocatorV2;
          assert.equal(
            facts.turnItemId,
            ids.derive.turnItemFromProviderItem({
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeItemId: WAKE_TOOL_USE_ID,
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "background_tasks_changed",
              tasks: [
                {
                  task_id: WAKE_TASK_ID,
                  task_type: "local_bash",
                  description: WAKE_TASK_DESCRIPTION,
                },
              ],
              uuid: "00000000-0000-4000-8000-000000001901",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          const level = yield* Queue.take(harness.providerThreadReceipts);
          assert.deepEqual(
            level.providerThread.pendingBackgroundTasks,
            before.pendingBackgroundTasks,
          );
          assert.deepEqual(
            yield* harness.runtime.readTaskOutput!({
              providerThread: before,
              taskId: WAKE_TASK_ID,
            }),
            { text: "tail\n", totalBytes: 9000, truncated: true },
          );
          yield* harness.runtime.stopTask!({
            providerThread: before,
            taskId: WAKE_TASK_ID,
            kind: "command",
          });
          assert.deepEqual(stops, [WAKE_TASK_ID]);
          assert.deepEqual(reads, [WAKE_TASK_ID]);
          assert.equal(harness.terminalEvents().length, 0);
          yield* harness.offerAndWait(claudeSdkFrame({ ...wakeNotification, status: "stopped" }));
          let stopped = yield* Queue.take(harness.providerThreadReceipts);
          while ((stopped.providerThread.pendingBackgroundTasks?.length ?? 0) > 0)
            stopped = yield* Queue.take(harness.providerThreadReceipts);
          assert.deepEqual(stopped.providerThread.pendingBackgroundTasks, []);
          assert.isNull(
            yield* harness.runtime.readTaskOutput!({
              providerThread: before,
              taskId: "not-a-shell",
            }),
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("returns no output when the owning query is absent or does not answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const readStarted = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          getTaskOutput: () =>
            Deferred.succeed(readStarted, undefined).pipe(Effect.andThen(Effect.never)),
        });
        assert.isNull(
          yield* harness.runtime.readTaskOutput!({
            providerThread: harness.providerThread,
            taskId: WAKE_TASK_ID,
          }),
        );
        yield* harness.runtime.stopTask!({
          providerThread: {
            ...harness.providerThread,
            pendingBackgroundTasks: [{ taskId: "stale", kind: "command" }],
          },
          taskId: "stale",
          kind: "command",
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-output-timeout"),
            text: "Start a shell",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(wakeTaskStarted);
        let receipt = yield* Queue.take(harness.providerThreadReceipts);
        while (
          !receipt.providerThread.pendingBackgroundTasks?.some(
            (task) => task.taskId === WAKE_TASK_ID,
          )
        )
          receipt = yield* Queue.take(harness.providerThreadReceipts);
        const pending = yield* harness.runtime.readTaskOutput!({
          providerThread: receipt.providerThread,
          taskId: WAKE_TASK_ID,
        }).pipe(Effect.forkChild);
        yield* Deferred.await(readStarted);
        yield* TestClock.adjust("3 seconds");
        assert.isNull(yield* Fiber.join(pending));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "uses task_started as an incremental roster fallback and clears on empty snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const emptyRoster = claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [],
            uuid: "00000000-0000-4000-8000-000000000202",
            session_id: WAKE_NATIVE_SESSION,
          });

          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-roster-fallback"),
              text: "Run the build in the background.",
              attachments: [],
            }),
          );
          yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
          yield* Queue.offer(harness.sdkMessages, turnOneResult);
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

          const afterStart = providerThreadRosterEvents(harness.events).filter(
            (event) => (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
          );
          assert.isAtLeast(afterStart.length, 1);
          assert.equal(
            (afterStart.at(-1)?.providerThread.pendingBackgroundTasks ?? [])[0]?.taskId,
            WAKE_TASK_ID,
          );

          yield* Queue.offer(harness.sdkMessages, emptyRoster);
          yield* awaitUntil(
            () =>
              providerThreadRosterEvents(harness.events).some(
                (event) =>
                  event.providerThread.status === "idle" &&
                  (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
              ),
            "empty roster clear",
          );
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  // Frame shapes follow the claude_background_monitor_wake recording: Claude
  // runs a Monitor as a local_bash task, linked to its call by tool_use_id.
  it.effect("keeps a running Claude monitor typed after many newer monitors end", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        let frameNumber = 0;
        const nextUuid = () => `00000000-0000-4000-8000-${String(++frameNumber).padStart(12, "0")}`;
        const monitorFrames = (index: number) => {
          const taskId = `monitor-task-${index}`;
          const toolUseId = `toolu_monitor_${index}`;
          const description = `Monitor ${index}`;
          return {
            taskId,
            start: [
              claudeSdkFrame({
                type: "assistant",
                message: {
                  model: "claude-sonnet-4-6",
                  id: `msg_monitor_${index}`,
                  type: "message",
                  role: "assistant",
                  content: [
                    {
                      type: "tool_use",
                      id: toolUseId,
                      name: "Monitor",
                      input: { description, command: "sleep 8 && echo MONITOR_DONE" },
                    },
                  ],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 1, output_tokens: 1 },
                },
                parent_tool_use_id: null,
                uuid: nextUuid(),
                session_id: WAKE_NATIVE_SESSION,
              }),
              claudeSdkFrame({
                type: "system",
                subtype: "task_started",
                task_id: taskId,
                tool_use_id: toolUseId,
                description,
                is_backgrounded: true,
                task_type: "local_bash",
                uuid: nextUuid(),
                session_id: WAKE_NATIVE_SESSION,
              }),
              claudeSdkFrame({
                type: "user",
                message: {
                  role: "user",
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: toolUseId,
                      content: `Monitor started (task ${taskId}).`,
                    },
                  ],
                },
                parent_tool_use_id: null,
                uuid: nextUuid(),
                session_id: WAKE_NATIVE_SESSION,
                tool_use_result: { taskId, persistent: false },
              }),
            ],
            end: claudeSdkFrame({
              type: "system",
              subtype: "task_notification",
              task_id: taskId,
              tool_use_id: toolUseId,
              status: "completed",
              output_file: `/tmp/claude-replay/tasks/${taskId}.output`,
              summary: `Monitor "${description}" stream ended`,
              uuid: nextUuid(),
              session_id: WAKE_NATIVE_SESSION,
            }),
          };
        };

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-many-monitors"),
            text: "Watch the deploy, then re-arm short watches.",
            attachments: [],
          }),
        );
        const longRunning = monitorFrames(0);
        for (const frame of longRunning.start) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        // More newer monitors start and end than any fixed id cap would hold.
        for (let index = 1; index <= 65; index++) {
          const monitor = monitorFrames(index);
          for (const frame of monitor.start) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* Queue.offer(harness.sdkMessages, monitor.end);
        }
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              {
                task_id: longRunning.taskId,
                task_type: "local_bash",
                description: "Monitor 0",
              },
            ],
            uuid: nextUuid(),
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: nextUuid(), result: "Watching." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");

        const roster = providerThreadRosterEvents(harness.events).at(-1)?.providerThread
          .pendingBackgroundTasks;
        assert.deepEqual(
          roster?.map(({ startedAt: _startedAt, turnItemId: _turnItemId, ...task }) => task),
          [
            {
              taskId: longRunning.taskId,
              kind: "monitor",
              description: "Monitor 0",
              command: "sleep 8 && echo MONITOR_DONE",
            },
          ],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("stops background work after the turn settled", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let closes = 0;
        const harness = yield* makeWakeHarnessWithOptions({
          close: (sdkMessages) =>
            Effect.sync(() => {
              closes++;
            }).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
        });
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-claude-settled-stop");
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId,
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        const settledThread = providerThreadRosterEvents(harness.events).at(-1)?.providerThread;
        assert.equal(settledThread?.pendingBackgroundTasks?.[0]?.taskId, WAKE_TASK_ID);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        // The Waiting strip's Stop reaches the adapter as an interrupt of the
        // settled turn with requestRuntimeRestart.
        yield* harness.runtime.interruptTurn({
          providerThread: settledThread ?? harness.providerThread,
          providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
          requestRuntimeRestart: true,
        });

        assert.equal(closes, 1, "Stop must close the CLI process that owns the task");
        yield* awaitUntil(
          () =>
            (providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks?.length ?? 0) === 0,
          "roster clear after Stop",
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.continuationRequests, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  // The CLI process exits on its own after the turn settled (idle, crash),
  // leaving its background task on the roster. Stop must succeed so the
  // orchestrator goes on to settle what the thread still shows.
  it.effect("a settled Stop with no CLI process left succeeds and clears the roster", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions();
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-settled-stop-no-process"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        const settledThread = providerThreadRosterEvents(harness.events).at(-1)?.providerThread;
        assert.equal(settledThread?.pendingBackgroundTasks?.[0]?.taskId, WAKE_TASK_ID);

        yield* Queue.shutdown(harness.sdkMessages);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 50, "query exit");

        yield* harness.runtime.interruptTurn({
          providerThread: settledThread ?? harness.providerThread,
          providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
          requestRuntimeRestart: true,
        });
        yield* awaitUntil(
          () =>
            (providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks?.length ?? 0) === 0,
          "roster clear after Stop",
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.continuationRequests, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("a settled Stop leaves a turn that replaced the closing process alone", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-settled-stop-replaced-",
        });
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const firstCloseRequested = yield* Deferred.make<void>();
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                const isFirstProcess = processQueues.length === 0;
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(
                    appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                  ),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  // The first CLI process keeps streaming until the test ends
                  // it, so Stop stays parked waiting for it to exit.
                  close: isFirstProcess
                    ? Deferred.succeed(firstCloseRequested, undefined).pipe(Effect.asVoid)
                    : Queue.shutdown(sdkMessages),
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-settled-stop-replaced");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-settled-stop"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const terminals = () => events.filter((event) => event.type === "turn.terminal");
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-settled-stop-replaced-a"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
        yield* Queue.offer(processQueues[0]!, turnOneResult);
        yield* awaitUntil(() => terminals().length === 1, "first turn terminal");
        const settledThread = providerThreadRosterEvents(events).at(-1)?.providerThread;
        const settledTurn = terminals()[0];
        assert.equal(settledThread?.pendingBackgroundTasks?.[0]?.taskId, WAKE_TASK_ID);

        const stop = yield* runtime
          .interruptTurn({
            providerThread: settledThread ?? providerThread,
            providerTurnId: settledTurn!.providerTurnId,
            requestRuntimeRestart: true,
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(firstCloseRequested);

        // While Stop waits for the old CLI to exit, a new turn on another
        // model replaces the process and starts its own background task.
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-settled-stop-replaced-b"),
            text: "Start another background build.",
            attachments: [],
            providerTurnOrdinal: 2,
            modelSelection: CLAUDE_TEST_RELAUNCH_SELECTION,
          }),
        );
        assert.lengthOf(processQueues, 2);
        const replacementTaskId = "replacement-task";
        yield* Queue.offer(
          processQueues[1]!,
          claudeSdkFrame({
            ...wakeTaskStarted,
            task_id: replacementTaskId,
            uuid: "00000000-0000-4000-8000-000000000905",
          }),
        );
        yield* awaitUntil(
          () =>
            providerThreadRosterEvents(events).at(-1)?.providerThread.pendingBackgroundTasks?.[0]
              ?.taskId === replacementTaskId,
          "replacement roster",
        );

        yield* Queue.shutdown(processQueues[0]!);
        yield* Fiber.join(stop);
        assert.isTrue(yield* hasPendingBackgroundWork);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 50, "late roster events");
        const latestThread = providerThreadRosterEvents(events).at(-1)?.providerThread;
        assert.equal(latestThread?.status, "active");
        assert.deepEqual(
          latestThread?.pendingBackgroundTasks?.map((task) => task.taskId),
          [replacementTaskId],
        );

        // The replacement's background task still wakes Claude once its
        // turn settles.
        yield* Queue.offer(
          processQueues[1]!,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000906",
            result: "Started another build.",
          }),
        );
        yield* awaitUntil(() => terminals().length === 2, "replacement turn terminal");
        yield* Queue.offer(
          processQueues[1]!,
          claudeSdkFrame({
            ...wakeNotification,
            task_id: replacementTaskId,
            uuid: "00000000-0000-4000-8000-000000000907",
          }),
        );
        yield* Queue.offer(
          processQueues[1]!,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000908",
            text: WAKE_ASSISTANT_TEXT,
          }),
        );
        yield* awaitUntil(() => continuationRequests.length === 1, "replacement wake");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a failed turn’s background task until its query exits", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const failedResult = claudeSdkFrame({
          type: "result",
          subtype: "error_during_execution",
          duration_ms: 10,
          duration_api_ms: 10,
          is_error: true,
          num_turns: 1,
          result: "boom",
          stop_reason: "end_turn",
          total_cost_usd: 0,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          modelUsage: {},
          permission_denials: [],
          errors: ["boom"],
          terminal_reason: "model_error",
          uuid: "00000000-0000-4000-8000-000000000203",
          session_id: WAKE_NATIVE_SESSION,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-roster-fail"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* awaitUntil(
          () =>
            providerThreadRosterEvents(harness.events).some(
              (event) => (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
            ),
          "roster after task_started",
        );
        yield* Queue.offer(harness.sdkMessages, failedResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "failed");

        const latestRoster = () =>
          providerThreadRosterEvents(harness.events).at(-1)?.providerThread.pendingBackgroundTasks;
        assert.lengthOf(latestRoster() ?? [], 1);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.shutdown(harness.sdkMessages);
        yield* awaitUntil(() => latestRoster()?.length === 0, "roster clear on query exit");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "clears the replaced sibling native thread roster when openQuery switches processes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "nodex-claude-v2-sibling-replace-",
          });
          const nativeIds = ["native-thread-roster-a", "native-thread-roster-b"] as const;
          let allocateIndex = 0;
          // Real two-process model: each openQuery owns its own message queue.
          // A shared queue would mask sibling process death on replacement.
          const processQueues: Array<{
            readonly nativeThreadId: string;
            readonly queue: Queue.Queue<SDKMessage>;
          }> = [];
          const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
          const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            crypto: yield* Crypto.Crypto,
            idAllocator,
            continuationRequests: {
              offer: () => Effect.void,
            },
            queryRunner: {
              allocateSessionId: Effect.sync(() => {
                const next =
                  nativeIds[allocateIndex] ?? `native-thread-roster-extra-${allocateIndex}`;
                allocateIndex += 1;
                return next;
              }),
              open: (openInput) =>
                Effect.gen(function* () {
                  const nativeThreadId = openInput.options.sessionId ?? openInput.options.resume;
                  if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0) {
                    return yield* Effect.die("openQuery must supply a native session id");
                  }
                  const queue = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push({ nativeThreadId, queue });
                  return {
                    messages: Stream.fromQueue(queue),
                    offer: () => Effect.void,

                    applySelection: () => Effect.void,
                    setHostPermissions: () => Effect.void,
                    readAppliedSettings: Effect.succeed(appliedModel(openInput.options.model)),
                    setPermissionMode: (mode) => Effect.succeed(mode),
                    stopTask: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(queue),
                  };
                }),
              deleteSession: () => Effect.void,
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const appThreadA = ThreadId.make("thread-claude-roster-a");
          const appThreadB = ThreadId.make("thread-claude-roster-b");
          const runtime = yield* adapter.openSession({
            threadId: appThreadA,
            providerSessionId: ProviderSessionId.make("provider-session-claude-sibling-replace"),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThreadA = yield* runtime.ensureThread({
            threadId: appThreadA,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThreadB = yield* runtime.ensureThread({
            threadId: appThreadB,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          assert.notEqual(
            providerThreadA.nativeThreadRef?.nativeId,
            providerThreadB.nativeThreadRef?.nativeId,
          );
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          if (runtime.hasPendingBackgroundWorkForThread === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWorkForThread.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const hasPendingBackgroundWorkForThread = runtime.hasPendingBackgroundWorkForThread;
          const now = yield* DateTime.now;
          const taskA = "task-roster-a";
          const taskB = "task-roster-b";

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: appThreadA,
              providerThread: providerThreadA,
              now,
              attemptId: RunAttemptId.make("attempt-roster-iso-a"),
              text: "Background work on A.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 1);
          const processA = processQueues[0]!;
          yield* Queue.offer(
            processA.queue,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: taskA,
              tool_use_id: "toolu-roster-a",
              description: "work on A",
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: "00000000-0000-4000-8000-000000000301",
              session_id: nativeIds[0],
            }),
          );
          yield* Queue.offer(
            processA.queue,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000302",
              result: "A settled with background work.",
            }),
          );
          yield* awaitUntil(
            () =>
              events.some(
                (event) =>
                  event.type === "turn.terminal" &&
                  event.providerThreadId === providerThreadA.id &&
                  event.status === "completed",
              ),
            "thread A terminal",
          );
          const rosterAAfterSettle = providerThreadRosterEvents(events).findLast(
            (event) => event.providerThread.id === providerThreadA.id,
          )?.providerThread.pendingBackgroundTasks;
          assert.deepEqual(
            rosterAAfterSettle?.map(
              ({ startedAt: _startedAt, turnItemId: _turnItemId, ...task }) => task,
            ) ?? [],
            [{ taskId: taskA, description: "work on A", kind: "command" }],
          );
          assert.isTrue(yield* hasPendingBackgroundWork);
          assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadA));
          assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadB));

          // Starting B closes A's only live query. A can never emit a roster
          // clear from a dead process, so openQuery must idle-clear A.
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: appThreadB,
              providerThread: { ...providerThreadB, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-roster-iso-b"),
              text: "Background work on B.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 2);
          yield* awaitUntil(
            () =>
              providerThreadRosterEvents(events).some(
                (event) =>
                  event.providerThread.id === providerThreadA.id &&
                  event.providerThread.status === "idle" &&
                  (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
              ),
            "sibling A roster cleared idle on process replacement",
          );
          assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));

          const processB = processQueues[1]!;
          yield* Queue.offer(
            processB.queue,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: taskB,
              tool_use_id: "toolu-roster-b",
              description: "work on B",
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: "00000000-0000-4000-8000-000000000303",
              session_id: nativeIds[1],
            }),
          );
          yield* awaitUntil(
            () =>
              providerThreadRosterEvents(events).some(
                (event) =>
                  event.providerThread.id === providerThreadB.id &&
                  (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
              ),
            "thread B roster populated",
          );
          assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
          assert.isTrue(yield* hasPendingBackgroundWork);
          // Starting B's process clears only B's process-scoped level; A stays
          // empty from the sibling replacement clear above.
          assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));

          yield* Queue.offer(
            processB.queue,
            claudeSdkFrame({
              type: "result",
              subtype: "error_during_execution",
              duration_ms: 10,
              duration_api_ms: 10,
              is_error: true,
              num_turns: 1,
              result: "B failed",
              stop_reason: "end_turn",
              total_cost_usd: 0,
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
              modelUsage: {},
              permission_denials: [],
              errors: ["B failed"],
              terminal_reason: "model_error",
              uuid: "00000000-0000-4000-8000-000000000304",
              session_id: nativeIds[1],
            }),
          );
          yield* awaitUntil(
            () =>
              events.some(
                (event) =>
                  event.type === "turn.terminal" &&
                  event.providerThreadId === providerThreadB.id &&
                  event.status === "failed",
              ),
            "thread B failed terminal",
          );

          assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));
          assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
          yield* Queue.shutdown(processB.queue);
          yield* awaitUntil(
            () =>
              providerThreadRosterEvents(events).findLast(
                (event) => event.providerThread.id === providerThreadB.id,
              )?.providerThread.pendingBackgroundTasks?.length === 0,
            "thread B roster clear on query exit",
          );
          assert.isFalse(yield* hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["full-access"] as const)(
    "keeps a queued wake turn's tool callback with its continuation in %s mode",
    (runtimeMode) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode,
            interactionMode: "default",
            cwd: "/workspace",
          });
          const firstAttempt = RunAttemptId.make("attempt-claude-wake-callback-1");
          const userAttempt = RunAttemptId.make("attempt-claude-wake-callback-2");
          const continuationAttempt = RunAttemptId.make("attempt-claude-wake-callback-3");
          const planToolUseId = "toolu_01WakePlanExitPlanMode";
          const planMarkdown = "# Wake plan\n\n1. Report the background result.";
          const stamp = (frame: SDKMessage, promptIndex: number) =>
            claudeSdkFrame({
              ...frame,
              user_message_uuid: harness.promptUuid(promptIndex),
            });
          const runOf = (attemptId: RunAttemptId) => RunId.make(`run-${attemptId}`);
          const planToolUse = claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_wake_plan",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: planToolUseId,
                  name: "ExitPlanMode",
                  input: { plan: planMarkdown },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000741",
            session_id: WAKE_NATIVE_SESSION,
          });
          const planToolResult = claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: planToolUseId,
                  content:
                    "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
                  is_error: true,
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000742",
            session_id: WAKE_NATIVE_SESSION,
          });

          // Turn 1 launches background work and echoes its prompt early.
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: firstAttempt,
              text: "Run the build in the background.",
              attachments: [],
              runtimePolicy,
            }),
          );
          yield* Queue.offer(harness.sdkMessages, stamp(wakeTaskStarted, 0));
          yield* Queue.offer(
            harness.sdkMessages,
            stamp(
              makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000740", result: "STARTED" }),
              0,
            ),
          );
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

          // The task finishes while the user's next prompt is queued, and the
          // CLI runs the wake turn first. That wake turn calls ExitPlanMode,
          // whose permission callback fires between its tool_use and result.
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: userAttempt,
              text: "Reply with exactly: USER_REPLY",
              attachments: [],
              runtimePolicy,
              providerTurnOrdinal: 2,
            }),
          );
          yield* Queue.offer(harness.sdkMessages, wakeNotification);
          yield* Queue.offer(harness.sdkMessages, planToolUse);
          // The SDK asks for permission only after streaming the tool_use.
          yield* awaitUntil(
            () => Queue.sizeUnsafe(harness.sdkMessages) === 0,
            "the tool_use frame to be consumed",
          );
          let settleYields = 0;
          yield* awaitUntil(() => settleYields++ >= 50, "the tool_use frame to be handled");
          const canUseTool = harness.getOpenedOptions()?.canUseTool;
          assert.isFunction(canUseTool);
          const callback = yield* Effect.promise(() =>
            canUseTool!(
              "ExitPlanMode",
              { plan: planMarkdown },
              {
                signal: new AbortController().signal,
                toolUseID: planToolUseId,
                requestId: "request-wake-plan",
              },
            ),
          );
          assert.equal(callback?.behavior, "allow");
          assert.deepEqual(callback?.behavior === "allow" ? callback.updatedInput : undefined, {
            plan: planMarkdown,
          });
          yield* Queue.offer(harness.sdkMessages, planToolResult);
          yield* Queue.offer(harness.sdkMessages, wakeResult);
          yield* awaitUntil(
            () => harness.continuationRequests.length === 1,
            "continuation request",
          );

          // The prompt's own turn follows and echoes its uuid.
          yield* Queue.offer(
            harness.sdkMessages,
            stamp(
              makeAssistantTextFrame({
                uuid: "00000000-0000-4000-8000-000000000743",
                text: "USER_REPLY",
              }),
              1,
            ),
          );
          yield* Queue.offer(
            harness.sdkMessages,
            stamp(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000000744",
                result: "USER_REPLY",
              }),
              1,
            ),
          );
          yield* awaitUntil(() => harness.terminalEvents().length === 2, "user turn terminal");

          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: continuationAttempt,
              text: "Background task completed.",
              attachments: [],
              runtimePolicy,
              providerTurnOrdinal: 3,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(() => harness.terminalEvents().length === 3, "continuation terminal");

          const latestItems = new Map(
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated"
                ? [[String(event.turnItem.id), event.turnItem]]
                : [],
            ),
          );
          const planTool = [...latestItems.values()].find(
            (item) =>
              item.type === "dynamic_tool" && item.nativeItemRef?.nativeId === planToolUseId,
          );
          const proposedPlans = [...latestItems.values()].filter(
            (item) => item.type === "proposed_plan",
          );
          const plans = harness.events.flatMap((event) =>
            event.type === "plan.updated" && event.plan.kind === "proposed_plan"
              ? [event.plan]
              : [],
          );
          // Every update of the tool, from start to its (denied) result, is in
          // the continuation run; the user's turn never starts or fails it.
          const planToolRuns = harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === planToolUseId &&
            event.turnItem.type === "dynamic_tool"
              ? [event.turnItem.runId]
              : [],
          );
          assert.isNotEmpty(planToolRuns);
          assert.isTrue(planToolRuns.every((runId) => runId === runOf(continuationAttempt)));
          assert.equal(planTool?.runId, runOf(continuationAttempt));
          // Claude was told the plan was captured, so it must be projected.
          assert.lengthOf(proposedPlans, 1);
          assert.equal(proposedPlans[0]?.runId, runOf(continuationAttempt));
          assert.isTrue(plans.length > 0);
          assert.isTrue(plans.every((plan) => plan.runId === runOf(continuationAttempt)));
          // Nothing from the wake turn reached the user's run.
          const userRunItems = [...latestItems.values()].filter(
            (item) => item.runId === runOf(userAttempt),
          );
          assert.deepEqual(
            userRunItems.map((item) => item.type),
            ["assistant_message"],
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("stores a Bash result's stdout and stderr as command output", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-claude-bash-output");
        const bashToolUseId = "toolu_01BashOutput";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId,
            text: "Run it.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_bash_output",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: bashToolUseId,
                  name: "Bash",
                  input: { command: "git status" },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000790",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: bashToolUseId, content: "On branch main" },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000791",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: {
              stdout: "On branch main",
              stderr: "warning: dirty",
              interrupted: false,
              isImage: false,
            },
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000792", result: "Done." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");

        const bash = harness.events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === bashToolUseId,
        );
        assert.equal(
          bash?.type === "turn_item.updated" && bash.turnItem.type === "command_execution"
            ? bash.turnItem.output
            : undefined,
          "On branch main\nwarning: dirty",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("drops a zero-turn task-notification result while awaiting a prompt echo", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const firstAttempt = RunAttemptId.make("attempt-claude-echo-debris-1");
        const secondAttempt = RunAttemptId.make("attempt-claude-echo-debris-2");
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "First.",
            attachments: [],
          }),
        );
        // The first turn echoes on its first frame: this process echoes early.
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000760", text: "One." }),
            0,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000761", result: "One." }),
            0,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: secondAttempt,
            text: "Second.",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        // Lifecycle debris ahead of the prompt's own turn: a stale wake's
        // unstamped output, then its zero-turn result.
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000764", text: "Stale." }),
        );
        yield* Queue.offer(harness.sdkMessages, staleTaskNotificationResult);
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000762", text: "Two." }),
            1,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000763", result: "Two." }),
            1,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.continuationRequests, 0);
        // The debris' held output is released to the prompt's turn with its
        // echo, as it streamed before the gate existed.
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "message.updated" && event.message.role === "assistant"
              ? [event.message.text]
              : [],
          ),
          ["One.", "Stale.", "Two."],
        );
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === STALE_TASK_NOTIFICATION_RESULT_TEXT,
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("releases output held for a prompt echo when the stream ends", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          close: (sdkMessages) => Queue.shutdown(sdkMessages),
        });
        const now = yield* DateTime.now;
        const firstAttempt = RunAttemptId.make("attempt-claude-echo-1");
        const secondAttempt = RunAttemptId.make("attempt-claude-echo-2");
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });
        const assistantTexts = () =>
          harness.events.flatMap((event) =>
            event.type === "message.updated" && event.message.role === "assistant"
              ? [event.message.text]
              : [],
          );

        // The first turn echoes its prompt uuid on its first frame, so this
        // CLI process is known to echo early.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "First.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000701", text: "One." }),
            0,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000702", result: "One." }),
            0,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        // The second turn's first frame carries no echo, so it is held; the
        // stream then dies before any result.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: secondAttempt,
            text: "Second.",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000703", text: "Two." }),
        );
        let heldYields = 0;
        yield* awaitUntil(() => heldYields++ >= 50, "unechoed frame to be held");
        assert.deepEqual(assistantTexts(), ["One."]);

        yield* Queue.shutdown(harness.sdkMessages);
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");
        assert.deepEqual(assistantTexts(), ["One.", "Two."]);
        assert.equal(harness.terminalEvents()[1]?.status, "failed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("gives the same run attempt a fresh prompt uuid on every offer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // Two servers sharing a database copy allocate identical run attempt
        // ids and resume the same Claude session. Claude acks a prompt whose
        // uuid its transcript already holds without ever running a turn.
        const original = yield* makeWakeHarness;
        const copy = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        for (const harness of [original, copy]) {
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-shared-copy"),
              text: "Continue where you left off.",
              attachments: [],
            }),
          );
        }
        assert.notEqual(original.promptUuid(0), copy.promptUuid(0));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("fails a prompt Claude completes without starting a turn for it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // Claude answers a prompt whose uuid its transcript already holds with
        // a lone completed lifecycle frame and never runs a turn for it.
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-duplicate-prompt"),
            text: "Bump this PR to the latest main.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(0),
            state: "completed",
            uuid: "00000000-0000-4000-8000-000000000790",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");
        const [terminal] = harness.terminalEvents();
        assert.equal(terminal?.status, "failed");
        if (terminal?.status !== "failed") return;
        assert.equal(terminal.threadDisposition, "reusable");
        assert.include(terminal.failure.message, "never started a turn");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a started prompt running until its result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-started-prompt"),
            text: "Bump this PR to the latest main.",
            attachments: [],
          }),
        );
        const lifecycle = (state: string, uuid: string) =>
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(0),
            state,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          });
        yield* Queue.offer(
          harness.sdkMessages,
          lifecycle("queued", "00000000-0000-4000-8000-000000000791"),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          lifecycle("started", "00000000-0000-4000-8000-000000000792"),
        );
        // The CLI can report the prompt completed before its turn's result.
        yield* Queue.offer(
          harness.sdkMessages,
          lifecycle("completed", "00000000-0000-4000-8000-000000000793"),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000794", result: "Done." }),
            user_message_uuid: harness.promptUuid(0),
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["opening", "active", "idle"] as const)(
    "does not wake for orphaned tasks reported while the resumed process is %s",
    (arrival) =>
      Effect.scoped(
        Effect.gen(function* () {
          const transcript = yield* readProviderReplayTranscript(
            new URL(
              "../testkit/fixtures/claude_background_tasks_resume/claude_transcript.ndjson",
              import.meta.url,
            ),
          );
          const frames = transcript.entries.flatMap((entry) =>
            entry.type === "emit_inbound"
              ? [claudeSdkFrame({ ...(entry.frame as object), session_id: WAKE_NATIVE_SESSION })]
              : [],
          );
          frames.push(
            claudeSdkFrame({
              ...wakeNotification,
              task_id: "orphaned-workflow",
              status: "failed",
              reason: "unfinished_at_resume",
              task_type: "local_workflow",
            }),
          );
          // Source synchronization yields after openQuery starts reading the
          // CLI stream, before the first real turn attaches. This is where
          // the resumed CLI reports tasks its previous process left behind.
          const harness = yield* makeWakeHarnessWithOptions({
            startupFrames: arrival === "opening" ? frames : [],
          });
          const now = yield* DateTime.now;
          yield* harness.runtime.startTurn({
            ...makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`attempt-claude-orphan-${arrival}`),
              text: "Start two new background commands and reply: started.",
              attachments: [],
              nativeThreadHasTurns: true,
            }),
            hostSourceRoots: ["/workspace"],
          });
          if (arrival === "active") {
            for (const frame of frames) yield* harness.offerAndWait(frame);
          }
          assert.lengthOf(harness.terminalEvents(), 0);
          yield* harness.offerAndWait(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-0000000007a1",
              text: "started.",
            }),
          );
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-0000000007a2",
              result: "started.",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          if (arrival === "idle") {
            for (const frame of frames) yield* harness.offerAndWait(frame);
          }
          assert.lengthOf(harness.continuationRequests, 0);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
          assert.deepEqual(
            harness.events.flatMap((event) =>
              event.type === "message.updated" ? [event.message.text] : [],
            ),
            ["started."],
          );
          assert.isFalse(harness.events.some((event) => event.type === "subagent.updated"));

          // The same process still wakes for a task it actually started,
          // including before the model's first output arrives.
          yield* harness.offerAndWait(wakeTaskStarted);
          yield* harness.offerAndWait(wakeNotification);
          yield* harness.offerAndWait(wakeTurnInit);
          assert.lengthOf(harness.continuationRequests, 1);
          assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);
          yield* harness.offerAndWait(wakeAssistant);
          yield* harness.offerAndWait(wakeResult);
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`attempt-claude-live-wake-${arrival}`),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          assert.lengthOf(harness.terminalEvents(), 2);
          assert.lengthOf(harness.offeredMessages, 1);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("buffers wake output and requests a single continuation run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.continuationRequests, 0);

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 50, "notification-only quiet window");
        assert.lengthOf(harness.continuationRequests, 0);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(harness.sdkMessages, wakeAssistant);
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");
        assert.equal(harness.continuationRequests[0]?.threadId, harness.threadId);
        assert.equal(harness.continuationRequests[0]?.providerThreadId, harness.providerThread.id);
        assert.equal(harness.continuationRequests[0]?.driver, ClaudeAdapterV2.CLAUDE_PROVIDER);
        assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);

        yield* Queue.offer(harness.sdkMessages, wakeResult);
        let settleYields = 0;
        yield* awaitUntil(() => settleYields++ >= 50, "wake result to settle into the buffer");
        assert.lengthOf(harness.continuationRequests, 1);
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("starts the wake run when Claude opens the wake turn, before its output", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-init-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        yield* harness.offerAndWait(wakeNotification);
        assert.lengthOf(harness.continuationRequests, 0);
        yield* harness.offerAndWait(wakeTurnInit);
        assert.lengthOf(harness.continuationRequests, 1);
        assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);

        // The run attaches while Claude still thinks: only the notification
        // and `init` are buffered, so the run waits for the turn's output.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-init-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        assert.lengthOf(harness.terminalEvents(), 1);

        yield* harness.offerAndWait(wakeAssistant);
        yield* harness.offerAndWait(wakeResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "wake run terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.continuationRequests, 1);
        assert.isTrue(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("does not offer a continuation for notification-only opaque work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({ refuseSourceRootsOnce: true });
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-notification-only"),
            text: "Start opaque background work.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 100, "notification-only quiet window");
        assert.lengthOf(harness.continuationRequests, 0);
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        yield* harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-notification-only-continuation"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
          hostSourceRoots: ["/new-source"],
        });
        yield* awaitUntil(
          () => harness.terminalEvents().length === 2,
          "notification-only continuation terminal",
        );
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.offeredMessages, 1);
        assert.deepEqual(
          harness.sourceRootChanges,
          [],
          "buffered output needs no live directory control",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("carries a rejected wake rate limit into the continuation failure", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        // 2026-09-25T11:10 AEST: the reset a real wake reported while the CLI
        // blocked its notification turn ("resets 11:10am (Australia/Sydney)").
        const resetsAt = 1790298600;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-limit-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* Queue.take(harness.terminalReceipts);

        // The CLI wakes with a rejected window before the continuation turn
        // exists, then blocks the wake turn itself.
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info: {
              status: "rejected",
              rateLimitType: "five_hour",
              resetsAt,
              overageStatus: "rejected",
            },
            uuid: "00000000-0000-4000-8000-000000000630",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        // The parked rate-limit frame rides along with the wake output; it
        // must not request a continuation on its own.
        assert.lengthOf(harness.continuationRequests, 0);
        yield* harness.offerAndWait(
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000631",
            error: "rate_limit",
          }),
        );
        assert.lengthOf(harness.continuationRequests, 1);
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000632",
            result: "You've hit your session limit · resets 11:10am (Australia/Sydney)",
            isError: true,
            apiErrorStatus: 429,
            terminalReason: "api_error",
            origin: { kind: "task-notification" },
          }),
        );
        assert.lengthOf(harness.continuationRequests, 1);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-limit-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal?.status, "failed");
        if (terminal === undefined || terminal.status !== "failed") return;
        assert.equal(terminal.failure.class, "usage_limit");
        assert.equal(terminal.failure.resetAt, "2026-09-25T01:10:00.000Z");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("leaves buffered wake messages for the continuation queued behind a user turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-4a"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(harness.sdkMessages, wakeResult);
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-4b"),
            text: "How is the build going?",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );

        // The user prompt reaches the CLI and the buffer stays untouched: the
        // wake result must not settle the user turn or surface under it.
        yield* awaitUntil(() => harness.offeredMessages.length === 2, "user prompt offered");
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000105",
            result: "The build passed; nothing else pending.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "user turn terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.isFalse(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
          ),
        );

        // The continuation run queued behind the user turn drains the wake
        // output afterwards.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-4c"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "continuation terminal");
        assert.equal(harness.terminalEvents()[2]?.status, "completed");
        assert.lengthOf(harness.offeredMessages, 2);
        assert.isTrue(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
          ),
        );
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type !== "provider_thread.updated" &&
              JSON.stringify(event).includes(WAKE_TASK_ID),
          ),
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("terminalizes an agent server wake from a positive task-notification result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const wakeText = "The background command completed.";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-agent-server-wake"),
            text: "Background task completed.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "server",
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-00000000010b",
            text: wakeText,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010c",
            result: wakeText,
            numTurns: 154,
            origin: { kind: "task-notification" },
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "server wake terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-agent-server-next"),
            text: "What finished?",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010d",
            result: "The background command finished.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "queued turn terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("terminalizes a user mobile turn from a positive task-notification result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const fallbackText = "The ordinary mobile turn completed.";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-mobile-notif-origin"),
            text: "Complete this task.",
            attachments: [],
            messageCreationSource: "mobile",
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010e",
            result: fallbackText,
            numTurns: 60,
            origin: { kind: "task-notification" },
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "mobile turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        assert.isTrue(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === fallbackText,
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("ignores a zero-turn task-notification origin result during a normal user turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const probeAssistantText = "Probe after stale task-notification result.";
        const recoveryAssistantText = "Recovered after the interrupt; continuing.";
        const staleResultText = STALE_TASK_NOTIFICATION_RESULT_TEXT;
        const hasMessageText = (text: string) =>
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === text,
          );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-stale-notif-1"),
            text: "Continue after interrupt.",
            attachments: [],
          }),
        );
        yield* awaitUntil(() => harness.offeredMessages.length === 1, "recovery prompt offered");

        // Live interleaving seen after interrupt recovery: a stale stopped
        // task_notification and its task-notification-origin result arrive
        // before the real root assistant stream.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_notification",
            task_id: "task-stale-stopped",
            tool_use_id: "toolu-stale-stopped",
            status: "stopped",
            output_file: "/tmp/task-stale-stopped.log",
            summary: "",
            uuid: "00000000-0000-4000-8000-000000000107",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, staleTaskNotificationResult);
        // Queue-ordered probe: once this assistant text is emitted, the stale
        // origin result ahead of it has been consumed.
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-00000000010a",
            text: probeAssistantText,
          }),
        );

        yield* awaitUntil(
          () => hasMessageText(probeAssistantText),
          "probe assistant after stale task-notification result",
        );
        assert.lengthOf(harness.terminalEvents(), 0);
        assert.isFalse(hasMessageText(staleResultText));

        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000108",
            text: recoveryAssistantText,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000109",
            result: recoveryAssistantText,
          }),
        );

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "user turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        assert.isTrue(hasMessageText(recoveryAssistantText));
        assert.isFalse(hasMessageText(staleResultText));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("terminalizes a zero-turn task-notification result in a provider continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-zero-continuation-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010f",
            result: "Wake result with no model turns.",
            numTurns: 0,
            origin: { kind: "task-notification" },
          }),
        );
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-zero-continuation-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "emits one interrupted terminal for a positive task-notification result racing interrupt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const closeGate = yield* Deferred.make<void>();
          const testScope = yield* Scope.Scope;
          yield* Scope.addFinalizer(testScope, Deferred.succeed(closeGate, undefined));
          const interruptStarted = yield* Deferred.make<void>();
          const harness = yield* makeWakeHarnessWithOptions({
            close: (sdkMessages) =>
              Deferred.await(closeGate).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
            stopTask: () => Effect.void,
            interrupt: Deferred.succeed(interruptStarted, undefined),
          });
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const now = yield* DateTime.now;
          const attemptId = RunAttemptId.make("attempt-claude-interrupt-positive-notif");
          const providerTurnId = idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          });

          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId,
              text: "Stop this task.",
              attachments: [],
            }),
          );
          yield* harness.runtime
            .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interruptStarted);
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000115",
              result: "Late result after interrupt.",
              numTurns: 7,
              origin: { kind: "task-notification" },
            }),
          );
          const terminalized = Exit.isSuccess(
            yield* awaitUntil(
              () => harness.terminalEvents().length === 1,
              "interrupted terminal",
            ).pipe(Effect.exit),
          );
          yield* Deferred.succeed(closeGate, undefined);
          assert.isTrue(terminalized);
          assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
          assert.lengthOf(harness.terminalEvents(), 1);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("drops zero-turn task-notification debris racing interrupt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const closeGate = yield* Deferred.make<void>();
        const testScope = yield* Scope.Scope;
        yield* Scope.addFinalizer(testScope, Deferred.succeed(closeGate, undefined));
        const interruptStarted = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          close: (sdkMessages) =>
            Deferred.await(closeGate).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
          stopTask: () => Effect.void,
          interrupt: Deferred.succeed(interruptStarted, undefined),
        });
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-claude-interrupt-zero-notif");
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });
        const staleText = "Zero-turn debris must not leak.";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId,
            text: "Stop this task.",
            attachments: [],
          }),
        );
        yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(interruptStarted);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000116",
            result: staleText,
            numTurns: 0,
            origin: { kind: "task-notification" },
          }),
        );
        let debrisYields = 0;
        yield* awaitUntil(() => debrisYields++ >= 50, "zero-turn debris consumed");
        yield* Deferred.succeed(closeGate, undefined);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted terminal");
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        assert.isFalse(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === staleText,
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("fails a positive task-notification error result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-positive-notif-error"),
            text: "Run the task.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000117",
            result: "The task failed.",
            numTurns: 7,
            origin: { kind: "task-notification" },
            subtype: "error_during_execution",
            isError: true,
            errors: ["The task failed."],
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "failed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("settles a continuation turn immediately when no wake output is buffered", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-3"),
            text: "Background task completed.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "spurious terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        assert.lengthOf(harness.offeredMessages, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("fails a woken reply that its process never finished", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
        const start = (attemptId: string, ordinal: number, continuation: boolean) =>
          Effect.gen(function* () {
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make(attemptId),
                providerTurnOrdinal: ordinal,
                text: "Run the build in the background.",
                attachments: [],
                ...(continuation
                  ? { messageCreatedBy: "agent", messageCreationSource: "provider" }
                  : {}),
              }),
            );
          });
        yield* start("attempt-claude-wake-cut-launch", 1, false);
        yield* Queue.offerAll(harness.sdkMessages, [
          wakeTaskStarted,
          turnOneResult,
          wakeNotification,
          wakeTurnInit,
        ]);
        yield* Queue.take(harness.terminalReceipts);
        yield* Queue.take(harness.continuationReceipts);
        yield* harness.offerAndWait(
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000001012",
            text: WAKE_ASSISTANT_TEXT,
          }),
        );
        yield* Queue.shutdown(harness.sdkMessages);

        yield* start("attempt-claude-wake-cut-replay", 2, true);

        const cut = yield* Queue.take(harness.terminalReceipts);
        assert.equal(cut.status, "failed");
        assert.equal(cut.failure?.code, "provider_process_exited");
        assert.isTrue(
          harness.events.some(
            (event) =>
              event.type === "message.updated" && event.message.text === WAKE_ASSISTANT_TEXT,
          ),
        );
        assert.lengthOf(harness.processQueues, 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("prompts Claude to continue when a woken reply recovers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-wake-recovery"),
            text: "Continue where you left off.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            continuation: "prompt",
          }),
        );

        // The turn it follows has ended, so only this prompt starts Claude again.
        assert.lengthOf(harness.offeredMessages, 1);
        assert.lengthOf(harness.terminalEvents(), 0);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "wake-recovery-result", result: "Done" }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "recovery terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  // The CLI sends one frame per content block, each carrying the id of the
  // native message it belongs to.
  const makeSubagentAssistantFrames = (input: {
    readonly parentToolUseId: string;
    readonly uuid: string;
    readonly messageId?: string;
    readonly text?: string;
    readonly bashToolUseId?: string;
  }): ReadonlyArray<SDKMessage> =>
    [
      ...(input.text === undefined ? [] : [{ type: "text", text: input.text }]),
      ...(input.bashToolUseId === undefined
        ? []
        : [
            {
              type: "tool_use",
              id: input.bashToolUseId,
              name: "Bash",
              input: { command: "git log -5" },
            },
          ]),
    ].map((block, index) =>
      claudeSdkFrame({
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          id: input.messageId ?? `msg_${input.uuid}`,
          type: "message",
          role: "assistant",
          content: [block],
        },
        parent_tool_use_id: input.parentToolUseId,
        uuid: index === 0 ? input.uuid : `${input.uuid}:${index}`,
        session_id: WAKE_NATIVE_SESSION,
      }),
    );
  const makeSubagentToolResultFrame = (input: {
    readonly parentToolUseId: string;
    readonly uuid: string;
    readonly toolUseId: string;
  }) =>
    claudeSdkFrame({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: input.toolUseId, content: "ok" }],
      },
      parent_tool_use_id: input.parentToolUseId,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const makeSubagentTaskStartedFrame = (input: {
    readonly taskId: string;
    readonly toolUseId: string;
    readonly uuid: string;
  }) =>
    claudeSdkFrame({
      type: "system",
      subtype: "task_started",
      task_id: input.taskId,
      tool_use_id: input.toolUseId,
      description: "Audit recent commits",
      subagent_type: "general-purpose",
      is_backgrounded: true,
      task_type: "local_agent",
      prompt: "Audit the last five commits.",
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  it.effect(
    "captures root and background-child MCP calls on their original Run across the next Run",
    () =>
      Effect.gen(function* () {
        const captured: Array<{ identity: ExecutionHost.HostTurnIdentity; nativeCallId: string }> =
          [];
        const released: string[] = [];
        const harness = yield* makeWakeHarness.pipe(
          Effect.provideService(ExecutionHost.ExecutionHost, {
            prepareTurn: () => Effect.succeed({}),
            captureNativeToolCall: (input) =>
              Effect.sync(() => {
                captured.push(input);
                return `call-${input.nativeCallId}`;
              }),
            releaseNativeToolCall: (token) =>
              Effect.sync(() => {
                released.push(token);
              }),
          }),
        );
        const makeInput = (attempt: string, ordinal: number) => {
          const input = makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: DateTime.makeUnsafe("2026-10-14T00:00:00Z"),
            attemptId: RunAttemptId.make(attempt),
            providerTurnOrdinal: ordinal,
            text: "Continue",
            attachments: [],
          });
          const identity: ExecutionHost.HostTurnIdentity = {
            projectId: input.appThread.projectId,
            threadId: input.threadId,
            runId: input.runId,
            attemptId: input.attemptId,
            providerInstanceId: input.modelSelection.instanceId,
            providerSessionId:
              input.providerThread.providerSessionId ??
              ProviderSessionId.make("provider-session-claude-wake"),
            providerThreadId: input.providerThread.id,
            nativeGeneration: 1,
            nativeThreadRef: input.providerThread.nativeThreadRef,
            cwd: input.runtimePolicy.cwd,
          };
          return { ...input, hostExecutionIdentity: identity };
        };
        const first = makeInput("native-mcp-first", 1);
        const cli = () => ({
          taskId: "task",
          bin: "/nodex/bin",
          skill: "/nodex/skill",
        });
        yield* harness.runtime.startTurn({ ...first, hostCliShell: cli() });
        const hook = harness.getOpenedOptions()?.hooks?.PreToolUse?.[0]?.hooks[0];
        assert.isFunction(hook);
        const hookInput = (
          id: string,
          agentId?: string,
        ): Extract<HookInput, { hook_event_name: "PreToolUse" }> => ({
          hook_event_name: "PreToolUse",
          session_id: WAKE_NATIVE_SESSION,
          transcript_path: "/tmp/transcript",
          cwd: "/workspace",
          tool_name: "mcp__nodex_app__read_page",
          tool_use_id: id,
          tool_input: { pageId: "page-1" },
          ...(agentId === undefined ? {} : { agent_id: agentId }),
        });
        const signal = new AbortController().signal;
        const rootCall = yield* Effect.promise(() =>
          Promise.resolve(hook!(hookInput("root-first"), "root-first", { signal })),
        );
        assert.deepEqual(rootCall, {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            updatedInput: { pageId: "page-1", __nodexExecutionCall: "call-root-first" },
          },
        });
        // Only the application server's calls carry a captured execution identity.
        const foreignCall = yield* Effect.promise(() =>
          Promise.resolve(
            hook!(
              { ...hookInput("foreign-first"), tool_name: "mcp__other_server__read_page" },
              "foreign-first",
              { signal },
            ),
          ),
        );
        assert.deepEqual(foreignCall, {});
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            message: {
              id: "msg-native-mcp",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "root-first",
                  name: "mcp__nodex_app__read_page",
                  input: { pageId: "page-1", __nodexExecutionCall: "call-root-first" },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "native-mcp-root-call",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "dynamic_tool" &&
                event.turnItem.toolName === "mcp__nodex_app__read_page",
            ),
          "native MCP tool projection",
        );
        const displayedCall = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.toolName === "mcp__nodex_app__read_page",
        );
        assert.isDefined(displayedCall);
        if (
          displayedCall?.type === "turn_item.updated" &&
          displayedCall.turnItem.type === "dynamic_tool"
        ) {
          assert.deepEqual(displayedCall.turnItem.input, { pageId: "page-1" });
        }
        yield* harness.offerAndWait(
          makeSubagentTaskStartedFrame({
            taskId: "background-child",
            toolUseId: "launch-child",
            uuid: "child-start",
          }),
        );
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "first-completed", result: "Root completed" }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const second = makeInput("native-mcp-second", 2);
        yield* harness.runtime.startTurn({ ...second, hostCliShell: cli() });
        yield* Effect.promise(() =>
          Promise.resolve(
            hook!(hookInput("child-after-next", "background-child"), "child-after-next", {
              signal,
            }),
          ),
        );
        yield* Effect.promise(() =>
          Promise.resolve(hook!(hookInput("root-second"), "root-second", { signal })),
        );
        assert.deepEqual(
          captured.map((call) => [call.nativeCallId, call.identity.runId]),
          [
            ["root-first", first.runId],
            ["child-after-next", first.runId],
            ["root-second", second.runId],
          ],
        );
        const unknown = yield* Effect.promise(() =>
          Promise.resolve(
            hook!(hookInput("unknown-child", "missing-child"), "unknown-child", { signal }),
          ),
        );
        assert.deepEqual(unknown, {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: "Native execution identity is unavailable.",
          },
        });
        const cancelled = new AbortController();
        cancelled.abort();
        yield* Effect.promise(() =>
          Promise.resolve(
            hook!(hookInput("cancelled-call"), "cancelled-call", { signal: cancelled.signal }),
          ),
        );
        assert.lengthOf(captured, 3);
        const post = harness.getOpenedOptions()?.hooks?.PostToolUse?.[0]?.hooks[0];
        const pre = hookInput("root-first");
        yield* Effect.promise(() =>
          Promise.resolve(
            post!({ ...pre, hook_event_name: "PostToolUse", tool_response: {} }, "root-first", {
              signal,
            }),
          ),
        );
        assert.deepEqual(released, ["call-root-first"]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("reminds only the chat's own Agent of its steps once its conversation compacts", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      let reminder: string | undefined = "Steps left: Build";
      yield* harness.runtime.startTurn({
        ...makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: DateTime.makeUnsafe("2026-10-14T00:00:00Z"),
          attemptId: RunAttemptId.make("steps-after-compaction"),
          providerTurnOrdinal: 1,
          text: "Build it",
          attachments: [],
        }),
        stepsReminder: Effect.sync(() => reminder),
      });
      const registered = harness.getOpenedOptions()?.hooks?.SessionStart?.[0];
      assert.equal(registered?.matcher, "compact");
      const compact = (subagent?: { readonly agent_id: string }) =>
        Effect.promise(() =>
          registered!.hooks[0]!(
            {
              hook_event_name: "SessionStart",
              source: "compact",
              session_id: WAKE_NATIVE_SESSION,
              transcript_path: "/tmp/transcript",
              cwd: "/workspace",
              ...subagent,
            },
            undefined,
            { signal: new AbortController().signal },
          ),
        );
      assert.deepEqual(yield* compact(), {
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: "Steps left: Build",
        },
      });
      assert.deepEqual(yield* compact({ agent_id: "native-subagent" }), {});
      reminder = undefined;
      assert.deepEqual(yield* compact(), {});
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  const makeSubagentNotificationFrame = (input: {
    readonly taskId: string;
    readonly toolUseId: string;
    readonly summary: string;
    readonly uuid: string;
  }) =>
    claudeSdkFrame({
      type: "system",
      subtype: "task_notification",
      task_id: input.taskId,
      tool_use_id: input.toolUseId,
      status: "completed",
      output_file: `/tmp/${input.taskId}.output`,
      summary: input.summary,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const subagentRouting = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    nativeToolIds: ReadonlyArray<string>,
  ) => {
    const childThreadId =
      events.find((event) => event.type === "subagent.updated")?.subagent.childThreadId ??
      undefined;
    const toolThreadIds = new Map<string, Set<string>>();
    for (const event of events) {
      const nativeId =
        event.type === "turn_item.updated" ? event.turnItem.nativeItemRef?.nativeId : undefined;
      if (event.type === "turn_item.updated" && nativeId && nativeToolIds.includes(nativeId)) {
        toolThreadIds.set(
          nativeId,
          (toolThreadIds.get(nativeId) ?? new Set()).add(event.turnItem.threadId),
        );
      }
    }
    const assistantTexts = (threadId: string | undefined) =>
      events.flatMap((event) =>
        event.type === "message.updated" &&
        event.message.role === "assistant" &&
        event.message.threadId === threadId
          ? [event.message.text]
          : [],
      );
    return { childThreadId, toolThreadIds, assistantTexts };
  };

  it.effect("a subagent re-run in the foreground does not join a later wake", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const taskId = "task-foreground-rerun";
        const toolUseId = "toolu_foreground_rerun";
        const userTurn = (attempt: string, providerTurnOrdinal: number) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Go on.",
              attachments: [],
              providerTurnOrdinal,
            }),
          );
        const result = (uuid: string) => makeResultFrame({ uuid, result: "Done." });
        const ended = (uuid: string) =>
          makeSubagentNotificationFrame({ taskId, toolUseId, summary: "AUDITED", uuid });

        yield* userTurn("attempt-rerun-1", 1);
        yield* Queue.offer(
          harness.sdkMessages,
          makeSubagentTaskStartedFrame({
            taskId,
            toolUseId,
            uuid: "00000000-0000-4000-8000-000000000901",
          }),
        );
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000902"));
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        // The backgrounded subagent ends idle; its wake names it.
        yield* Queue.offer(harness.sdkMessages, ended("00000000-0000-4000-8000-000000000903"));
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "subagent wake");
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000904"));
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-rerun-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "wake terminal");

        // A later turn re-runs it in the foreground and starts a background command.
        yield* userTurn("attempt-rerun-3", 3);
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            ...makeSubagentTaskStartedFrame({
              taskId,
              toolUseId,
              uuid: "00000000-0000-4000-8000-000000000905",
            }),
            is_backgrounded: false,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, ended("00000000-0000-4000-8000-000000000906"));
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000907"));
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "third turn terminal");

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(harness.sdkMessages, wakeAssistant);
        yield* awaitUntil(() => harness.continuationRequests.length === 2, "command wake");
        assert.equal(
          harness.continuationRequests[1]?.notification?.summary,
          `Command "${WAKE_TASK_DESCRIPTION}" finished`,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("a turn that fails to start does not expire a queued wake's report", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const userTurn = (
          attempt: string,
          providerTurnOrdinal: number,
          attachments: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["attachments"] = [],
        ) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Go on.",
              attachments,
              providerTurnOrdinal,
            }),
          );

        yield* userTurn("attempt-failed-start-1", 1);
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        // The command ends idle; Claude has not started its wake yet.
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        let notificationYields = 0;
        yield* awaitUntil(() => notificationYields++ >= 50, "notification to be recorded");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        // The next prompt names an attachment that is gone, so it never reaches Claude.
        const missing = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make("thread-claude-wake-12345678-1234-1234-1234-123456789abc"),
          name: "gone.png",
          mimeType: "image/png",
          sizeBytes: 4,
        });
        const failed = yield* Effect.exit(userTurn("attempt-failed-start-2", 2, [missing]));
        assert.isTrue(Exit.isFailure(failed));

        // The user's next prompt runs before Claude's wake does.
        yield* userTurn("attempt-failed-start-3", 2);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000911", result: "Answered." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");

        yield* Queue.offer(harness.sdkMessages, wakeAssistant);
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "command wake");
        assert.equal(
          harness.continuationRequests[0]?.notification?.summary,
          `Command "${WAKE_TASK_DESCRIPTION}" finished`,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a subagent a queued wake turn launches with its continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "a-wake-launched-subagent";
        const TOOL_USE_ID = "toolu_01WakeLaunchedAgent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const firstAttempt = RunAttemptId.make("attempt-claude-wake-subagent-1");
        const userAttempt = RunAttemptId.make("attempt-claude-wake-subagent-2");
        const continuationAttempt = RunAttemptId.make("attempt-claude-wake-subagent-3");
        const runOf = (attemptId: RunAttemptId) => RunId.make(`run-${attemptId}`);
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, stamp(wakeTaskStarted, 0));
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000770", result: "STARTED" }),
            0,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        // While the user's prompt is queued, the wake turn launches a
        // subagent; its lifecycle and child frames follow the wake turn.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: userAttempt,
            text: "Reply with exactly: USER_REPLY",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        const wakeFrames = [
          wakeNotification,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_wake_agent",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: TOOL_USE_ID,
                  name: "Agent",
                  input: { description: "Audit recent commits", prompt: "Audit them." },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000771",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000772",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000773",
            text: "AUDIT_DONE",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "AUDIT_DONE",
            uuid: "00000000-0000-4000-8000-000000000774",
          }),
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: TOOL_USE_ID, content: "AUDIT_DONE" }],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000775",
            session_id: WAKE_NATIVE_SESSION,
          }),
          wakeResult,
          stamp(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000776",
              text: "USER_REPLY",
            }),
            1,
          ),
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000777", result: "USER_REPLY" }),
            1,
          ),
        ];
        for (const frame of wakeFrames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "user turn terminal");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: continuationAttempt,
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "continuation terminal");

        const subagentRuns = harness.events.flatMap((event) =>
          event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === TASK_ID
            ? [event.subagent.runId]
            : [],
        );
        assert.isNotEmpty(subagentRuns);
        assert.isTrue(subagentRuns.every((runId) => runId === runOf(continuationAttempt)));
        const finalSubagent = harness.events.findLast(
          (event) =>
            event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === TASK_ID,
        );
        assert.equal(
          finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
          "completed",
        );
        const userRunItems = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.runId === runOf(userAttempt)
            ? [event.turnItem.type]
            : [],
        );
        assert.deepEqual([...new Set(userRunItems)], ["assistant_message"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("routes a subagent that starts while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-idle-subagent";
        const TOOL_USE_ID = "toolu-idle-subagent";
        const FINAL_REPORT = "Idle auditor done.";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-subagent-1"),
            text: "Wait for background work.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000331",
            result: "Waiting in the background.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        // A native wake turn launches a new subagent while Nodex has no turn.
        const idleFrames = [
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000332",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000333",
            text: "Idle auditor working.",
            bashToolUseId: "toolu-idle-bash",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000334",
            toolUseId: "toolu-idle-bash",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000335",
            text: FINAL_REPORT,
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: FINAL_REPORT,
            uuid: "00000000-0000-4000-8000-000000000336",
          }),
        ];
        for (const frame of idleFrames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000337",
            result: "The idle auditor finished.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-subagent-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

        const routing = subagentRouting(harness.events, ["toolu-idle-bash"]);
        assert.isDefined(routing.childThreadId);
        assert.deepEqual(
          [...(routing.toolThreadIds.get("toolu-idle-bash") ?? [])],
          [routing.childThreadId],
        );
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
          "Idle auditor working.",
          FINAL_REPORT,
        ]);
        assert.deepEqual(routing.assistantTexts(harness.threadId), [
          "Waiting in the background.",
          "The idle auditor finished.",
        ]);
        const finalSubagent = harness.events.findLast((event) => event.type === "subagent.updated");
        assert.equal(
          finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
          "completed",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("streams a background subagent's work while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-live-idle";
        const TOOL_USE_ID = "toolu-live-idle";
        const STRADDLING_BASH = "toolu-live-straddling-bash";
        const IDLE_BASH = "toolu-live-idle-bash";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const latestToolItem = (nativeId: string) =>
          harness.events.findLast(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === nativeId,
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-live-idle-1"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        // The root settles while the subagent's first Bash call still runs.
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000951",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000952",
            bashToolUseId: STRADDLING_BASH,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000953",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

        for (const frame of [
          makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000954",
            toolUseId: STRADDLING_BASH,
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000955",
            text: "Still auditing.",
            bashToolUseId: IDLE_BASH,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_progress",
            task_id: TASK_ID,
            description: "Reading the last commits",
            uuid: "00000000-0000-4000-8000-000000000956",
            session_id: WAKE_NATIVE_SESSION,
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        // Before anything wakes the root, the idle work is already projected.
        yield* awaitUntil(() => {
          const event = latestToolItem(IDLE_BASH);
          return event?.type === "turn_item.updated" && event.turnItem.status === "running";
        }, "idle Bash call");
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.progress === "Reading the last commits",
            ),
          "idle progress",
        );
        const routing = subagentRouting(harness.events, [STRADDLING_BASH, IDLE_BASH]);
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), ["Still auditing."]);
        // The call that spans the turn end keeps the type and input its
        // tool_use gave it during the open turn.
        const straddling = latestToolItem(STRADDLING_BASH);
        const straddlingItem =
          straddling?.type === "turn_item.updated" ? straddling.turnItem : undefined;
        assert.equal(straddlingItem?.status, "completed");
        assert.equal(
          straddlingItem?.type === "command_execution" ? straddlingItem.input : undefined,
          "git log -5",
        );
        assert.equal(harness.continuationRequests.length, 0);

        for (const frame of [
          makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000957",
            toolUseId: IDLE_BASH,
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "Still auditing.",
            uuid: "00000000-0000-4000-8000-000000000958",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000959",
            result: "The auditor finished.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-live-idle-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

        const finalRouting = subagentRouting(harness.events, [STRADDLING_BASH, IDLE_BASH]);
        assert.deepEqual(finalRouting.assistantTexts(finalRouting.childThreadId), [
          "Still auditing.",
        ]);
        for (const nativeId of [STRADDLING_BASH, IDLE_BASH]) {
          assert.deepEqual(
            [...(finalRouting.toolThreadIds.get(nativeId) ?? [])],
            [finalRouting.childThreadId],
          );
          const statuses = harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
          assert.deepEqual(statuses, ["command_execution:running", "command_execution:completed"]);
        }
        const finalSubagent = harness.events.findLast((event) => event.type === "subagent.updated");
        assert.equal(
          finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
          "completed",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a nested subagent's launch in order while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const OUTER_TASK_ID = "task-idle-outer";
        const OUTER_TOOL_USE_ID = "toolu-idle-outer";
        const NESTED_TASK_ID = "task-idle-nested";
        const NESTED_TOOL_USE_ID = "toolu-idle-nested";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-nested-1"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000971",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000972",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

        // While the root is idle, the subagent runs a nested one to completion.
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_idle_nested_launch",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: NESTED_TOOL_USE_ID,
                  name: "Agent",
                  input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
                },
              ],
            },
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000973",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: NESTED_TASK_ID,
            tool_use_id: NESTED_TOOL_USE_ID,
            description: "Nested check",
            subagent_type: "general-purpose",
            is_backgrounded: false,
            spawn_depth: 2,
            task_type: "local_agent",
            prompt: "Reply with NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000974",
            session_id: WAKE_NATIVE_SESSION,
          }),
          // The outer subagent's progress and own work don't wait for the
          // nested start.
          claudeSdkFrame({
            type: "system",
            subtype: "task_progress",
            task_id: OUTER_TASK_ID,
            description: "Waiting on the nested check",
            uuid: "00000000-0000-4000-8000-000000000984",
            session_id: WAKE_NATIVE_SESSION,
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000988",
            messageId: "msg_idle_outer_working",
            text: "OUTER_WORKING",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) => event.type === "message.updated" && event.message.text === "OUTER_WORKING",
            ),
          "outer work while the nested start waits",
        );
        assert.lengthOf(harness.continuationRequests, 0);
        for (const frame of [
          ...makeSubagentAssistantFrames({
            parentToolUseId: NESTED_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000975",
            text: "NESTED_OK",
          }),
          makeSubagentNotificationFrame({
            taskId: NESTED_TASK_ID,
            toolUseId: NESTED_TOOL_USE_ID,
            summary: "NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000976",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000977",
            toolUseId: NESTED_TOOL_USE_ID,
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000978",
            text: "OUTER_DONE",
          }),
          makeSubagentNotificationFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            summary: "OUTER_DONE",
            uuid: "00000000-0000-4000-8000-000000000979",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.progress === "Waiting on the nested check",
            ),
          "outer progress",
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000980",
            result: "The audit finished.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-nested-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

        // The nested Agent call is the nested subagent, never a plain tool row.
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === NESTED_TOOL_USE_ID,
          ),
        );
        const finalSubagents = new Map(
          harness.events.flatMap((event) =>
            event.type === "subagent.updated"
              ? [[event.subagent.nativeTaskRef?.nativeId, event.subagent] as const]
              : [],
          ),
        );
        const outer = finalSubagents.get(OUTER_TASK_ID);
        const nested = finalSubagents.get(NESTED_TASK_ID);
        assert.equal(outer?.status, "completed");
        assert.equal(nested?.status, "completed");
        assert.equal(nested?.parentNodeId, outer?.id);
        assert.deepEqual(
          subagentRouting(harness.events, []).assistantTexts(outer?.childThreadId ?? undefined),
          ["OUTER_WORKING", "OUTER_DONE"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("ends an earlier turn's nested subagent while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const OUTER_TASK_ID = "task-earlier-outer";
        const OUTER_TOOL_USE_ID = "toolu-earlier-outer";
        const NESTED_TASK_ID = "task-earlier-nested";
        const NESTED_TOOL_USE_ID = "toolu-earlier-nested";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const userTurn = (attemptId: string, providerTurnOrdinal: number) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attemptId),
              text: "Keep auditing.",
              attachments: [],
              providerTurnOrdinal,
            }),
          );
        // Turn 1 launches the outer subagent, which starts a nested one.
        yield* userTurn("attempt-claude-earlier-nested-1", 1);
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a01",
          }),
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_earlier_nested_launch",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: NESTED_TOOL_USE_ID,
                  name: "Agent",
                  input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
                },
              ],
            },
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a02",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: NESTED_TASK_ID,
            tool_use_id: NESTED_TOOL_USE_ID,
            description: "Nested check",
            subagent_type: "general-purpose",
            is_backgrounded: false,
            spawn_depth: 2,
            task_type: "local_agent",
            prompt: "Reply with NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000a03",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000a04",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        // A later turn settles, so its context, which never saw the nested
        // launch, is the one the root's idle frames go through.
        yield* userTurn("attempt-claude-earlier-nested-2", 2);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000a05", result: "Still on it." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");

        // The nested subagent ends and its Agent call returns while the root
        // is idle. The outer subagent's next message marks when both are handled.
        for (const frame of [
          makeSubagentNotificationFrame({
            taskId: NESTED_TASK_ID,
            toolUseId: NESTED_TOOL_USE_ID,
            summary: "NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000a06",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a07",
            toolUseId: NESTED_TOOL_USE_ID,
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a08",
            text: "OUTER_AFTER_NESTED",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "message.updated" && event.message.text === "OUTER_AFTER_NESTED",
            ),
          "outer work after the nested call returns",
        );

        // The nested Agent call is the nested subagent, never a plain tool row.
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === NESTED_TOOL_USE_ID,
          ),
        );
        const nested = harness.events.findLast(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.nativeTaskRef?.nativeId === NESTED_TASK_ID,
        );
        assert.equal(nested?.type === "subagent.updated" && nested.subagent.status, "completed");
        assert.lengthOf(harness.continuationRequests, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  // Claude reports a nested subagent's end to the subagent that launched it, so
  // no wake of the root ever carries it: here the root only runs a user turn.
  it.effect("follows a background nested subagent while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const OUTER_TASK_ID = "task-idle-background-outer";
        const OUTER_TOOL_USE_ID = "toolu-idle-background-outer";
        const NESTED_TASK_ID = "task-idle-background-nested";
        const NESTED_TOOL_USE_ID = "toolu-idle-background-nested";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const userTurn = (attemptId: string, providerTurnOrdinal: number) =>
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(attemptId),
            text: "Research in the background.",
            attachments: [],
            providerTurnOrdinal,
          });
        const nestedUpdates = () =>
          harness.events.flatMap((event) =>
            event.type === "subagent.updated" &&
            event.subagent.nativeTaskRef?.nativeId === NESTED_TASK_ID
              ? [event]
              : [],
          );
        const launch = userTurn("attempt-claude-idle-background-nested-1", 1);
        yield* harness.runtime.startTurn(launch);
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000b01",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000b02",
            result: "Researching in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");
        const launchTerminal = harness.terminalEvents()[0]!;

        // While the root is idle, the outer subagent starts a nested one in the
        // background, which works and ends.
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_idle_background_nested_launch",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: NESTED_TOOL_USE_ID,
                  name: "Agent",
                  input: {
                    description: "Nested research",
                    prompt: "Reply with NESTED_OK",
                    run_in_background: true,
                  },
                },
              ],
            },
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000b03",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: NESTED_TASK_ID,
            tool_use_id: NESTED_TOOL_USE_ID,
            description: "Nested research",
            subagent_type: "general-purpose",
            is_backgrounded: true,
            spawn_depth: 2,
            task_type: "local_agent",
            prompt: "Reply with NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000b04",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: NESTED_TOOL_USE_ID,
                  content: [{ type: "text", text: "Async agent launched successfully." }],
                },
              ],
            },
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000b05",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: { isAsync: true, status: "async_launched", agentId: NESTED_TASK_ID },
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: NESTED_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000b06",
            text: "NESTED_OK",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) => event.type === "message.updated" && event.message.text === "NESTED_OK",
            ),
          "nested work while the root is idle",
        );
        // The run that follows its owner follows it too.
        assert.isTrue(nestedUpdates()[0]?.subagent.stoppable);
        assert.deepEqual(
          nestedUpdates().map((event) => [event.subagent.status, event.subagent.runId]),
          [["running", launch.runId]],
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeSubagentNotificationFrame({
            taskId: NESTED_TASK_ID,
            toolUseId: NESTED_TOOL_USE_ID,
            summary: "NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000000b07",
          }),
        );
        yield* awaitUntil(
          () => nestedUpdates().at(-1)?.subagent.status === "completed",
          "nested end while the root is idle",
        );

        // The outer subagent ends during the next user turn, so Claude never wakes the root.
        yield* harness.runtime.startTurn(userTurn("attempt-claude-idle-background-nested-2", 2));
        for (const frame of [
          makeSubagentNotificationFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            summary: "OUTER_DONE",
            uuid: "00000000-0000-4000-8000-000000000b08",
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000b09", result: "Done." }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "user turn terminal");
        assert.lengthOf(harness.continuationRequests, 0);
        assert.equal(nestedUpdates().at(-1)?.subagent.status, "completed");

        // The launch run, whose root turn has ended, stores the nested subagent's
        // conversation and its end.
        const route = {
          threadId: launch.threadId,
          runId: launch.runId,
          attemptId: launch.attemptId,
          providerThreadId: launch.providerThread.id,
        };
        let routing = RunExecutionService.makeProviderEventRoutingState({
          identity: route,
          providerTurnId: launchTerminal.providerTurnId,
        });
        const nestedThreadId = nestedUpdates()[0]?.subagent.childThreadId;
        const accepted = new Set<ProviderAdapter.ProviderAdapterV2Event>();
        for (const event of harness.events) {
          const [routed, next] = RunExecutionService.routeProviderEvent(event, route, routing);
          if (routed) accepted.add(event);
          routing = next;
        }
        assert.isTrue(routing.rootTurnEnded);
        const nestedThreadCreated = harness.events.find(
          (event) => event.type === "app_thread.created" && event.appThread.id === nestedThreadId,
        );
        const nestedReply = harness.events.find(
          (event) =>
            event.type === "message.updated" &&
            event.message.threadId === nestedThreadId &&
            event.message.text === "NESTED_OK",
        );
        assert(nestedThreadCreated !== undefined && nestedReply !== undefined);
        assert.isTrue(accepted.has(nestedThreadCreated));
        assert.isTrue(accepted.has(nestedReply));
        assert.isTrue(accepted.has(nestedUpdates().at(-1)!));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const subagentUpdates = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    taskId: string,
  ) =>
    events.flatMap((event) =>
      event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === taskId
        ? [event.subagent]
        : [],
    );

  // Claude resumes a finished subagent on its own when work it started ends.
  it.effect("follows a subagent Claude resumes while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-idle-resume";
        const TOOL_USE_ID = "toolu-idle-resume";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const turn = (attemptId: string, providerTurnOrdinal: number, wake: boolean) =>
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(attemptId),
            text: wake ? "Background task completed." : "Research in the background.",
            attachments: [],
            providerTurnOrdinal,
            ...(wake
              ? ({ messageCreatedBy: "agent", messageCreationSource: "provider" } as const)
              : {}),
          });
        const updates = () => subagentUpdates(harness.events, TASK_ID);
        yield* harness.runtime.startTurn(turn("attempt-claude-idle-resume-1", 1, false));
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000c01",
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000c02", result: "Started." }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

        // Its end reaches its card while the root is idle, before any wake run.
        yield* Queue.offer(
          harness.sdkMessages,
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "FIRST_DONE",
            uuid: "00000000-0000-4000-8000-000000000c03",
          }),
        );
        yield* awaitUntil(() => updates().at(-1)?.status === "completed", "first end");
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "first wake");
        yield* harness.runtime.startTurn(turn("attempt-claude-idle-resume-2", 2, true));
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000c04", result: "Noted." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "first wake terminal");

        // Claude resumes it under its launch call; only a continuation run can follow it.
        yield* Queue.offer(
          harness.sdkMessages,
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000c05",
          }),
        );
        yield* awaitUntil(() => harness.continuationRequests.length === 2, "resume wake");
        const resumed = turn("attempt-claude-idle-resume-3", 3, true);
        yield* harness.runtime.startTurn(resumed);
        yield* awaitUntil(
          () => updates().at(-1)?.status === "running" && updates().at(-1)?.runId === resumed.runId,
          "resume followed by the continuation run",
        );

        // Claude opens no wake turn while the subagent works, so the run settles
        // and the subagent keeps reaching its card through it.
        yield* TestClock.adjust("2 minutes");
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "resume run settles");
        assert.equal(harness.terminalEvents()[2]?.status, "completed");
        for (const frame of [
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000c06",
            text: "RESUMED_WORK",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "SECOND_DONE",
            uuid: "00000000-0000-4000-8000-000000000c07",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(
          () => updates().at(-1)?.status === "completed" && updates().length > 3,
          "resumed end",
        );
        assert.equal(updates().at(-1)?.runId, resumed.runId);
        assert.isTrue(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.threadId === updates()[0]?.childThreadId &&
              event.message.text === "RESUMED_WORK",
          ),
        );
        // Its end wakes the root again.
        yield* awaitUntil(() => harness.continuationRequests.length === 3, "second wake");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a subagent ended when its buffered resume is overtaken by its end", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-overtaken-resume";
        const TOOL_USE_ID = "toolu-overtaken-resume";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const turn = (attemptId: string, providerTurnOrdinal: number, wake: boolean) =>
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(attemptId),
            text: wake ? "Background task completed." : "Keep going.",
            attachments: [],
            providerTurnOrdinal,
            ...(wake
              ? ({ messageCreatedBy: "agent", messageCreationSource: "provider" } as const)
              : {}),
          });
        const updates = () => subagentUpdates(harness.events, TASK_ID);
        yield* harness.runtime.startTurn(turn("attempt-claude-overtaken-1", 1, false));
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000d01",
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000d02", result: "Started." }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

        // It ends and Claude resumes it while the root is idle; the wake run is still queued.
        for (const frame of [
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "FIRST_DONE",
            uuid: "00000000-0000-4000-8000-000000000d03",
          }),
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000d04",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "wake requested");

        // A person's turn runs first, and the resumed subagent ends during it.
        yield* harness.runtime.startTurn(turn("attempt-claude-overtaken-2", 2, false));
        for (const frame of [
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "SECOND_DONE",
            uuid: "00000000-0000-4000-8000-000000000d05",
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000d06", result: "Done." }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "person turn terminal");
        assert.equal(updates().at(-1)?.status, "completed");
        const endedAt = updates().length;

        // The queued wake run drains what is left, and the resume it held is gone.
        yield* harness.runtime.startTurn(turn("attempt-claude-overtaken-3", 3, true));
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000d07", result: "Noted." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "wake terminal");
        assert.deepEqual(
          updates()
            .slice(endedAt)
            .map((subagent) => subagent.status),
          [],
        );
        assert.equal(updates().at(-1)?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("ends a subagent's open call when the CLI exits while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-idle-exit";
        const BASH = "toolu-idle-exit-bash";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const bashStatuses = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-exit"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: "task-idle-exit",
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000981",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000982",
            bashToolUseId: BASH,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000983",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");
        assert.deepEqual(bashStatuses(), ["command_execution:running"]);

        // The CLI exits before the call returns; its result can never arrive.
        yield* Queue.shutdown(harness.sdkMessages);
        yield* awaitUntil(() => bashStatuses().length === 2, "call ended");
        assert.deepEqual(bashStatuses(), ["command_execution:running", "command_execution:failed"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("ends a subagent's open call when Stop's close of the CLI times out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-idle-close-timeout";
        const BASH = "toolu-idle-close-timeout-bash";
        // close() leaves the stream open, so Stop gives up waiting for it.
        const harness = yield* makeWakeHarnessWithOptions();
        const now = yield* DateTime.now;
        const bashStatuses = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-close-timeout"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: "task-idle-close-timeout",
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000985",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000986",
            bashToolUseId: BASH,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000987",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");
        assert.deepEqual(bashStatuses(), ["command_execution:running"]);

        const stop = yield* harness.runtime
          .interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
            requestRuntimeRestart: true,
          })
          .pipe(Effect.forkScoped);
        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(stop);
        assert.deepEqual(bashStatuses(), [
          "command_execution:running",
          "command_execution:interrupted",
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["before", "after"] as const)(
    "keeps a subagent call's result when the CLI exits before the drain (result %s the nested launch's)",
    (bashResultOrder) =>
      Effect.scoped(
        Effect.gen(function* () {
          const OUTER_TASK_ID = "task-exit-buffered-outer";
          const OUTER_TOOL_USE_ID = "toolu-exit-buffered-outer";
          const NESTED_TASK_ID = "task-exit-buffered-nested";
          const NESTED_TOOL_USE_ID = "toolu-exit-buffered-nested";
          const BASH = "toolu-exit-buffered-bash";
          const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
          const now = yield* DateTime.now;
          const bashItems = () =>
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
                ? [
                    `${event.turnItem.type}:${event.turnItem.status}:${JSON.stringify("input" in event.turnItem ? event.turnItem.input : null)}`,
                  ]
                : [],
            );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-exit-buffered-1"),
              text: "Audit in the background.",
              attachments: [],
            }),
          );
          for (const frame of [
            makeSubagentTaskStartedFrame({
              taskId: OUTER_TASK_ID,
              toolUseId: OUTER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001001",
            }),
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000001002",
              result: "Auditing in the background.",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

          // While the root is idle, the subagent starts Bash; it is projected at once.
          for (const frame of makeSubagentAssistantFrames({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001003",
            bashToolUseId: BASH,
          })) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(() => bashItems().length === 1, "idle Bash call");

          // A nested start buffers, and its launch result waits behind it. Bash's
          // successful result arrives before or after that launch result.
          const bashResultFrame = makeSubagentToolResultFrame({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001006",
            toolUseId: BASH,
          });
          for (const frame of [
            claudeSdkFrame({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: "msg_exit_buffered_nested_launch",
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: NESTED_TOOL_USE_ID,
                    name: "Agent",
                    input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
                  },
                ],
              },
              parent_tool_use_id: OUTER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001004",
              session_id: WAKE_NATIVE_SESSION,
            }),
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: NESTED_TASK_ID,
              tool_use_id: NESTED_TOOL_USE_ID,
              description: "Nested check",
              subagent_type: "general-purpose",
              is_backgrounded: false,
              spawn_depth: 2,
              task_type: "local_agent",
              prompt: "Reply with NESTED_OK",
              uuid: "00000000-0000-4000-8000-000000001005",
              session_id: WAKE_NATIVE_SESSION,
            }),
            ...(bashResultOrder === "before" ? [bashResultFrame] : []),
            ...makeSubagentAssistantFrames({
              parentToolUseId: NESTED_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001007",
              text: "NESTED_OK",
            }),
            makeSubagentNotificationFrame({
              taskId: NESTED_TASK_ID,
              toolUseId: NESTED_TOOL_USE_ID,
              summary: "NESTED_OK",
              uuid: "00000000-0000-4000-8000-000000001008",
            }),
            makeSubagentToolResultFrame({
              parentToolUseId: OUTER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001009",
              toolUseId: NESTED_TOOL_USE_ID,
            }),
            ...(bashResultOrder === "after" ? [bashResultFrame] : []),
            makeSubagentNotificationFrame({
              taskId: OUTER_TASK_ID,
              toolUseId: OUTER_TOOL_USE_ID,
              summary: "OUTER_DONE",
              uuid: "00000000-0000-4000-8000-000000001010",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(
            () => harness.continuationRequests.length === 1,
            "continuation request",
          );

          // The CLI exits before the continuation run drains the wake buffer.
          yield* Queue.shutdown(harness.sdkMessages);
          let quietYields = 0;
          yield* awaitUntil(() => quietYields++ >= 50, "query exit");
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-exit-buffered-2"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          // The first process left all it will say, so nothing opens another one.
          yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");
          assert.equal(harness.terminalEvents()[1]?.status, "completed");
          assert.lengthOf(harness.processQueues, 1);

          const input = JSON.stringify("git log -5");
          assert.deepEqual(bashItems(), [
            `command_execution:running:${input}`,
            `command_execution:completed:${input}`,
          ]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect(
    "ends a subagent's SendMessage with its result when the CLI exits while the resume waits",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const SENDER_TASK_ID = "task-exit-resume-sender";
          const SENDER_TOOL_USE_ID = "toolu-exit-resume-sender";
          const RESUMED_TASK_ID = "task-exit-resume-target";
          const RESUMED_TOOL_USE_ID = "toolu-exit-resume-target";
          const SEND = "toolu-exit-resume-sendmessage";
          const SEND_INPUT = { to: RESUMED_TASK_ID, message: "Check the last commit again." };
          const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
          const now = yield* DateTime.now;
          const sendItems = () =>
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === SEND
                ? [
                    `${event.turnItem.type}:${event.turnItem.status}:${JSON.stringify("input" in event.turnItem ? event.turnItem.input : null)}`,
                  ]
                : [],
            );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-exit-resume-1"),
              text: "Run two auditors in the background.",
              attachments: [],
            }),
          );
          // The target subagent finishes inside the turn; the sender keeps running.
          for (const frame of [
            makeSubagentTaskStartedFrame({
              taskId: SENDER_TASK_ID,
              toolUseId: SENDER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001101",
            }),
            makeSubagentTaskStartedFrame({
              taskId: RESUMED_TASK_ID,
              toolUseId: RESUMED_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001102",
            }),
            makeSubagentNotificationFrame({
              taskId: RESUMED_TASK_ID,
              toolUseId: RESUMED_TOOL_USE_ID,
              summary: "First answer.",
              uuid: "00000000-0000-4000-8000-000000001103",
            }),
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000001104",
              result: "Auditing in the background.",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

          // While the root is idle, the sender resumes the finished subagent.
          // Its SendMessage call is projected at once.
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: "msg_exit_resume_sendmessage",
                type: "message",
                role: "assistant",
                content: [{ type: "tool_use", id: SEND, name: "SendMessage", input: SEND_INPUT }],
              },
              parent_tool_use_id: SENDER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001105",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* awaitUntil(() => sendItems().length >= 1, "idle SendMessage call");

          // The resume's task_started buffers. The SendMessage result names that
          // start's tool use, but its call already shows as a row, so it ends it.
          for (const frame of [
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: RESUMED_TASK_ID,
              tool_use_id: SEND,
              description: "Audit recent commits",
              is_backgrounded: true,
              task_type: "local_agent",
              prompt: SEND_INPUT.message,
              uuid: "00000000-0000-4000-8000-000000001106",
              session_id: WAKE_NATIVE_SESSION,
            }),
            claudeSdkFrame({
              type: "user",
              message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: SEND, content: "Message sent." }],
              },
              parent_tool_use_id: SENDER_TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000001107",
              session_id: WAKE_NATIVE_SESSION,
            }),
            makeSubagentNotificationFrame({
              taskId: RESUMED_TASK_ID,
              toolUseId: SEND,
              summary: "Second answer.",
              uuid: "00000000-0000-4000-8000-000000001108",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(
            () => harness.continuationRequests.length === 1,
            "continuation request",
          );
          const beforeExit = sendItems();

          // The CLI exits before the continuation run drains the wake buffer.
          yield* Queue.shutdown(harness.sdkMessages);
          let quietYields = 0;
          yield* awaitUntil(() => quietYields++ >= 50, "query exit");
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-exit-resume-2"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          // The first process left all it will say, so nothing opens another one.
          yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");
          assert.equal(harness.terminalEvents()[1]?.status, "completed");
          assert.lengthOf(harness.processQueues, 1);

          const input = JSON.stringify(SEND_INPUT);
          assert.deepEqual(beforeExit, [`dynamic_tool:running:${input}`]);
          assert.deepEqual(sendItems(), [
            `dynamic_tool:running:${input}`,
            `dynamic_tool:completed:${input}`,
          ]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("releases held frames before the notification that first names the tool use", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-late-tool-use";
        const TOOL_USE_ID = "toolu-late-tool-use";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-late-tool-use"),
            text: "Run an auditor.",
            attachments: [],
          }),
        );
        const frames = [
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: TASK_ID,
            description: "Audit recent commits",
            task_type: "local_agent",
            prompt: "Audit the last five commits.",
            uuid: "00000000-0000-4000-8000-000000000341",
            session_id: WAKE_NATIVE_SESSION,
          }),
          // task_started carried no tool_use_id, so these frames are held
          // until the notification pairs the task with its tool use. The SDK
          // types tool_use_id as optional; no recorded or logged task_started
          // has omitted it, so this guards the typed contract only.
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000342",
            text: "Working.",
          }),
          // The final answer arrives as one snapshot per text block.
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000344",
            messageId: "msg_late_final",
            text: "Part one.",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000345",
            messageId: "msg_late_final",
            text: "Part two.",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "Part one.\n\nPart two.",
            uuid: "00000000-0000-4000-8000-000000000346",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000347",
            result: "The auditor finished.",
          }),
        ];
        for (const frame of frames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");

        const routing = subagentRouting(harness.events, []);
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
          "Working.",
          "Part one.",
          "Part two.",
        ]);
        assert.deepEqual(routing.assistantTexts(harness.threadId), ["The auditor finished."]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    ["", "none"],
    [" behind another subagent's start without one", "before"],
    [" when another subagent's start without one arrives between its frames", "between"],
  ] as const)(
    "keeps a subagent's frames in order when a late progress names its tool use while the root is idle%s",
    ([, otherStart]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const TASK_ID = "task-late-owner-idle";
          const TOOL_USE_ID = "toolu-late-owner-idle";
          const BASH = "toolu-late-owner-idle-bash";
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const bashStatuses = () =>
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
                ? [`${event.turnItem.type}:${event.turnItem.status}`]
                : [],
            );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-late-owner-idle-1"),
              text: "Audit in the background.",
              attachments: [],
            }),
          );
          // task_started without tool_use_id (optional in the SDK type), then
          // the root settles.
          for (const frame of [
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: TASK_ID,
              description: "Audit recent commits",
              subagent_type: "general-purpose",
              is_backgrounded: true,
              task_type: "local_agent",
              prompt: "Audit the last five commits.",
              uuid: "00000000-0000-4000-8000-000000000a01",
              session_id: WAKE_NATIVE_SESSION,
            }),
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000a02",
              result: "Auditing in the background.",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "launch turn terminal");

          // Another subagent starts while the root is idle, also without a
          // tool_use_id, so its start waits in the wake buffer.
          const otherStartFrame = claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-late-owner-other",
            description: "Check the changelog",
            subagent_type: "general-purpose",
            is_backgrounded: true,
            task_type: "local_agent",
            prompt: "Check the changelog.",
            uuid: "00000000-0000-4000-8000-000000000a09",
            session_id: WAKE_NATIVE_SESSION,
          });
          const progressFrame = claudeSdkFrame({
            type: "system",
            subtype: "task_progress",
            task_id: TASK_ID,
            tool_use_id: TOOL_USE_ID,
            description: "Reading the last commits",
            usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
            uuid: "00000000-0000-4000-8000-000000000a04",
            session_id: WAKE_NATIVE_SESSION,
          });
          const bashResultFrame = makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a05",
            toolUseId: BASH,
          });
          // Root idle: the child's Bash call arrives before anything names the
          // owner's tool use; progress names it before or after the call returns.
          for (const frame of [
            ...(otherStart === "before" ? [otherStartFrame] : []),
            ...makeSubagentAssistantFrames({
              parentToolUseId: TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000000a03",
              text: "First.",
              bashToolUseId: BASH,
            }),
            ...(otherStart === "between"
              ? [otherStartFrame, bashResultFrame, progressFrame]
              : [progressFrame, bashResultFrame]),
            ...makeSubagentAssistantFrames({
              parentToolUseId: TOOL_USE_ID,
              uuid: "00000000-0000-4000-8000-000000000a06",
              text: "Second.",
            }),
            makeSubagentNotificationFrame({
              taskId: TASK_ID,
              toolUseId: TOOL_USE_ID,
              summary: "Second.",
              uuid: "00000000-0000-4000-8000-000000000a07",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* awaitUntil(
            () => harness.continuationRequests.length === 1,
            "continuation request",
          );
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000a08",
              result: "The auditor finished.",
            }),
          );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-late-owner-idle-2"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

          const routing = subagentRouting(harness.events, [BASH]);
          const childTexts = routing.assistantTexts(routing.childThreadId);
          const statuses = bashStatuses();
          // Observed order of child texts and Bash item updates, for diagnosis.
          const trace = harness.events.flatMap((event) =>
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            event.message.threadId === routing.childThreadId
              ? [`text:${event.message.text}#${event.message.id}`]
              : event.type === "turn_item.updated" &&
                  event.turnItem.nativeItemRef?.nativeId === BASH
                ? [`bash:${event.turnItem.status}`]
                : [],
          );
          assert.deepEqual(childTexts, ["First.", "Second."], `trace: ${JSON.stringify(trace)}`);
          assert.deepEqual(
            [...(routing.toolThreadIds.get(BASH) ?? [])],
            [routing.childThreadId],
            `trace: ${JSON.stringify(trace)}`,
          );
          assert.deepEqual(
            statuses,
            ["command_execution:running", "command_execution:completed"],
            `trace: ${JSON.stringify(trace)}`,
          );
          // Progress that waited behind the subagent's frames still reaches its
          // card, and asks for no continuation of its own.
          assert.isTrue(
            harness.events.some(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.progress === "Reading the last commits",
            ),
          );
          assert.lengthOf(harness.continuationRequests, 1);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("does not resolve a newer API retry when replaying a held subagent frame", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-retry-subagent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-retry-subagent"),
            text: "Run an auditor.",
            attachments: [],
          }),
        );
        const frames = [
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000351",
            text: "Held before registration.",
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 2,
            max_retries: 10,
            retry_delay_ms: 1_500,
            error_status: 529,
            error: "overloaded",
            uuid: "00000000-0000-4000-8000-000000000352",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeSubagentTaskStartedFrame({
            taskId: "task-retry-subagent",
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000353",
          }),
        ];
        for (const frame of frames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        const childTexts = () => {
          const routing = subagentRouting(harness.events, []);
          return routing.childThreadId === undefined
            ? []
            : routing.assistantTexts(routing.childThreadId);
        };
        yield* awaitUntil(() => childTexts().length === 1, "replayed subagent text");
        const retryStatuses = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.retry !== undefined
            ? [event.turnItem.status]
            : [],
        );
        assert.deepEqual(retryStatuses, ["running"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("holds subagent frames that precede task_started and shows its result once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-early-subagent";
        const TOOL_USE_ID = "toolu-early-subagent";
        const FINAL_REPORT = "Early auditor done.";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-early-subagent"),
            text: "Run an auditor.",
            attachments: [],
          }),
        );
        const frames = [
          // The SDK can forward child frames before the task_started that
          // registers their subagent.
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000321",
            text: "Starting early.",
            bashToolUseId: "toolu-early-bash",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000322",
            toolUseId: "toolu-early-bash",
          }),
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000323",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000324",
            text: "Still working.",
          }),
          // Progress without a tool_use_id replaces the subagent entry while
          // the per-turn tool-use alias still points at the previous one.
          claudeSdkFrame({
            type: "system",
            subtype: "task_progress",
            task_id: TASK_ID,
            description: "Checking the diffs",
            uuid: "00000000-0000-4000-8000-000000000325",
            session_id: WAKE_NATIVE_SESSION,
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000326",
            text: FINAL_REPORT,
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: FINAL_REPORT,
            uuid: "00000000-0000-4000-8000-000000000327",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000328",
            result: "The auditor finished.",
          }),
        ];
        for (const frame of frames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");

        const routing = subagentRouting(harness.events, ["toolu-early-bash"]);
        assert.isDefined(routing.childThreadId);
        assert.deepEqual(
          [...(routing.toolThreadIds.get("toolu-early-bash") ?? [])],
          [routing.childThreadId],
        );
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
          "Starting early.",
          "Still working.",
          FINAL_REPORT,
        ]);
        assert.deepEqual(routing.assistantTexts(harness.threadId), ["The auditor finished."]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([false, true])(
    "stops one native subagent while its sibling keeps running, owner settled %s",
    (ownerSettled) =>
      Effect.scoped(
        Effect.gen(function* () {
          const stopped: string[] = [];
          let closes = 0;
          const harness = yield* makeWakeHarnessWithOptions({
            stopTask: (taskId) =>
              Effect.sync(() => {
                stopped.push(taskId);
              }),
            interrupt: Effect.die("A child stop must not interrupt its owner"),
            close: () =>
              Effect.sync(() => {
                closes++;
              }),
          });
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-native-child-stop"),
              text: "Start two agents.",
              attachments: [],
            }),
          );
          for (const [taskId, toolUseId, uuid] of [
            ["agent-stop", "toolu-stop", "00000000-0000-4000-8000-000000000801"],
            ["agent-keep", "toolu-keep", "00000000-0000-4000-8000-000000000802"],
          ]) {
            yield* harness.offerAndWait(
              makeSubagentTaskStartedFrame({ taskId: taskId!, toolUseId: toolUseId!, uuid: uuid! }),
            );
            assert.isTrue((yield* Queue.take(harness.subagentReceipts)).subagent.stoppable);
          }
          if (ownerSettled) {
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000000803",
                result: "Agents are working.",
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
          }
          const stop = harness.runtime.stopSubagent;
          assert.isDefined(stop);
          yield* stop!({ providerThread: harness.providerThread, nativeTaskId: "agent-stop" });
          assert.deepEqual(stopped, ["agent-stop"]);
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...makeSubagentNotificationFrame({
                taskId: "agent-stop",
                toolUseId: "toolu-stop",
                summary: "Stopped by user",
                uuid: "00000000-0000-4000-8000-000000000804",
              }),
              status: "stopped",
            }),
          );
          if (ownerSettled) {
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("attempt-native-child-stop-wake"),
                text: "Background task stopped.",
                attachments: [],
                providerTurnOrdinal: 2,
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            );
          }
          const stoppedEvent = yield* Queue.take(harness.subagentReceipts);
          assert.equal(stoppedEvent.subagent.status, "cancelled");
          const tasks = harness.events.filter((event) => event.type === "subagent.updated");
          assert.equal(
            tasks.findLast((event) => event.subagent.nativeTaskRef?.nativeId === "agent-stop")
              ?.subagent.status,
            "cancelled",
          );
          assert.equal(
            tasks.findLast((event) => event.subagent.nativeTaskRef?.nativeId === "agent-keep")
              ?.subagent.status,
            "running",
          );
          assert.lengthOf(harness.terminalEvents(), ownerSettled ? 1 : 0);
          yield* stop!({ providerThread: harness.providerThread, nativeTaskId: "agent-stop" });
          assert.deepEqual(stopped, ["agent-stop"]);
          assert.equal(closes, 0);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["requested", "observed-before", "observed-after", "inherit", "unknown"] as const)(
    "records the subagent model from %s without inheriting the parent override",
    (source) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const toolUseId = "toolu-subagent-model";
          const parentModel = "claude-opus-4-6";
          const observedModel = "claude-haiku-4-5-20251001";
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-subagent-model"),
              text: "Spawn a Haiku subagent.",
              attachments: [],
              modelSelection: { ...CLAUDE_TEST_MODEL_SELECTION, model: parentModel },
            }),
          );
          const observed = claudeSdkFrame({
            type: "assistant",
            parent_tool_use_id: toolUseId,
            message: {
              model: observedModel,
              id: "msg_subagent_model_observed",
              type: "message",
              role: "assistant",
              content: [{ type: "text", text: "Solving." }],
            },
            uuid: "00000000-0000-4000-8000-000000000206",
            session_id: WAKE_NATIVE_SESSION,
          });
          if (source === "observed-before") yield* Queue.offer(harness.sdkMessages, observed);
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "assistant",
              parent_tool_use_id: null,
              message: {
                model: parentModel,
                id: "msg_subagent_model_launch",
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: toolUseId,
                    name: "Agent",
                    input: {
                      description: "Haiku puzzle",
                      subagent_type: "general-purpose",
                      ...(source === "unknown"
                        ? {}
                        : { model: source === "inherit" ? "inherit" : "haiku" }),
                      prompt: "Solve the puzzle.",
                    },
                  },
                ],
              },
              uuid: "00000000-0000-4000-8000-000000000209",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "task-subagent-model",
              tool_use_id: toolUseId,
              description: "Haiku puzzle",
              task_type: "local_agent",
              uuid: "00000000-0000-4000-8000-000000000207",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          if (source === "observed-after") yield* Queue.offer(harness.sdkMessages, observed);
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000208",
              result: "Spawned the subagent.",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          const subagents = harness.events.filter((event) => event.type === "subagent.updated");
          // Aliases and dated ids are recorded as the catalog slug.
          const observedSlug = "claude-haiku-4-5";
          const initialModel =
            source === "observed-before"
              ? observedSlug
              : source === "inherit"
                ? parentModel
                : source === "unknown"
                  ? null
                  : "claude-haiku-5-5";
          assert.equal(subagents[0]?.subagent.model, initialModel);
          assert.equal(
            subagents.at(-1)?.subagent.model,
            source.startsWith("observed") ? observedSlug : initialModel,
          );
          const child = harness.events.find((event) => event.type === "app_thread.created");
          assert.equal(child?.appThread.modelSelection?.model, initialModel ?? parentModel);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each([
    { agentModel: "opus", slug: "claude-opus-5-6", requested: undefined, expected: "max" },
    { agentModel: "opus", slug: "claude-opus-5-6", requested: "low", expected: "low" },
    // claude-haiku-4-5 offers no effort, so none is sent or shown for it.
    { agentModel: "haiku-4.5", slug: "claude-haiku-4-5", requested: undefined, expected: null },
  ])(
    "records the effort a $agentModel subagent runs at (Agent effort $requested)",
    ({ agentModel, slug, requested, expected }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          const toolUseId = "toolu-subagent-effort";
          const parentSelection = {
            instanceId: CLAUDE_TEST_MODEL_SELECTION.instanceId,
            model: "claude-opus-4-6",
            options: [
              { id: "effort", value: "max" },
              { id: "fastMode", value: false },
            ],
          } satisfies ModelSelection;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-subagent-effort"),
              text: "Spawn a subagent.",
              attachments: [],
              modelSelection: parentSelection,
            }),
          );
          for (const frame of [
            claudeSdkFrame({
              type: "assistant",
              parent_tool_use_id: null,
              message: {
                model: parentSelection.model,
                id: "msg_subagent_effort_launch",
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: toolUseId,
                    name: "Agent",
                    input: {
                      description: "Research",
                      subagent_type: "general-purpose",
                      model: agentModel,
                      ...(requested === undefined ? {} : { effort: requested }),
                      prompt: "Research the topic.",
                    },
                  },
                ],
              },
              uuid: "00000000-0000-4000-8000-000000000211",
              session_id: WAKE_NATIVE_SESSION,
            }),
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "task-subagent-effort",
              tool_use_id: toolUseId,
              description: "Research",
              task_type: "local_agent",
              uuid: "00000000-0000-4000-8000-000000000212",
              session_id: WAKE_NATIVE_SESSION,
            }),
            // The reply names the model the alias resolved to.
            claudeSdkFrame({
              type: "assistant",
              parent_tool_use_id: toolUseId,
              message: {
                model: slug,
                id: "msg_subagent_effort_observed",
                type: "message",
                role: "assistant",
                content: [{ type: "text", text: "Researching." }],
              },
              uuid: "00000000-0000-4000-8000-000000000213",
              session_id: WAKE_NATIVE_SESSION,
            }),
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000214",
              result: "Spawned the subagent.",
            }),
          ]) {
            yield* Queue.offer(harness.sdkMessages, frame);
          }
          yield* Queue.take(harness.terminalReceipts);

          // The alias is stored as its slug, so the reply is no model change,
          // and the parent's fast mode stays with the parent.
          const subagentSelection = {
            instanceId: parentSelection.instanceId,
            model: slug,
            ...(expected === null ? {} : { options: [{ id: "effort", value: expected }] }),
          };
          const child = harness.events.find((event) => event.type === "app_thread.created");
          assert.deepEqual(child?.appThread.modelSelection, subagentSelection);
          const subagents = harness.events.filter((event) => event.type === "subagent.updated");
          assert.deepEqual(
            subagents.map((event) => event.subagent.modelSelection),
            subagents.map(() => subagentSelection),
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("resolves a subagent's model and effort against the instance's custom models", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TUNED_TOOL_USE_ID = "toolu-effort-custom-tuned";
        const SHADOW_TOOL_USE_ID = "toolu-effort-custom-shadow";
        const harness = yield* makeWakeHarnessWithOptions({
          settings: CUSTOM_MODEL_CLAUDE_SETTINGS,
        });
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-subagent-custom-effort"),
            text: "Spawn subagents on custom models.",
            attachments: [],
          }),
        );
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            parent_tool_use_id: null,
            message: {
              model: CLAUDE_TEST_MODEL_SELECTION.model,
              id: "msg_custom_effort_launch",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: TUNED_TOOL_USE_ID,
                  name: "Agent",
                  input: {
                    description: "Tuned",
                    subagent_type: "general-purpose",
                    model: "claude-custom-tuned",
                    effort: "brutal",
                    prompt: "Check one thing.",
                  },
                },
                {
                  type: "tool_use",
                  id: SHADOW_TOOL_USE_ID,
                  name: "Agent",
                  input: {
                    description: "Shadow",
                    subagent_type: "general-purpose",
                    model: "opus",
                    prompt: "Check another thing.",
                  },
                },
              ],
            },
            uuid: "00000000-0000-4000-8000-000000000231",
            session_id: WAKE_NATIVE_SESSION,
          }),
          ...[TUNED_TOOL_USE_ID, SHADOW_TOOL_USE_ID].map((id, index) =>
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: `task-${id}`,
              tool_use_id: id,
              description: id,
              task_type: "local_agent",
              uuid: `00000000-0000-4000-8000-00000000023${index + 2}`,
              session_id: WAKE_NATIVE_SESSION,
            }),
          ),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000234",
            result: "Spawned the subagents.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* Queue.take(harness.terminalReceipts);

        const selections = Object.fromEntries(
          harness.events.flatMap((event) =>
            event.type === "subagent.updated"
              ? [[event.subagent.nativeTaskRef?.nativeId, event.subagent.modelSelection] as const]
              : [],
          ),
        );
        const instanceId = CLAUDE_TEST_MODEL_SELECTION.instanceId;
        assert.deepEqual(selections, {
          // The custom model's own effort levels apply.
          [`task-${TUNED_TOOL_USE_ID}`]: {
            instanceId,
            model: "claude-custom-tuned",
            options: [{ id: "effort", value: "brutal" }],
          },
          // The custom slug is not resolved to the built-in model it shadows.
          [`task-${SHADOW_TOOL_USE_ID}`]: { instanceId, model: "opus" },
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("gives a nested subagent its own effort, else the one its owner runs at", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const OUTER_TOOL_USE_ID = "toolu-effort-outer";
        const INHERITING_TOOL_USE_ID = "toolu-effort-nested-inheriting";
        const OVERRIDING_TOOL_USE_ID = "toolu-effort-nested-overriding";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const parentSelection = {
          instanceId: CLAUDE_TEST_MODEL_SELECTION.instanceId,
          model: "claude-opus-4-6",
          options: [{ id: "effort", value: "high" }],
        } satisfies ModelSelection;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-subagent-nested-effort"),
            text: "Spawn a subagent that spawns two more.",
            attachments: [],
            modelSelection: parentSelection,
          }),
        );
        const agentCall = (id: string, effort?: string) => ({
          type: "tool_use" as const,
          id,
          name: "Agent",
          input: {
            description: id,
            subagent_type: "general-purpose",
            ...(effort === undefined ? {} : { effort }),
            prompt: "Check one thing.",
          },
        });
        const taskStarted = (id: string, uuid: string) =>
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: `task-${id}`,
            tool_use_id: id,
            description: id,
            task_type: "local_agent",
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          });
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            parent_tool_use_id: null,
            message: {
              model: parentSelection.model,
              id: "msg_nested_effort_outer_launch",
              type: "message",
              role: "assistant",
              content: [agentCall(OUTER_TOOL_USE_ID, "low")],
            },
            uuid: "00000000-0000-4000-8000-000000000221",
            session_id: WAKE_NATIVE_SESSION,
          }),
          taskStarted(OUTER_TOOL_USE_ID, "00000000-0000-4000-8000-000000000222"),
          // The outer subagent's own Agent calls arrive in its snapshot.
          claudeSdkFrame({
            type: "assistant",
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            message: {
              model: parentSelection.model,
              id: "msg_nested_effort_inner_launch",
              type: "message",
              role: "assistant",
              content: [
                agentCall(INHERITING_TOOL_USE_ID),
                agentCall(OVERRIDING_TOOL_USE_ID, "max"),
              ],
            },
            uuid: "00000000-0000-4000-8000-000000000223",
            session_id: WAKE_NATIVE_SESSION,
          }),
          taskStarted(INHERITING_TOOL_USE_ID, "00000000-0000-4000-8000-000000000224"),
          taskStarted(OVERRIDING_TOOL_USE_ID, "00000000-0000-4000-8000-000000000225"),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000226",
            result: "Spawned the subagents.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* Queue.take(harness.terminalReceipts);

        const efforts = new Map(
          harness.events.flatMap((event) =>
            event.type === "subagent.updated"
              ? [
                  [
                    event.subagent.nativeTaskRef?.nativeId,
                    getModelSelectionStringOptionValue(event.subagent.modelSelection, "effort"),
                  ] as const,
                ]
              : [],
          ),
        );
        assert.deepEqual(Object.fromEntries(efforts), {
          [`task-${OUTER_TOOL_USE_ID}`]: "low",
          [`task-${INHERITING_TOOL_USE_ID}`]: "low",
          [`task-${OVERRIDING_TOOL_USE_ID}`]: "max",
        });
        const childEfforts = harness.events.flatMap((event) =>
          event.type === "app_thread.created" && event.appThread.id !== harness.threadId
            ? [getModelSelectionStringOptionValue(event.appThread.modelSelection, "effort")]
            : [],
        );
        assert.deepEqual(childEfforts, ["low", "low", "max"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("extracts text from direct content-block subagent results", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "task-direct-content-blocks";
        const SUBAGENT_TOOL_USE_ID = "toolu-direct-content-blocks";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const subagentEvents = () =>
          harness.events.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "subagent.updated" }
            > => event.type === "subagent.updated",
          );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-direct-content-blocks"),
            text: "Delegate this task.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Delegated task",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Return the result.",
            uuid: "00000000-0000-4000-8000-000000000206",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* awaitUntil(() => subagentEvents().length === 1, "subagent node created");

        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: SUBAGENT_TOOL_USE_ID,
                  content: [
                    { type: "text", text: "First line." },
                    { type: "text", text: "Second line." },
                  ],
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000207",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* awaitUntil(
          () => subagentEvents().at(-1)?.subagent.status === "completed",
          "subagent terminal",
        );

        assert.equal(subagentEvents().at(-1)?.subagent.result, "First line.\nSecond line.");

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000208",
            result: "Delegation completed.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("releases the idle pin when a post-settle subagent stops without completing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "task-wake-subagent-stopped";
        const subagentTaskStarted = claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: "toolu-wake-subagent-stopped",
          description: "Long-running research task",
          subagent_type: "general-purpose",
          task_type: "local_agent",
          prompt: "Investigate the flaky test.",
          uuid: "00000000-0000-4000-8000-000000000301",
          session_id: WAKE_NATIVE_SESSION,
        });
        const subagentStoppedNotification = claudeSdkFrame({
          type: "system",
          subtype: "task_notification",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: "toolu-wake-subagent-stopped",
          status: "stopped",
          output_file: "/tmp/task-wake-subagent-stopped.output",
          summary: "Agent was stopped before finishing.",
          uuid: "00000000-0000-4000-8000-000000000302",
          session_id: WAKE_NATIVE_SESSION,
        });

        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const subagentEvents = () =>
          harness.events.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "subagent.updated" }
            > => event.type === "subagent.updated",
          );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-7a"),
            text: "Spawn a background subagent and stop.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, subagentTaskStarted);
        yield* awaitUntil(() => subagentEvents().length >= 1, "subagent node created");
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000303",
            result: "Spawned the subagent in the background.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(harness.sdkMessages, subagentStoppedNotification);
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000304",
            result: "The subagent was stopped.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-7b"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

        assert.equal(subagentEvents().at(-1)?.subagent.status, "cancelled");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("re-opens a resumed subagent whose task_started races past settle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "task-resume-postsettle";
        const SUBAGENT_TOOL_USE_ID = "toolu-resume-postsettle";
        const RESUME_TOOL_USE_ID = "toolu-resume-postsettle-sendmessage";
        const FIRST_SUMMARY = "Answered early.";
        const SECOND_SUMMARY = "RESUME_SETTLE_DONE";
        const subagentTaskStarted = claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: SUBAGENT_TOOL_USE_ID,
          description: "Sleep then echo done token",
          subagent_type: "general-purpose",
          task_type: "local_agent",
          prompt: "Run the shell command, then return exactly RESUME_SETTLE_DONE.",
          uuid: "00000000-0000-4000-8000-000000000501",
          session_id: WAKE_NATIVE_SESSION,
        });
        const firstNotification = claudeSdkFrame({
          type: "system",
          subtype: "task_notification",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: SUBAGENT_TOOL_USE_ID,
          status: "completed",
          output_file: "/tmp/task-resume-postsettle.output",
          summary: FIRST_SUMMARY,
          uuid: "00000000-0000-4000-8000-000000000502",
          session_id: WAKE_NATIVE_SESSION,
        });
        const resumeTaskStarted = claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: RESUME_TOOL_USE_ID,
          description: "Sleep then echo done token",
          is_backgrounded: true,
          task_type: "local_agent",
          uuid: "00000000-0000-4000-8000-000000000505",
          session_id: WAKE_NATIVE_SESSION,
        });
        // As recorded in claude_background_subagent_lifecycle: the resumed
        // run's notification carries the SendMessage call's tool_use_id.
        const secondNotification = claudeSdkFrame({
          type: "system",
          subtype: "task_notification",
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: RESUME_TOOL_USE_ID,
          status: "completed",
          output_file: "/tmp/task-resume-postsettle.output",
          summary: SECOND_SUMMARY,
          uuid: "00000000-0000-4000-8000-000000000506",
          session_id: WAKE_NATIVE_SESSION,
        });

        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const subagentEvents = () =>
          harness.events.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "subagent.updated" }
            > => event.type === "subagent.updated",
          );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-9a"),
            text: "Spawn a background subagent and stop.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, subagentTaskStarted);
        yield* awaitUntil(() => subagentEvents().length >= 1, "subagent node created");
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000503",
            result: "Spawned the subagent in the background.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        yield* Queue.offer(harness.sdkMessages, firstNotification);
        yield* awaitUntil(
          () => harness.continuationRequests.length === 1,
          "first continuation request",
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000504",
            result: "The subagent answered early.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-9b"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");
        assert.equal(subagentEvents().at(-1)?.subagent.status, "completed");
        assert.equal(subagentEvents().at(-1)?.subagent.result, FIRST_SUMMARY);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        // The resume task_started races past settle: no turn is active, so it
        // must re-open the session registry entry (pinning idle again) and
        // buffer for replay. Its notification then counts as wake evidence
        // and carries the new summary as the continuation detail. The resume
        // rides on a SendMessage tool call whose frames race past settle too;
        // on drain replay the SendMessage tool_result is a delivery ACK and
        // must not terminalize the re-opened subagent.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_resume_postsettle_sendmessage",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: RESUME_TOOL_USE_ID,
                  name: "SendMessage",
                  input: {
                    to: SUBAGENT_TASK_ID,
                    summary: "Resume the subagent",
                    message: "Continue and return the token.",
                  },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000508",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, resumeTaskStarted);
        // Shaped like the recorded SendMessage ACK in
        // claude_background_subagent_lifecycle: the text block is the JSON of
        // tool_use_result, and "message" names the agent's short id.
        const resumeAck = {
          success: true,
          message: `Resuming agent ${SUBAGENT_TASK_ID.slice(0, 7)}`,
          resumedAgentId: SUBAGENT_TASK_ID,
          pin: { id: SUBAGENT_TASK_ID, name: SUBAGENT_TASK_ID, ref: "42ab31" },
        };
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  tool_use_id: RESUME_TOOL_USE_ID,
                  type: "tool_result",
                  content: [
                    {
                      type: "text",
                      text: encodeJsonString(resumeAck),
                    },
                  ],
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000509",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: resumeAck,
          }),
        );
        // The resumed run's own work follows its task_started into the wake
        // buffer: nothing ingests the child thread until the drain.
        for (const frame of [
          ...makeSubagentAssistantFrames({
            parentToolUseId: SUBAGENT_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000961",
            text: "RESUMED_WORK",
            bashToolUseId: "toolu-resume-postsettle-bash",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: SUBAGENT_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000962",
            toolUseId: "toolu-resume-postsettle-bash",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* Queue.offer(harness.sdkMessages, secondNotification);
        yield* awaitUntil(
          () => harness.continuationRequests.length === 2,
          "second continuation request",
        );
        assert.equal(harness.continuationRequests[1]?.detail, SECOND_SUMMARY);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000507",
            result: "The subagent finished with RESUME_SETTLE_DONE.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-9c"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(
          () => harness.terminalEvents().length === 3,
          "resume continuation terminal",
        );

        // The drained replay re-opens the row (running, stale result cleared)
        // before the second notification terminalizes it again.
        const statuses = subagentEvents().map((event) => event.subagent.status);
        const firstCompleted = statuses.indexOf("completed");
        const reopenedIndex = statuses.lastIndexOf("running");
        assert.isAbove(reopenedIndex, firstCompleted);
        assert.isNull(subagentEvents()[reopenedIndex]?.subagent.result);
        // The drain-replayed reopen re-attributes the subagent to the
        // continuation run performing the replay, so that run's ingestion
        // fiber routes the resumed lifecycle and lingers past settle until
        // the resumed task completes.
        assert.equal(subagentEvents()[reopenedIndex]?.subagent.runId, "run-attempt-claude-wake-9c");
        // The execution node re-opens too, even though the registry entry was
        // already pre-opened by the wake buffer before the drain replay.
        const nodeStatuses = harness.events
          .filter(
            (
              event,
            ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "node.updated" }> =>
              event.type === "node.updated" &&
              event.node.kind === "subagent" &&
              event.node.nativeItemRef?.nativeId === SUBAGENT_TASK_ID,
          )
          .map((event) => event.node.status);
        assert.isAbove(nodeStatuses.lastIndexOf("running"), nodeStatuses.indexOf("completed"));
        const finalSubagent = subagentEvents().at(-1)?.subagent;
        assert.equal(finalSubagent?.status, "completed");
        assert.equal(finalSubagent?.result, SECOND_SUMMARY);
        // The completion keeps the resuming run's attribution.
        assert.equal(finalSubagent?.runId, "run-attempt-claude-wake-9c");
        // Its work is projected once, by the drain that re-opens it.
        const reopenIndex = harness.events.findIndex(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.status === "running" &&
            event.subagent.runId === "run-attempt-claude-wake-9c",
        );
        assert.isAtLeast(reopenIndex, 0);
        const resumedWorkIndexes = harness.events.flatMap((event, index) =>
          event.type === "message.updated" && event.message.text === "RESUMED_WORK" ? [index] : [],
        );
        assert.lengthOf(resumedWorkIndexes, 1);
        assert.isAbove(resumedWorkIndexes[0] ?? -1, reopenIndex);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("resets Waiting roster and wake eligibility when the CLI process is replaced", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-process-reset-",
        });
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => {
                continuationRequests.push(request);
              }),
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(
                    appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                  ),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  // End this process stream so openQuery can replace it.
                  close: Queue.shutdown(sdkMessages),
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-process-reset");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-process-reset"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-process-reset-a"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 1);
        const firstProcess = processQueues[0]!;
        yield* Queue.offer(firstProcess, wakeTaskStarted);
        // The shell leaves the roster before its notification arrives, so
        // nothing runs in this process any more and a model change may
        // replace it. Wake eligibility outlives the empty level.
        yield* Queue.offer(
          firstProcess,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [],
            uuid: "00000000-0000-4000-8000-000000000603",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(firstProcess, turnOneResult);
        yield* awaitUntil(
          () => events.some((event) => event.type === "turn.terminal"),
          "first turn terminal",
        );
        assert.isFalse(yield* hasPendingBackgroundWork);

        const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
        // ProviderTurnStartService marks the thread active before startTurn;
        // the process-reset clear must preserve that status.
        const activeProviderThread = {
          ...providerThread,
          status: "active" as const,
        } satisfies OrchestrationV2ProviderThread;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: activeProviderThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-process-reset-b"),
            text: "Continue after process restart.",
            attachments: [],
            providerTurnOrdinal: 2,
            modelSelection: relaunchSelection,
          }),
        );
        assert.equal(processQueues.length, 2);

        // Process-scoped level resets to empty on CLI (re)start while the
        // starting turn's provider thread remains active (not idle).
        yield* awaitUntil(
          () =>
            providerThreadRosterEvents(events).some(
              (event) =>
                event.providerThread.status === "active" &&
                (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0 &&
                // Prefer the post-replace clear over the initial empty thread.
                event.providerThread.updatedAt !== undefined,
            ),
          "roster cleared on process replace while remaining active",
        );
        // After replace, the in-memory Waiting probe must be false even if a
        // late empty-level event was already present before background work.
        assert.isFalse(yield* hasPendingBackgroundWork);
        const emptyActiveRosterEvents = providerThreadRosterEvents(events).filter(
          (event) =>
            event.providerThread.status === "active" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isAtLeast(emptyActiveRosterEvents.length, 1);
        assert.deepEqual(
          emptyActiveRosterEvents.at(-1)?.providerThread.pendingBackgroundTasks ?? [],
          [],
        );
        assert.equal(emptyActiveRosterEvents.at(-1)?.providerThread.status, "active");

        // A late notification from the previous process must not wake after
        // eligibility was reset with the process. Offer on the new process
        // stream (the old queue is shut down).
        const secondProcess = processQueues[1]!;
        yield* Queue.offer(secondProcess, wakeNotification);
        let settleYields = 0;
        yield* awaitUntil(() => settleYields++ >= 50, "stale notification settle");
        assert.lengthOf(continuationRequests, 0);

        yield* Queue.offer(
          secondProcess,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000602",
            result: "Process restart turn finished.",
          }),
        );
        yield* awaitUntil(
          () => events.filter((event) => event.type === "turn.terminal").length === 2,
          "second turn terminal",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "preserves buffered local_bash notification classification across model/policy query replacement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "nodex-claude-v2-buffer-replace-",
          });
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
          const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
            [];
          const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            crypto: yield* Crypto.Crypto,
            idAllocator,
            continuationRequests: {
              offer: (request) =>
                Effect.sync(() => {
                  continuationRequests.push(request);
                }),
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () =>
                Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,

                    applySelection: () => Effect.void,
                    setHostPermissions: () => Effect.void,
                    readAppliedSettings: Effect.succeed(
                      appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                    ),
                    setPermissionMode: (mode) => Effect.succeed(mode),
                    stopTask: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                }),
              deleteSession: () => Effect.void,
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-buffer-replace");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-claude-buffer-replace"),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-buffer-replace-a"),
              text: "Run the build in the background.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 1);
          const firstProcess = processQueues[0]!;
          yield* Queue.offer(firstProcess, wakeTaskStarted);
          yield* Queue.offer(firstProcess, turnOneResult);
          yield* awaitUntil(
            () => events.some((event) => event.type === "turn.terminal"),
            "first turn terminal",
          );
          assert.isTrue(yield* hasPendingBackgroundWork);

          // Idle completion notification buffers before any continuation runs.
          yield* Queue.offer(firstProcess, wakeNotification);
          let quietYields = 0;
          yield* awaitUntil(() => quietYields++ >= 50, "notification-only quiet window");
          assert.lengthOf(continuationRequests, 0);

          // User turn changes thinking, replacing the query while the wake buffer
          // stays queued for the later provider continuation.
          const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-buffer-replace-user"),
              text: "Switch model while background work completes.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: relaunchSelection,
            }),
          );
          assert.equal(processQueues.length, 2);
          const secondProcess = processQueues[1]!;
          yield* Queue.offer(
            secondProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000701",
              result: "User turn finished after model switch.",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 2,
            "user turn terminal after replace",
          );
          // The terminal notification remains buffered for classification, but
          // notification-only traffic no longer pins pending work.
          assert.isFalse(yield* hasPendingBackgroundWork);
          assert.lengthOf(continuationRequests, 0);

          // Continuation drains the buffered local_bash notification with no
          // fabricated subagent/node and attributes the wake result text.
          yield* Queue.offer(secondProcess, wakeResult);
          yield* awaitUntil(() => continuationRequests.length === 1, "continuation after result");
          assert.equal(continuationRequests[0]?.detail, WAKE_SUMMARY);
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-buffer-replace-cont"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 3,
              modelSelection: relaunchSelection,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 3,
            "continuation terminal after buffered drain",
          );
          assert.isTrue(
            events.some(
              (event) =>
                event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
            ),
          );
          assert.isFalse(
            events.some(
              (event) =>
                event.type === "subagent.updated" ||
                (event.type === "node.updated" && event.node.kind === "subagent"),
            ),
          );
          // Must not re-project the opaque task id as anything but roster history.
          assert.isFalse(
            events.some(
              (event) =>
                event.type !== "provider_thread.updated" &&
                JSON.stringify(event).includes(WAKE_TASK_ID),
            ),
          );
          assert.isFalse(yield* hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect(
    "does not opaque-misclassify a buffered subagent notification across model/policy query replacement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const SUBAGENT_TASK_ID = "task-buffer-replace-subagent";
          const SUBAGENT_TOOL_USE_ID = "toolu-buffer-replace-subagent";
          const SUBAGENT_SUMMARY = "SUB_BUFFER_REPLACE_DONE";
          const subagentTaskStarted = claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Background research",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Research then return SUB_BUFFER_REPLACE_DONE.",
            uuid: "00000000-0000-4000-8000-000000000801",
            session_id: WAKE_NATIVE_SESSION,
          });
          const subagentNotification = claudeSdkFrame({
            type: "system",
            subtype: "task_notification",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            status: "completed",
            output_file: "/tmp/task-buffer-replace-subagent.output",
            summary: SUBAGENT_SUMMARY,
            uuid: "00000000-0000-4000-8000-000000000802",
            session_id: WAKE_NATIVE_SESSION,
          });
          const subagentAsyncAck = claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: SUBAGENT_TOOL_USE_ID,
                  content: [{ type: "text", text: "Async agent launched successfully." }],
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000803",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: {
              isAsync: true,
              status: "async_launched",
              agentId: SUBAGENT_TASK_ID,
              prompt: "Research then return SUB_BUFFER_REPLACE_DONE.",
            },
          });

          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "nodex-claude-v2-subagent-buffer-replace-",
          });
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
          const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
            [];
          const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            crypto: yield* Crypto.Crypto,
            idAllocator,
            continuationRequests: {
              offer: (request) =>
                Effect.sync(() => {
                  continuationRequests.push(request);
                }),
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () =>
                Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,

                    applySelection: () => Effect.void,
                    setHostPermissions: () => Effect.void,
                    readAppliedSettings: Effect.succeed(
                      appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                    ),
                    setPermissionMode: (mode) => Effect.succeed(mode),
                    stopTask: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                }),
              deleteSession: () => Effect.void,
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-subagent-buffer-replace");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-claude-subagent-buffer-replace",
            ),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const subagentEvents = () =>
            events.filter(
              (
                event,
              ): event is Extract<
                ProviderAdapter.ProviderAdapterV2Event,
                { type: "subagent.updated" }
              > => event.type === "subagent.updated",
            );
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-a"),
              text: "Spawn a background subagent and stop.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 1);
          const firstProcess = processQueues[0]!;
          yield* Queue.offer(firstProcess, subagentTaskStarted);
          yield* awaitUntil(() => subagentEvents().length >= 1, "subagent node created");
          assert.equal(subagentEvents()[0]?.subagent.status, "running");
          yield* Queue.offer(firstProcess, subagentAsyncAck);
          yield* Queue.offer(
            firstProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000804",
              result: "Spawned the subagent in the background.",
            }),
          );
          yield* awaitUntil(
            () => events.some((event) => event.type === "turn.terminal"),
            "first turn terminal",
          );
          assert.isTrue(yield* hasPendingBackgroundWork);

          // Session-registered subagent completion buffers; no opaque tombstone.
          yield* Queue.offer(firstProcess, subagentNotification);
          yield* awaitUntil(() => continuationRequests.length === 1, "continuation after notify");
          assert.equal(continuationRequests[0]?.detail, SUBAGENT_SUMMARY);

          // Model-changing user turn replaces the query while continuation stays
          // queued. Process reset must not invent opaque classification for the
          // buffered subagent notification.
          const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-user"),
              text: "Switch model while the subagent completes.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: relaunchSelection,
            }),
          );
          assert.equal(processQueues.length, 2);
          const secondProcess = processQueues[1]!;
          yield* Queue.offer(
            secondProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000805",
              result: "User turn finished after model switch.",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 2,
            "user turn terminal after replace",
          );
          assert.isTrue(yield* hasPendingBackgroundWork);
          assert.lengthOf(continuationRequests, 1);

          yield* Queue.offer(
            secondProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000806",
              result: "The subagent finished with SUB_BUFFER_REPLACE_DONE.",
            }),
          );
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-cont"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 3,
              modelSelection: relaunchSelection,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 3,
            "continuation terminal after buffered subagent drain",
          );

          const finalSubagent = subagentEvents().at(-1)?.subagent;
          assert.equal(finalSubagent?.status, "completed");
          assert.equal(finalSubagent?.result, SUBAGENT_SUMMARY);
          assert.equal(finalSubagent?.runId, subagentEvents()[0]?.subagent.runId);
          const subagentNodeEvents = events.filter(
            (
              event,
            ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "node.updated" }> =>
              event.type === "node.updated" &&
              event.node.kind === "subagent" &&
              event.node.nativeItemRef?.nativeId === SUBAGENT_TASK_ID,
          );
          assert.equal(subagentNodeEvents.at(-1)?.node.status, "completed");
          assert.isFalse(yield* hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("refuses a thinking change that would kill a running background subagent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "task-model-change-running-subagent";
        const SUBAGENT_TOOL_USE_ID = "toolu-model-change-running-subagent";
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-model-change-running-subagent-",
        });
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          continuationRequests: { offer: () => Effect.void },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,

                  applySelection: () => Effect.void,
                  setHostPermissions: () => Effect.void,
                  readAppliedSettings: Effect.succeed(
                    appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                  ),
                  setPermissionMode: (mode) => Effect.succeed(mode),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(sdkMessages),
                };
              }),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-model-change-running-subagent");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-claude-model-change-running-subagent",
          ),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        const terminals = () => events.filter((event) => event.type === "turn.terminal");
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-a"),
            text: "Spawn a background subagent and stop.",
            attachments: [],
          }),
        );
        const firstProcess = processQueues[0]!;
        yield* Queue.offer(
          firstProcess,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Background research",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Research, then report.",
            uuid: "00000000-0000-4000-8000-000000000901",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          firstProcess,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000902",
            result: "Spawned the subagent in the background.",
          }),
        );
        yield* awaitUntil(() => terminals().length === 1, "first turn terminal");
        const settledTurn = terminals()[0]!;

        // The subagent runs inside the first CLI process. A thinking change
        // needs another process, so the turn must not start and close this one.
        const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
        const switchTurn = (attempt: string) =>
          runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Switch thinking while the subagent runs.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: relaunchSelection,
            }),
          );
        const refused = yield* switchTurn("attempt-claude-model-change-running-subagent-b").pipe(
          Effect.flip,
        );
        assert.equal(
          makeProviderFailure({ cause: refused, class: "provider_error" }).message,
          new ClaudeAdapterV2.ClaudeBackgroundWorkBlocksQueryReplacementError().message,
        );
        assert.lengthOf(processQueues, 1);

        // Stop ends the background work, so the switch may replace the process.
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: settledTurn.providerTurnId,
          requestRuntimeRestart: true,
        });
        yield* switchTurn("attempt-claude-model-change-running-subagent-c");
        assert.lengthOf(processQueues, 2);

        // The stopped subagent never reports its end, so it must not block
        // later changes on the replacement process either.
        yield* Queue.offer(
          processQueues[1]!,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000903",
            result: "Switched model.",
          }),
        );
        yield* awaitUntil(() => terminals().length === 2, "switched turn terminal");
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-d"),
            text: "Switch back.",
            attachments: [],
            providerTurnOrdinal: 3,
          }),
        );
        assert.lengthOf(processQueues, 3);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "keeps the process and its roster when a thinking change meets a running background shell",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "nodex-claude-v2-replace-open-fail-",
          });
          let openCount = 0;
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
          const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            crypto: yield* Crypto.Crypto,
            idAllocator,
            continuationRequests: {
              offer: () => Effect.void,
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () => {
                openCount += 1;
                if (openCount === 2) {
                  return Effect.fail(
                    new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                      method: "open",
                      cause: "forced replacement open failure",
                    }),
                  );
                }
                return Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,

                    applySelection: () => Effect.void,
                    setHostPermissions: () => Effect.void,
                    readAppliedSettings: Effect.succeed(
                      appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                    ),
                    setPermissionMode: (mode) => Effect.succeed(mode),
                    stopTask: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                });
              },
              deleteSession: () => Effect.void,
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-replace-open-fail");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-claude-replace-open-fail"),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-a"),
              text: "Run the build in the background.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 1);
          yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
          yield* Queue.offer(processQueues[0]!, turnOneResult);
          yield* awaitUntil(
            () => events.some((event) => event.type === "turn.terminal"),
            "first turn terminal",
          );
          assert.isTrue(yield* hasPendingBackgroundWork);

          const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
          const failedStart = yield* runtime
            .startTurn(
              makeClaudeTestTurnInput({
                threadId,
                providerThread: { ...providerThread, status: "active" },
                now,
                attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-b"),
                text: "Replace process but fail open.",
                attachments: [],
                providerTurnOrdinal: 2,
                modelSelection: relaunchSelection,
              }),
            )
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failedStart));
          // The shell runs in the first process, so it is never closed and
          // no replacement is opened.
          assert.equal(openCount, 1);
          assert.isTrue(yield* hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect(
    "clears buffered wake and continuation state when same-native-thread replacement open fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "nodex-claude-v2-replace-open-fail-wake-",
          });
          let openCount = 0;
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
          const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
            [];
          const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
            instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            crypto: yield* Crypto.Crypto,
            idAllocator,
            continuationRequests: {
              offer: (request) =>
                Effect.sync(() => {
                  continuationRequests.push(request);
                }),
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () => {
                openCount += 1;
                if (openCount === 2) {
                  return Effect.fail(
                    new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                      method: "open",
                      cause: "forced replacement open failure",
                    }),
                  );
                }
                return Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,

                    applySelection: () => Effect.void,
                    setHostPermissions: () => Effect.void,
                    readAppliedSettings: Effect.succeed(
                      appliedModel(CLAUDE_TEST_MODEL_SELECTION.model),
                    ),
                    setPermissionMode: (mode) => Effect.succeed(mode),
                    stopTask: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                });
              },
              deleteSession: () => Effect.void,
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-replace-open-fail-wake");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-claude-replace-open-fail-wake",
            ),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-a"),
              text: "Run the build in the background.",
              attachments: [],
            }),
          );
          yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
          yield* Queue.offer(processQueues[0]!, turnOneResult);
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 1,
            "first turn terminal",
          );
          yield* Queue.offer(processQueues[0]!, wakeNotification);
          yield* Queue.offer(processQueues[0]!, wakeAssistant);
          yield* awaitUntil(() => continuationRequests.length === 1, "first continuation request");
          assert.isTrue(yield* hasPendingBackgroundWork);

          const relaunchSelection = CLAUDE_TEST_RELAUNCH_SELECTION;
          const failedStart = yield* runtime
            .startTurn(
              makeClaudeTestTurnInput({
                threadId,
                providerThread: { ...providerThread, status: "active" },
                now,
                attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-b"),
                text: "Replace process but fail open.",
                attachments: [],
                providerTurnOrdinal: 2,
                modelSelection: relaunchSelection,
              }),
            )
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failedStart));
          assert.isFalse(yield* hasPendingBackgroundWork);

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-c"),
              text: "Retry after the failed replacement.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: relaunchSelection,
            }),
          );
          const retryProcess = processQueues[1]!;
          const retryTaskId = "task-wake-build-after-retry";
          yield* Queue.offer(
            retryProcess,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: retryTaskId,
              tool_use_id: "toolu-wake-build-after-retry",
              description: "npm run build after retry",
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: "00000000-0000-4000-8000-000000000901",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* Queue.offer(
            retryProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000902",
              result: "Kicked off the retry build in the background.",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 2,
            "retry turn terminal",
          );
          yield* Queue.offer(
            retryProcess,
            claudeSdkFrame({
              type: "system",
              subtype: "task_notification",
              task_id: retryTaskId,
              tool_use_id: "toolu-wake-build-after-retry",
              status: "completed",
              output_file: "/tmp/task-wake-build-after-retry.log",
              summary: "Retry build completed successfully",
              uuid: "00000000-0000-4000-8000-000000000903",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* Queue.offer(
            retryProcess,
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000904",
              text: "The retry build has finished.",
            }),
          );
          yield* awaitUntil(
            () => continuationRequests.length === 2,
            "continuation request after retry",
          );
          assert.equal(continuationRequests[1]?.detail, "Retry build completed successfully");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("does not invent process reset state on a first-ever failed open", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "nodex-claude-v2-first-open-fail-",
        });
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          crypto: yield* Crypto.Crypto,
          idAllocator,
          continuationRequests: {
            offer: () => Effect.void,
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.fail(
                new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                  method: "open",
                  cause: "forced first open failure",
                }),
              ),
            deleteSession: () => Effect.void,
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-first-open-fail");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-first-open-fail"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        const now = yield* DateTime.now;
        const failedStart = yield* runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-first-open-fail"),
              text: "First open fails.",
              attachments: [],
            }),
          )
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(failedStart));
        // No live process ever existed: do not emit a fabricated empty roster.
        assert.lengthOf(providerThreadRosterEvents(events), 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const WORKFLOW_TASK_ID = "task-workflow-run";
  const WORKFLOW_TOOL_USE_ID = "toolu-workflow-run";
  const workflowTranscriptLine = (entry: object) => `${JSON.stringify(entry)}\n`;
  const workflowAnswerLine = (uuid: string, text: string) =>
    workflowTranscriptLine({
      type: "assistant",
      uuid,
      message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] },
    });
  const makeWorkflowHarnessWithOptions = (
    options?: Parameters<typeof makeWakeHarnessWithOptions>[0],
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "nodex-claude-wf-" });
      const transcriptDir = NodePath.join(configDir, "projects", "workflow");
      yield* fileSystem.makeDirectory(transcriptDir, { recursive: true });
      const harness = yield* makeWakeHarnessWithOptions({
        ...options,
        environment: { ...options?.environment, CLAUDE_CONFIG_DIR: configDir },
      });
      return { ...harness, transcriptDir };
    });
  const makeWorkflowHarness = makeWorkflowHarnessWithOptions();
  const makeWorkflowTranscriptHarness = Effect.gen(function* () {
    const recordedEvents = yield* Queue.unbounded<void>();
    const harness = yield* makeWorkflowHarnessWithOptions({
      onEventRecorded: Queue.offer(recordedEvents, undefined).pipe(Effect.asVoid),
    });
    // A transcript item arrives after real filesystem I/O, so wait for its event.
    const waitForRecordedEvent = Effect.fnUntraced(function* (matches: () => boolean) {
      while (!matches()) yield* Queue.take(recordedEvents);
    });
    return { ...harness, waitForRecordedEvent };
  });

  const workflowToolUse = claudeSdkFrame({
    type: "assistant",
    message: {
      model: "claude-sonnet-4-6",
      content: [
        {
          type: "tool_use",
          id: WORKFLOW_TOOL_USE_ID,
          name: "Workflow",
          input: { script: "alpha.js" },
        },
      ],
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-4000-8000-000000001001",
    session_id: WAKE_NATIVE_SESSION,
  });
  const workflowScript =
    "export const meta = { name: 'probe-wf', description: 'Run a probe', phases: [{ title: 'Alpha' }, { title: 'Review', detail: 'Check the probe' }] };";

  const workflowTaskStarted = claudeSdkFrame({
    type: "system",
    subtype: "task_started",
    task_id: WORKFLOW_TASK_ID,
    tool_use_id: WORKFLOW_TOOL_USE_ID,
    description: "Run the alpha workflow",
    task_type: "local_workflow",
    workflow_name: "sdk-probe-wf",
    prompt: workflowScript,
    uuid: "00000000-0000-4000-8000-000000001002",
    session_id: WAKE_NATIVE_SESSION,
  });
  const workflowLaunchAck = (transcriptDir: string) =>
    claudeSdkFrame({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: WORKFLOW_TOOL_USE_ID,
            content: [{ type: "text", text: "Workflow launched." }],
          },
        ],
      },
      parent_tool_use_id: null,
      uuid: "00000000-0000-4000-8000-000000001003",
      session_id: WAKE_NATIVE_SESSION,
      tool_use_result: {
        taskType: "local_workflow",
        runId: "wf_probe",
        transcriptDir,
      },
    });
  const workflowSnapshot = (input: {
    readonly uuid: string;
    readonly state: "queued" | "start" | "done";
    readonly secondState?: "queued" | "start" | "done";
    readonly startedAt?: number;
    readonly label?: string;
    readonly prompt?: string;
    readonly model?: string;
    readonly attempt?: number;
    readonly agentId?: string;
    readonly omitResult?: boolean;
  }) =>
    claudeSdkFrame({
      type: "system",
      subtype: "task_progress",
      task_id: WORKFLOW_TASK_ID,
      tool_use_id: WORKFLOW_TOOL_USE_ID,
      description: "Alpha: alpha:one",
      workflow_progress: [
        { type: "workflow_phase", index: 1, title: "Alpha" },
        {
          type: "workflow_agent",
          index: 1,
          label: input.label ?? "alpha:one",
          agentId: input.agentId ?? "a1",
          state: input.state,
          phaseIndex: 1,
          phaseTitle: "Alpha",
          model: input.model ?? "claude-opus-5[1m]",
          promptPreview: input.prompt ?? "Reply with exactly: A1",
          ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
          ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
          ...(input.state === "done" && input.omitResult !== true
            ? { resultPreview: "A1 excerpt" }
            : {}),
        },
        {
          type: "workflow_agent",
          index: 2,
          label: "alpha:two",
          agentId: "a2",
          state: input.secondState ?? input.state,
          phaseIndex: 1,
          phaseTitle: "Alpha",
          promptPreview: "Reply with exactly: A2",
          ...(input.state === "done" ? { resultPreview: "A2 excerpt" } : {}),
        },
      ],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const workflowNotification = (input: {
    readonly uuid: string;
    readonly status: "completed" | "failed" | "stopped";
  }) =>
    claudeSdkFrame({
      type: "system",
      subtype: "task_notification",
      task_id: WORKFLOW_TASK_ID,
      tool_use_id: WORKFLOW_TOOL_USE_ID,
      status: input.status,
      summary: "Workflow finished.",
      output_file: "/tmp/workflow.output",
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const workflowCoordinatorEvents = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "subagent.updated" }> =>
        event.type === "subagent.updated" &&
        event.subagent.nativeTaskRef?.nativeId === WORKFLOW_TASK_ID,
    );
  const workflowThreads = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    events.flatMap((event) => {
      if (event.type === "app_thread.created") return [event.appThread];
      if (event.type === "subagent.updated") return event.workflowMemberThreads ?? [];
      return [];
    });
  const workflowMemberEvents = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    index: number,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "subagent.updated" }> =>
        event.type === "subagent.updated" &&
        event.subagent.nativeTaskRef?.nativeId?.endsWith(`:agent:${index}`) === true,
    );
  const threadMessages = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    threadId: ThreadId | null | undefined,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "message.updated" }> =>
        event.type === "message.updated" && event.message.threadId === threadId,
    );

  const launchWorkflow = Effect.fnUntraced(function* (input: {
    readonly harness: Effect.Success<typeof makeWorkflowHarness>;
    readonly snapshotUuid: string;
    readonly state?: "queued" | "start";
  }) {
    yield* input.harness.offerAndWait(workflowToolUse);
    yield* input.harness.offerAndWait(workflowTaskStarted);
    yield* input.harness.offerAndWait(workflowLaunchAck(input.harness.transcriptDir));
    yield* input.harness.offerAndWait(
      workflowSnapshot({ uuid: input.snapshotUuid, state: input.state ?? "start" }),
    );
    yield* awaitUntil(
      () => workflowMemberEvents(input.harness.events, 2).length === 1,
      "workflow members projected",
    );
  });

  it.effect("publishes late member threads together before reading any transcript", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const harness = yield* makeWorkflowHarness;
          const input = makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-late-workflow-members"),
            text: "Run the alpha workflow.",
            attachments: [],
          });
          yield* harness.runtime.startTurn(input);
          yield* harness.offerAndWait(workflowToolUse);
          yield* harness.offerAndWait(workflowTaskStarted);
          yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
          yield* harness.offerAndWait(
            makeResultFrame({ uuid: "late-workflow-members-launch", result: "Launched." }),
          );
          const terminal = yield* Queue.take(harness.terminalReceipts);
          yield* Queue.offer(
            harness.sdkMessages,
            workflowSnapshot({ uuid: "late-workflow-members-progress", state: "start" }),
          );
          yield* Deferred.await(reading);
          let update = yield* Queue.take(harness.subagentReceipts);
          while (update.subagent.workflow?.agents.length !== 2)
            update = yield* Queue.take(harness.subagentReceipts);
          const ids = update.subagent.workflow.agents.map((member) => member.childThreadId);
          assert.deepEqual(
            update.workflowMemberThreads?.map((thread) => thread.id),
            ids,
          );
          const route = {
            threadId: input.threadId,
            runId: input.runId,
            attemptId: input.attemptId,
            providerThreadId: input.providerThread.id,
          };
          let routing = RunExecutionService.makeProviderEventRoutingState({
            identity: route,
            providerTurnId: terminal.providerTurnId,
          });
          for (const event of harness.events) {
            const [accepted, next] = RunExecutionService.routeProviderEvent(event, route, routing);
            if (event === update) assert.isTrue(accepted);
            routing = next;
          }
          assert.isTrue(routing.rootTurnEnded);
          for (const id of ids) {
            assert(id !== undefined && routing.ownedThreadIds.has(id));
          }

          yield* Deferred.succeed(release, undefined);
          yield* awaitUntil(
            () => workflowMemberEvents(harness.events, 2).length === 1,
            "late workflow members projected",
          );
          const secondThreadId = ids[1];
          const brief = threadMessages(harness.events, secondThreadId).find(
            (event) => event.message.role === "user",
          );
          assert(brief !== undefined);
          assert.isTrue(RunExecutionService.routeProviderEvent(brief, route, routing)[0]);
          const briefItem = harness.events.find(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.threadId === secondThreadId &&
              event.turnItem.type === "user_message",
          );
          assert(briefItem !== undefined);
          assert.isTrue(RunExecutionService.routeProviderEvent(briefItem, route, routing)[0]);
        }).pipe(
          Effect.provideService(
            WorkflowAgentTranscriptReadObserver,
            Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["Agent", "Workflow"] as const)(
    "keeps a workflow running after its %s launch reply without an async flag",
    (toolName) =>
      Effect.scoped(
        Effect.gen(function* () {
          const stops: string[] = [];
          const harness = yield* makeWorkflowHarnessWithOptions({
            stopTask: (taskId) =>
              Effect.sync(() => {
                stops.push(taskId);
              }),
          });
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-workflow-launch-${toolName}`),
              text: "Run the workflow.",
              attachments: [],
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...workflowToolUse,
              message: {
                model: "claude-sonnet-4-6",
                content: [
                  { type: "tool_use", id: WORKFLOW_TOOL_USE_ID, name: toolName, input: {} },
                ],
              },
            }),
          );
          if (toolName === "Workflow") {
            yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
            yield* harness.offerAndWait(workflowTaskStarted);
          } else {
            yield* harness.offerAndWait(workflowTaskStarted);
            yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
          }
          yield* harness.offerAndWait(
            workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001200", state: "start" }),
          );
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001201", result: "Launched." }),
          );
          yield* Queue.take(harness.terminalReceipts);
          assert.equal(
            workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status,
            "running",
          );
          assert.equal(workflowMemberEvents(harness.events, 1).at(-1)?.subagent.status, "running");
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
          const toolItems = harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.nativeItemRef?.nativeId === WORKFLOW_TOOL_USE_ID
              ? [event.turnItem.status]
              : [],
          );
          assert.deepEqual(toolItems, []);
          const published = workflowCoordinatorEvents(harness.events).at(-1)?.subagent;
          const childThreadId = published?.childThreadId;
          assert(childThreadId != null);
          assert.isTrue(published?.stoppable);
          assert.equal(published?.prompt, workflowScript);
          assert.equal(published?.workflow?.description, "Run a probe");
          assert.equal(published?.workflow?.runHandles?.transcriptDir, harness.transcriptDir);
          const turnItems = harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.subagentId === published?.id
              ? [event.turnItem]
              : [],
          );
          assert.equal(new Set(turnItems.map(({ id }) => id)).size, 1);
          assert.deepEqual(
            turnItems
              .at(-1)
              ?.workflow?.phases.map(({ title, reached, agents }) => [
                title,
                reached,
                agents.running,
              ]),
            [
              ["Alpha", true, 2],
              ["Review", false, 0],
            ],
          );
          yield* harness.runtime.stopSubagent!({
            providerThread: harness.providerThread,
            nativeTaskId: WORKFLOW_TASK_ID,
          });
          assert.deepEqual(stops, [WORKFLOW_TASK_ID]);
          yield* harness.offerAndWait(
            workflowSnapshot({
              uuid: "00000000-0000-4000-8000-000000001204",
              state: "start",
              secondState: "done",
            }),
          );
          assert.equal(workflowMemberEvents(harness.events, 2).at(-1)?.subagent.status, "running");
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...workflowNotification({
                uuid: "00000000-0000-4000-8000-000000001202",
                status: "completed",
              }),
              usage: { total_tokens: 37, tool_uses: 3, duration_ms: 1250 },
            }),
          );
          const wake = yield* Queue.take(harness.continuationReceipts);
          assert.deepEqual(wake.notification, {
            source: {
              kind: "subagent",
              childThreadId,
              workflow: {
                name: "probe-wf",
                description: "Run a probe",
                phases: [
                  {
                    title: "Alpha",
                    reached: true,
                    agents: { queued: 0, running: 0, completed: 1, failed: 0, stopped: 1 },
                  },
                  {
                    title: "Review",
                    reached: false,
                    agents: { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0 },
                  },
                ],
                totalTokens: 37,
                toolCalls: 3,
                durationMs: 1250,
              },
            },
            outcome: "completed",
            summary: 'Subagent "probe-wf" finished',
          });
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-workflow-complete-${toolName}`),
              text: "Workflow finished.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* Queue.offer(
            harness.sdkMessages,
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001205", result: "Finished." }),
          );
          yield* Queue.take(harness.terminalReceipts);
          assert.equal(
            workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status,
            "completed",
          );
          assert.equal(
            workflowMemberEvents(harness.events, 1).at(-1)?.subagent.status,
            "interrupted",
          );
          assert.equal(
            workflowMemberEvents(harness.events, 2).at(-1)?.subagent.status,
            "completed",
          );
          const terminal = workflowCoordinatorEvents(harness.events).at(-1)?.subagent;
          assert.equal(terminal?.result, "Workflow finished.");
          assert.deepEqual(threadMessages(harness.events, terminal?.childThreadId), []);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("keeps the failed Workflow tool result if there was no coordinator", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-rejected-workflow"),
            text: "Run a workflow.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(workflowToolUse);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: WORKFLOW_TOOL_USE_ID,
                  content: "The workflow script was invalid.",
                  is_error: true,
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000001197",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001198",
            result: "The launch failed.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const items = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.nativeItemRef?.nativeId === WORKFLOW_TOOL_USE_ID
            ? [event.turnItem]
            : [],
        );
        assert.lengthOf(items, 1);
        assert.equal(items[0]?.toolName, "Workflow");
        assert.equal(items[0]?.status, "failed");
        assert.include(JSON.stringify(items[0]?.output), "The workflow script was invalid.");
        assert.deepEqual(workflowCoordinatorEvents(harness.events), []);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("replays workflow member artifacts with the same IDs in the same provider thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const memberArtifacts: Array<Array<string>> = [];
        const memberThreads: Array<ThreadId | null | undefined> = [];
        for (const nativeSessionId of [
          "workflow-session-a",
          "workflow-session-b",
          "workflow-session-a",
        ]) {
          const harness = yield* makeWorkflowHarnessWithOptions({ nativeSessionId });
          NodeFS.writeFileSync(
            NodePath.join(harness.transcriptDir, "agent-a1.jsonl"),
            workflowTranscriptLine({
              type: "assistant",
              uuid: "same-native-thinking",
              message: { content: [{ type: "thinking", thinking: "Plan the work." }] },
            }) + workflowAnswerLine("same-native-answer", "Done."),
          );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-${nativeSessionId}`),
              text: "Run the workflow.",
              attachments: [],
            }),
          );
          for (const frame of [
            workflowToolUse,
            workflowTaskStarted,
            workflowLaunchAck(harness.transcriptDir),
            workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001203", state: "done" }),
          ]) {
            yield* harness.offerAndWait(claudeSdkFrame({ ...frame, session_id: nativeSessionId }));
          }
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001204", result: "Done." }),
              session_id: nativeSessionId,
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          const member = workflowMemberEvents(harness.events, 1).at(-1)?.subagent;
          assert.isDefined(member);
          memberThreads.push(member?.childThreadId);
          const ids = harness.events.flatMap<string>((event) => {
            if (event.type === "subagent.updated" && event.subagent.id === member?.id)
              return [event.subagent.id];
            if (event.type === "node.updated" && event.node.threadId === member?.childThreadId)
              return [event.node.id];
            if (
              event.type === "message.updated" &&
              event.message.threadId === member?.childThreadId
            )
              return [event.message.id];
            if (
              event.type === "turn_item.updated" &&
              event.turnItem.threadId === member?.childThreadId
            )
              return [event.turnItem.id];
            return [];
          });
          assert.equal(
            threadMessages(harness.events, member?.childThreadId).at(-1)?.message.text,
            "Done.",
          );
          assert.isTrue(
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.threadId === member?.childThreadId &&
                event.turnItem.type === "reasoning" &&
                event.turnItem.text === "Plan the work.",
            ),
          );
          memberArtifacts.push(ids);
        }
        assert.notEqual(memberThreads[0], memberThreads[1]);
        assert.equal(memberThreads[0], memberThreads[2]);
        assert.deepEqual(memberArtifacts[0], memberArtifacts[2]);
        assert.deepEqual(
          memberArtifacts[0]?.filter((id) => memberArtifacts[1]?.includes(id)),
          [],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("stops only a live workflow task and waits for its stopped notification", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const stoppedTasks: Array<string> = [];
        let interrupted = false;
        let closed = false;
        const harness = yield* makeWorkflowHarnessWithOptions({
          stopTask: (taskId) =>
            Effect.sync(() => {
              stoppedTasks.push(taskId);
            }),
          interrupt: Effect.sync(() => {
            interrupted = true;
          }),
          close: () =>
            Effect.sync(() => {
              closed = true;
            }),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-workflow-stop"),
            text: "Run the workflow.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(workflowToolUse);
        yield* harness.offerAndWait(workflowTaskStarted);
        yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
        yield* harness.offerAndWait(
          workflowSnapshot({
            uuid: "00000000-0000-4000-8000-000000001100",
            state: "start",
          }),
        );
        let member = yield* Queue.take(harness.subagentReceipts);
        while (!member.subagent.nativeTaskRef?.nativeId?.endsWith(":agent:2")) {
          member = yield* Queue.take(harness.subagentReceipts);
        }
        assert.notStrictEqual(member.subagent.stoppable, true);
        const stopSubagent = harness.runtime.stopSubagent!;
        const wrongThread = {
          ...harness.providerThread,
          nativeThreadRef: {
            driver: harness.providerThread.driver,
            nativeId: "wrong-session",
            strength: "strong" as const,
          },
        };
        // Nothing here runs these, so no stop is sent and no end will be reported.
        for (const input of [
          { providerThread: harness.providerThread, nativeTaskId: "missing-task" },
          { providerThread: harness.providerThread, nativeTaskId: `${WORKFLOW_TASK_ID}:agent:1` },
          { providerThread: wrongThread, nativeTaskId: WORKFLOW_TASK_ID },
        ])
          assert.deepEqual(yield* stopSubagent(input), { type: "ended", output: [] });
        assert.deepEqual(stoppedTasks, []);
        assert.deepEqual(
          yield* stopSubagent({
            providerThread: harness.providerThread,
            nativeTaskId: WORKFLOW_TASK_ID,
          }),
          { type: "stopping" },
        );
        assert.deepEqual(stoppedTasks, [WORKFLOW_TASK_ID]);
        assert.isFalse(interrupted);
        assert.isFalse(closed);
        assert.equal(workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status, "running");
        yield* harness.offerAndWait(
          workflowNotification({
            uuid: "00000000-0000-4000-8000-000000001101",
            status: "stopped",
          }),
        );
        member = yield* Queue.take(harness.subagentReceipts);
        while (!member.subagent.nativeTaskRef?.nativeId?.endsWith(":agent:2")) {
          member = yield* Queue.take(harness.subagentReceipts);
        }
        assert.equal(
          workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status,
          "cancelled",
        );
        for (const index of [1, 2]) {
          assert.equal(
            workflowMemberEvents(harness.events, index).at(-1)?.subagent.status,
            "interrupted",
          );
        }
        assert.equal(
          (yield* stopSubagent({
            providerThread: harness.providerThread,
            nativeTaskId: WORKFLOW_TASK_ID,
          })).type,
          "ended",
        );
        assert.deepEqual(stoppedTasks, [WORKFLOW_TASK_ID]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("tells a finished workflow again exactly as it was told live", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarness;
        for (const [agentId, text] of [
          ["a1", "Half of the answer."],
          ["a2", "The whole answer."],
        ] as const)
          NodeFS.writeFileSync(
            NodePath.join(harness.transcriptDir, `agent-${agentId}.jsonl`),
            workflowTranscriptLine({
              type: "assistant",
              uuid: `${agentId}-thinking`,
              timestamp: "2026-12-27T00:00:00.000Z",
              effort: "high",
              message: {
                content: [
                  { type: "thinking", thinking: "Plan the work." },
                  {
                    type: "tool_use",
                    id: `${agentId}-bash`,
                    name: "Bash",
                    input: { command: "ls" },
                  },
                ],
              },
            }) +
              workflowTranscriptLine({
                type: "assistant",
                uuid: `${agentId}-answer`,
                timestamp: "2026-12-27T00:00:01.000Z",
                message: { stop_reason: "end_turn", content: [{ type: "text", text }] },
              }),
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-workflow-told-again"),
            text: "Run the workflow.",
            attachments: [],
          }),
        );
        yield* launchWorkflow({ harness, snapshotUuid: "told-again-started" });
        yield* TestClock.adjust("1 minute");
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "told-again-one-done", state: "start", secondState: "done" }),
        );
        // The second member ends well before its workflow does.
        yield* TestClock.adjust("1 minute");
        yield* harness.offerAndWait(
          workflowNotification({ uuid: "told-again-finished", status: "completed" }),
        );
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "told-again-result", result: "The workflow finished." }),
        );
        const { providerTurnId } = yield* Queue.take(harness.terminalReceipts);

        /** The last thing told of every record the workflow has. */
        const records = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) => {
          const coordinator = workflowCoordinatorEvents(harness.events).at(-1)!.subagent;
          const threads = new Set([
            coordinator.childThreadId,
            ...coordinator.workflow!.agents.map((member) => member.childThreadId),
          ]);
          const last = new Map<string, unknown>();
          for (const event of events) {
            if (event.type === "app_thread.created" && threads.has(event.appThread.id))
              last.set(`thread:${event.appThread.id}`, event.appThread);
            const record =
              event.type === "node.updated"
                ? event.node
                : event.type === "subagent.updated"
                  ? event.subagent
                  : event.type === "message.updated"
                    ? event.message
                    : event.type === "turn_item.updated"
                      ? event.turnItem
                      : undefined;
            if (event.type === "subagent.updated")
              for (const thread of event.workflowMemberThreads ?? [])
                last.set(`thread:${thread.id}`, thread);
            if (record === undefined) continue;
            const isCoordinator =
              record.id === coordinator.id ||
              ("subagentId" in record && record.subagentId === coordinator.id);
            if (isCoordinator || threads.has(record.threadId))
              last.set(`${event.type}:${record.id}`, record);
          }
          return last;
        };
        const live = records(harness.events);
        const told = harness.events.length;

        const reconcile = (outputMissed: boolean) =>
          harness.runtime.reconcileTurn!({
            providerThread: harness.providerThread,
            providerTurnId,
            outputMissed,
          });
        assert.isUndefined((yield* reconcile(false)).subagentOutput);
        const reconciled = yield* reconcile(true);
        assert.equal(reconciled.status, "completed");
        const stop = yield* harness.runtime.stopSubagent!({
          providerThread: harness.providerThread,
          nativeTaskId: WORKFLOW_TASK_ID,
        });
        assert(stop.type === "ended");
        for (const output of [reconciled.subagentOutput ?? [], stop.output]) {
          const again = yield* Effect.forEach(output, (read) =>
            read.pipe(Effect.map(({ events }) => events)),
          );
          assert.lengthOf(again, 3, "the workflow and each of its members");
          assert.deepEqual(records(again.flat()), live);
        }
        assert.equal(harness.events.length, told, "Telling it again is no live event");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    { workflowName: "sdk-probe-wf", title: "sdk-probe-wf", completion: "during launch" },
    { workflowName: undefined, title: "Run the alpha workflow", completion: "without a roster" },
    { workflowName: "sdk-probe-wf", title: "sdk-probe-wf", completion: "before roster removal" },
    { workflowName: "sdk-probe-wf", title: "sdk-probe-wf", completion: "after roster removal" },
  ])("uses $title in the workflow thread and wake report ($completion)", (fixture) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { workflowName, title, completion: order } = fixture;
        const completesDuringLaunch = order === "during launch";
        const withRoster = order === "before roster removal" || order === "after roster removal";
        const roster = (active: boolean) =>
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: active
              ? [{ task_id: WORKFLOW_TASK_ID, task_type: "local_workflow", description: title }]
              : [],
            uuid: active ? "workflow-roster-active" : "workflow-roster-empty",
            session_id: WAKE_NATIVE_SESSION,
          });
        const harness = yield* makeWorkflowHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-title"),
            text: "Run the alpha workflow.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(workflowToolUse);
        if (withRoster) yield* harness.offerAndWait(roster(true));
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...workflowTaskStarted,
            workflow_name: workflowName,
            prompt: "export const meta = { description: 'Run a probe' };",
            is_backgrounded: true,
          }),
        );
        const { subagent: coordinator } = yield* Queue.take(harness.subagentReceipts);
        const thread = harness.events.find(
          (event) =>
            event.type === "app_thread.created" && event.appThread.id === coordinator.childThreadId,
        );
        assert(thread?.type === "app_thread.created");
        assert.equal(thread.appThread.title, title);
        const completion = workflowNotification({
          uuid: "workflow-fallback-notification",
          status: "stopped",
        });
        if (completesDuringLaunch) yield* harness.offerAndWait(completion);
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "workflow-fallback-launch", result: "Launched." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        if (order === "after roster removal") yield* harness.offerAndWait(roster(false));
        yield* harness.offerAndWait(completesDuringLaunch ? wakeTurnInit : completion);
        if (order === "before roster removal") yield* harness.offerAndWait(roster(false));
        const wake = yield* Queue.take(harness.continuationReceipts);
        assert.deepEqual(wake.notification, {
          source: {
            kind: "subagent",
            childThreadId: thread.appThread.id,
            workflow: { name: title, description: "Run a probe", phases: [] },
          },
          outcome: "cancelled",
          summary: `Subagent "${title}" was stopped`,
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("projects each workflow member as its own subagent thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarness;
        const now = yield* DateTime.now;
        const coordinatorTurnItems = () =>
          harness.events.filter(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "subagent" &&
              event.turnItem.nativeItemRef?.nativeId === WORKFLOW_TASK_ID,
          );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-members"),
            text: "Run the alpha workflow.",
            attachments: [],
          }),
        );
        yield* launchWorkflow({
          harness,
          snapshotUuid: "00000000-0000-4000-8000-000000001004",
          state: "queued",
        });

        const coordinator = workflowCoordinatorEvents(harness.events).at(-1)?.subagent;
        const first = workflowMemberEvents(harness.events, 1).at(-1)?.subagent;
        const second = workflowMemberEvents(harness.events, 2).at(-1)?.subagent;
        assert.equal(first?.status, "pending");
        assert.isNull(first?.startedAt);
        assert.equal(second?.status, "pending");
        assert.isNull(second?.startedAt);
        const coordinatorThread = harness.events.find(
          (event) =>
            event.type === "app_thread.created" &&
            event.appThread.id === coordinator?.childThreadId,
        );
        assert.equal(
          coordinatorThread?.type === "app_thread.created"
            ? coordinatorThread.appThread.title
            : null,
          "probe-wf",
        );
        assert.isTrue(
          coordinatorThread?.type === "app_thread.created" &&
            coordinatorThread.appThread.workflowRun === true,
        );
        assert.equal(first?.title, "alpha:one");
        assert.equal(first?.prompt, "Reply with exactly: A1");
        assert.equal(first?.model, "claude-opus-5[1m]");
        // Members hang off the coordinator's own thread, not the launching run's.
        assert.equal(first?.threadId, coordinator?.childThreadId);
        assert.equal(second?.threadId, coordinator?.childThreadId);
        assert.notEqual(first?.childThreadId, second?.childThreadId);

        assert.equal(
          workflowThreads(harness.events).find((thread) => thread.id === first?.childThreadId)
            ?.title,
          "alpha:one",
        );
        const memberNodes = harness.events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "node.updated" }> =>
            event.type === "node.updated" &&
            event.node.nativeItemRef?.nativeId === first?.nativeTaskRef?.nativeId,
        );
        assert.deepEqual(
          memberNodes.map((event) => event.node.kind),
          ["subagent", "root_turn"],
        );
        assert.deepEqual(
          memberNodes.map((event) => [event.node.status, event.node.startedAt]),
          [
            ["pending", null],
            ["pending", null],
          ],
        );
        assert.deepEqual(
          threadMessages(harness.events, first?.childThreadId).map((event) => [
            event.message.text,
            event.message.senderThreadId,
          ]),
          [["Reply with exactly: A1", coordinator?.childThreadId]],
        );
        assert.deepEqual(
          threadMessages(harness.events, second?.childThreadId).map((event) => event.message.text),
          ["Reply with exactly: A2"],
        );

        yield* TestClock.adjust("60 seconds");
        const memberStartedAt = DateTime.add(now, { seconds: 30 });
        yield* harness.offerAndWait(
          workflowSnapshot({
            uuid: "00000000-0000-4000-8000-000000001007",
            state: "start",
            secondState: "queued",
            startedAt: DateTime.toEpochMillis(memberStartedAt),
          }),
        );
        let started = yield* Queue.take(harness.subagentReceipts);
        while (started.subagent.id !== first?.id || started.subagent.status !== "running") {
          started = yield* Queue.take(harness.subagentReceipts);
        }
        assert.deepEqual(started.subagent.startedAt, memberStartedAt);
        const startedRoot = harness.events.findLast(
          (event) => event.type === "node.updated" && event.node.threadId === first?.childThreadId,
        );
        assert.equal(
          startedRoot?.type === "node.updated" ? startedRoot.node.status : null,
          "running",
        );
        assert.deepEqual(
          startedRoot?.type === "node.updated" ? startedRoot.node.startedAt : null,
          memberStartedAt,
        );

        const turnItemsBeforeRepeat = coordinatorTurnItems().length;
        for (let index = 0; index < 20; index++) {
          yield* harness.offerAndWait(
            workflowSnapshot({
              uuid: "00000000-0000-4000-8000-" + String(11000 + index).padStart(12, "0"),
              state: "start",
              secondState: "queued",
            }),
          );
        }
        assert.lengthOf(coordinatorTurnItems(), turnItemsBeforeRepeat);
        yield* TestClock.adjust("50 millis");
        // The coordinator's turn item is emitted after its members are
        // projected, so a re-emitted member would already be in `events`.
        yield* awaitUntil(
          () => coordinatorTurnItems().length > turnItemsBeforeRepeat,
          "repeated workflow snapshot",
        );
        assert.lengthOf(coordinatorTurnItems(), turnItemsBeforeRepeat + 1);
        assert.lengthOf(workflowMemberEvents(harness.events, 1), 2);
        assert.lengthOf(workflowMemberEvents(harness.events, 2), 1);

        const firstThreadId = first?.childThreadId;
        const firstThreadEvents = () =>
          workflowThreads(harness.events).filter((thread) => thread.id === firstThreadId);
        const turnItemsBeforeMetadata = coordinatorTurnItems().length;
        yield* Queue.offer(
          harness.sdkMessages,
          workflowSnapshot({
            uuid: "00000000-0000-4000-8000-000000001017",
            state: "start",
            secondState: "queued",
            label: "alpha:review",
            prompt: "Review the change",
            model: "claude-sonnet-4-6",
          }),
        );
        yield* awaitUntil(
          () => coordinatorTurnItems().length > turnItemsBeforeMetadata,
          "updated workflow member metadata",
        );
        assert.equal(
          workflowMemberEvents(harness.events, 1).at(-1)?.subagent.title,
          "alpha:review",
        );
        assert.equal(
          workflowMemberEvents(harness.events, 1).at(-1)?.subagent.prompt,
          "Review the change",
        );
        assert.equal(
          workflowMemberEvents(harness.events, 1).at(-1)?.subagent.model,
          "claude-sonnet-4-6",
        );
        assert.equal(firstThreadEvents().at(-1)?.title, "alpha:review");
        assert.equal(firstThreadEvents().at(-1)?.modelSelection.model, "claude-sonnet-4-6");
        assert.deepEqual(firstThreadEvents().at(-1)?.createdAt, firstThreadEvents()[0]?.createdAt);
        assert.equal(
          threadMessages(harness.events, firstThreadId).at(-1)?.message.text,
          "Review the change",
        );

        yield* TestClock.adjust("10 seconds");
        yield* harness.offerAndWait(
          workflowSnapshot({
            uuid: "00000000-0000-4000-8000-000000001018",
            state: "done",
            secondState: "queued",
            omitResult: true,
          }),
        );
        let finished = yield* Queue.take(harness.subagentReceipts);
        while (finished.subagent.id !== first?.id || finished.subagent.status !== "completed") {
          finished = yield* Queue.take(harness.subagentReceipts);
        }
        const completedAt = finished.subagent.completedAt;
        assert.deepEqual(completedAt, DateTime.add(now, { seconds: 70, milliseconds: 50 }));
        yield* TestClock.adjust("60 seconds");
        yield* harness.offerAndWait(
          workflowSnapshot({
            uuid: "00000000-0000-4000-8000-000000001019",
            state: "done",
            secondState: "queued",
          }),
        );
        let excerpt = yield* Queue.take(harness.subagentReceipts);
        while (excerpt.subagent.id !== first?.id || excerpt.subagent.result !== "A1 excerpt") {
          excerpt = yield* Queue.take(harness.subagentReceipts);
        }
        assert.deepEqual(excerpt.subagent.completedAt, completedAt);
        const finishedRoot = harness.events.findLast(
          (event) => event.type === "node.updated" && event.node.threadId === firstThreadId,
        );
        assert.deepEqual(
          finishedRoot?.type === "node.updated" ? finishedRoot.node.completedAt : undefined,
          completedAt,
        );

        yield* harness.offerAndWait(
          workflowNotification({ uuid: "00000000-0000-4000-8000-000000001008", status: "stopped" }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001006",
            result: "Launched the workflow.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const stopped = workflowMemberEvents(harness.events, 2).at(-1)?.subagent;
        assert.equal(stopped?.status, "interrupted");
        assert.isNull(stopped?.startedAt);
        const stoppedRoot = harness.events.findLast(
          (event) => event.type === "node.updated" && event.node.threadId === second?.childThreadId,
        );
        assert.equal(
          stoppedRoot?.type === "node.updated" ? stoppedRoot.node.status : null,
          "interrupted",
        );
        assert.isNull(
          stoppedRoot?.type === "node.updated" ? stoppedRoot.node.startedAt : undefined,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("projects workflow member threads after resuming a restarted session", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarnessWithOptions({
          subagentLaunchToolUseId: WORKFLOW_TOOL_USE_ID,
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-resume"),
            text: "Continue the workflow.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...workflowToolUse,
            message: {
              model: "claude-sonnet-4-6",
              content: [
                { type: "tool_use", id: "toolu-resume-workflow", name: "SendMessage", input: {} },
              ],
            },
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...workflowTaskStarted,
            tool_use_id: "toolu-resume-workflow",
            prompt: "Continue the workflow.",
          }),
        );
        yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001040", state: "start" }),
        );
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001041", result: "Resumed." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const member = workflowMemberEvents(harness.events, 1).at(-1)?.subagent;
        const coordinator = workflowCoordinatorEvents(harness.events).at(-1)?.subagent;
        assert.isTrue(coordinator?.stoppable);
        assert.isDefined(member);
        assert.equal(member?.status, "running");
        assert.isTrue(
          workflowThreads(harness.events).some((thread) => thread.id === member?.childThreadId),
        );
        assert.deepEqual(
          threadMessages(harness.events, member?.childThreadId).map((event) => event.message.text),
          ["Reply with exactly: A1"],
        );
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "app_thread.created" &&
              event.appThread.id === coordinator?.childThreadId,
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("does not republish a workflow roster on progress-only frames", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-progress-only"),
            text: "Run the alpha workflow.",
            attachments: [],
          }),
        );
        yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001120" });
        const coordinatorCount = () => workflowCoordinatorEvents(harness.events).length;
        const offerProgressOnly = (index: number) =>
          Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "system",
              subtype: "task_progress",
              task_id: WORKFLOW_TASK_ID,
              tool_use_id: WORKFLOW_TOOL_USE_ID,
              description: "Member is working",
              uuid: `00000000-0000-4000-8000-${String(1200 + index).padStart(12, "0")}`,
              session_id: WAKE_NATIVE_SESSION,
            }),
          );

        const inTurnCount = coordinatorCount();
        for (let index = 0; index < 5; index++) yield* offerProgressOnly(index);
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001121", state: "start" }),
        );
        yield* TestClock.adjust("50 millis");
        yield* awaitUntil(() => coordinatorCount() > inTurnCount, "in-turn workflow snapshot");
        assert.equal(coordinatorCount(), inTurnCount + 1);

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001122",
            result: "Launched the workflow.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);

        const betweenTurnCount = coordinatorCount();
        for (let index = 5; index < 10; index++) yield* offerProgressOnly(index);
        yield* Queue.offer(
          harness.sdkMessages,
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001123", state: "done" }),
        );
        yield* awaitUntil(
          () => coordinatorCount() > betweenTurnCount,
          "between-turn workflow snapshot",
        );
        assert.equal(coordinatorCount(), betweenTurnCount + 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps resumed workflow tools open after stale interrupted cleanup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const cleanupPaused = yield* Deferred.make<void>();
        const releaseCleanup = yield* Deferred.make<void>();
        let readsUntilPause = 0;
        yield* Effect.gen(function* () {
          const harness = yield* makeWorkflowHarnessWithOptions({
            close: Queue.shutdown,
            freshQueueOnReopen: true,
          });
          const oldAttempt = RunAttemptId.make("attempt-workflow-stale-cleanup-old");
          const oldBash = "toolu-workflow-stale-cleanup-old-bash";
          const newBash = "toolu-workflow-stale-cleanup-new-bash";
          const resumeTool = "toolu-workflow-stale-cleanup-resume";
          const toolUpdates = (nativeId: string) =>
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              event.turnItem.nativeItemRef?.nativeId === nativeId
                ? [event.turnItem]
                : [],
            );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: oldAttempt,
              text: "Run the workflow.",
              attachments: [],
            }),
          );
          yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001150" });
          for (const frame of makeSubagentAssistantFrames({
            parentToolUseId: WORKFLOW_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001151",
            bashToolUseId: oldBash,
          })) {
            yield* harness.offerAndWait(frame);
          }
          yield* awaitUntil(() => toolUpdates(oldBash).length === 1, "old workflow tool running");
          readsUntilPause = 2;
          const stop = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeTurnId: `turn:${oldAttempt}`,
              }),
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(cleanupPaused);
          yield* TestClock.adjust("10 seconds");
          yield* Fiber.join(stop);
          yield* Queue.take(harness.terminalReceipts);
          const oldToolCount = toolUpdates(oldBash).length;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-workflow-stale-cleanup-new"),
              text: "Resume the workflow.",
              attachments: [],
              providerTurnOrdinal: 2,
            }),
          );
          const resumedQueue = harness.processQueues[1]!;
          yield* Queue.offer(
            resumedQueue,
            claudeSdkFrame({
              ...workflowTaskStarted,
              tool_use_id: resumeTool,
              prompt: "Resume the workflow.",
              uuid: "00000000-0000-4000-8000-000000001152",
            }),
          );
          for (const frame of makeSubagentAssistantFrames({
            parentToolUseId: resumeTool,
            uuid: "00000000-0000-4000-8000-000000001153",
            bashToolUseId: newBash,
          })) {
            yield* Queue.offer(resumedQueue, frame);
          }
          yield* awaitUntil(
            () => toolUpdates(newBash).length === 1,
            "resumed workflow tool running",
          );
          yield* Deferred.succeed(releaseCleanup, undefined);
          yield* Queue.take(harness.terminalReceipts);
          assert.lengthOf(toolUpdates(oldBash), oldToolCount);
          assert.deepEqual(
            toolUpdates(newBash).map((item) => item.status),
            ["running"],
          );
          yield* Queue.offer(
            resumedQueue,
            makeSubagentToolResultFrame({
              parentToolUseId: resumeTool,
              uuid: "00000000-0000-4000-8000-000000001154",
              toolUseId: newBash,
            }),
          );
          yield* awaitUntil(
            () => toolUpdates(newBash).at(-1)?.status === "completed",
            "resumed workflow tool completed",
          );
          assert.equal(toolUpdates(newBash).at(-1)?.output, "ok");
        }).pipe(
          Effect.provideService(Clock.Clock, {
            ...clock,
            currentTimeMillis: Effect.gen(function* () {
              if (readsUntilPause > 0 && --readsUntilPause === 0) {
                yield* Deferred.succeed(cleanupPaused, undefined);
                yield* Deferred.await(releaseCleanup);
              }
              return yield* clock.currentTimeMillis;
            }),
          }),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["root result", "a Stop under way", "a finished Stop"] as const)(
    "keeps a waiting continuation inactive until replay can handle %s",
    (arrival) =>
      Effect.scoped(
        Effect.gen(function* () {
          const readStarted = yield* Deferred.make<void>();
          const releaseRead = yield* Deferred.make<void>();
          const closeStarted = yield* Deferred.make<void>();
          let pauseRead = false;
          yield* Effect.gen(function* () {
            const harness = yield* makeWorkflowHarnessWithOptions({
              freshQueueOnReopen: true,
              close: (messages) =>
                Deferred.succeed(closeStarted, undefined).pipe(
                  Effect.andThen(Queue.shutdown(messages)),
                ),
            });
            const start = (attemptId: string, ordinal: number, continuation: boolean) =>
              harness.runtime.startTurn(
                makeClaudeTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now: DateTime.makeUnsafe(0),
                  attemptId: RunAttemptId.make(attemptId),
                  providerTurnOrdinal: ordinal,
                  text: "Continue working.",
                  attachments: [],
                  ...(continuation
                    ? { messageCreatedBy: "agent", messageCreationSource: "provider" }
                    : {}),
                }),
              );
            yield* start("attempt-workflow-waiting-launch", 1, false);
            yield* launchWorkflow({
              harness,
              snapshotUuid: "00000000-0000-4000-8000-000000003200",
            });
            const fileSystem = yield* FileSystem.FileSystem;
            const liveTranscriptDir = NodePath.join(harness.transcriptDir, "live");
            yield* fileSystem.makeDirectory(liveTranscriptDir);
            yield* fileSystem.writeFileString(
              NodePath.join(liveTranscriptDir, "agent-a1.jsonl"),
              workflowAnswerLine("answer-live", "Live member answer"),
            );
            const liveTaskId = "task-workflow-live-while-waiting";
            const liveToolUseId = "toolu-workflow-live-while-waiting";
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "assistant",
                message: {
                  model: "claude-sonnet-4-6",
                  content: [{ type: "tool_use", id: liveToolUseId, name: "Workflow", input: {} }],
                },
                parent_tool_use_id: null,
                session_id: WAKE_NATIVE_SESSION,
                uuid: "00000000-0000-4000-8000-000000003201",
              }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...workflowTaskStarted,
                task_id: liveTaskId,
                tool_use_id: liveToolUseId,
                uuid: "00000000-0000-4000-8000-000000003202",
              }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "user",
                message: {
                  role: "user",
                  content: [
                    { type: "tool_result", tool_use_id: liveToolUseId, content: "Launched." },
                  ],
                },
                tool_use_result: {
                  taskType: "local_workflow",
                  runId: "wf_live_while_waiting",
                  transcriptDir: liveTranscriptDir,
                },
                parent_tool_use_id: null,
                session_id: WAKE_NATIVE_SESSION,
                uuid: "00000000-0000-4000-8000-000000003203",
              }),
            );
            const liveProgress = (state: "start" | "done", uuid: string) =>
              claudeSdkFrame({
                ...workflowSnapshot({ state, uuid }),
                task_id: liveTaskId,
                tool_use_id: liveToolUseId,
              });
            yield* harness.offerAndWait(
              liveProgress("start", "00000000-0000-4000-8000-000000003204"),
            );
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000003205",
                result: "Launched both workflows.",
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            yield* harness.offerAndWait(
              workflowNotification({
                uuid: "00000000-0000-4000-8000-000000003206",
                status: "completed",
              }),
            );
            yield* Queue.take(harness.continuationReceipts);
            yield* harness.offerAndWait(wakeTurnInit);
            pauseRead = true;
            const progress = yield* harness
              .offerAndWait(liveProgress("done", "00000000-0000-4000-8000-000000003207"))
              .pipe(Effect.forkScoped);
            yield* Deferred.await(readStarted);
            const startReplay = start("attempt-workflow-waiting-replay", 2, true).pipe(
              Effect.forkScoped({ startImmediately: true }),
            );
            if (arrival !== "root result") {
              const waiting = arrival === "a Stop under way" ? yield* startReplay : undefined;
              const stop = yield* harness.runtime
                .interruptTurn({
                  providerThread: harness.providerThread,
                  providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
                  requestRuntimeRestart: true,
                })
                .pipe(Effect.forkScoped);
              yield* Deferred.await(closeStarted);
              yield* Deferred.succeed(releaseRead, undefined);
              yield* Fiber.join(progress);
              yield* Fiber.join(stop);
              // Stop drops what the process left, whenever the continuation arrives.
              yield* Fiber.join(waiting ?? (yield* startReplay));
              const settled = yield* Queue.take(harness.terminalReceipts);
              assert.equal(settled.status, "completed");
              assert.lengthOf(harness.processQueues, 1);
              assert.isFalse(yield* harness.hasPendingBackgroundWork);
            } else {
              const replay = yield* startReplay;
              const offered = yield* Deferred.make<void>();
              const result = yield* harness
                .offerAndWait(wakeResult, offered)
                .pipe(Effect.forkScoped);
              yield* Deferred.await(offered);
              yield* Deferred.succeed(releaseRead, undefined);
              yield* Fiber.join(progress);
              yield* Fiber.join(replay);
              yield* Fiber.join(result);
              yield* Queue.take(harness.terminalReceipts);
              assert.lengthOf(harness.continuationRequests, 1);
            }
            yield* start("attempt-workflow-waiting-next-user", 3, false);
          }).pipe(
            Effect.provideService(
              WorkflowAgentTranscriptReadObserver,
              Effect.gen(function* () {
                if (pauseRead) {
                  pauseRead = false;
                  yield* Deferred.succeed(readStarted, undefined);
                  yield* Deferred.await(releaseRead);
                }
              }),
            ),
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each(["registry", "transcript"] as const)(
    "does not replay stale idle progress over a completed workflow after awaiting %s",
    (boundary) =>
      Effect.scoped(
        Effect.gen(function* () {
          const clock = yield* Clock.Clock;
          const progressRead = yield* Deferred.make<void>();
          const releaseProgress = yield* Deferred.make<void>();
          let pauseNextRead = false;
          yield* Effect.gen(function* () {
            const harness = yield* makeWorkflowHarness;
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("attempt-claude-idle-race-launch"),
                text: "Run the workflow.",
                attachments: [],
              }),
            );
            yield* launchWorkflow({
              harness,
              snapshotUuid: "00000000-0000-4000-8000-000000001060",
            });
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000001061",
                result: "Launched.",
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            yield* harness.offerAndWait(
              workflowNotification({
                uuid: "00000000-0000-4000-8000-000000001062",
                status: "completed",
              }),
            );
            if (boundary === "registry") {
              yield* harness.offerAndWait(
                makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001063", result: "Done." }),
              );
            }
            const continuationInput = makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-claude-idle-race-continuation"),
              text: "Continue.",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            });
            pauseNextRead = true;
            const progress = yield* harness
              .offerAndWait(
                workflowSnapshot({
                  uuid: "00000000-0000-4000-8000-000000001064",
                  state: boundary === "transcript" ? "done" : "start",
                  secondState: "start",
                }),
              )
              .pipe(Effect.forkScoped);
            yield* Deferred.await(progressRead);
            const continuation = yield* harness.runtime
              .startTurn(continuationInput)
              .pipe(Effect.forkScoped);
            yield* Deferred.succeed(releaseProgress, undefined);
            yield* Fiber.join(progress);
            yield* Fiber.join(continuation);
            if (boundary === "registry") {
              yield* Queue.take(harness.terminalReceipts);
            } else {
              const lastMemberId = workflowMemberEvents(harness.events, 2)[0]?.subagent.id;
              while (true) {
                const event = yield* Queue.take(harness.subagentReceipts);
                if (event.subagent.id === lastMemberId && event.subagent.status === "interrupted")
                  break;
              }
            }
            if (boundary === "transcript") {
              yield* harness.offerAndWait(
                makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001065", result: "Done." }),
              );
              yield* Queue.take(harness.terminalReceipts);
            }
            assert.isFalse(yield* harness.hasPendingBackgroundWork);
            assert.equal(
              workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status,
              "completed",
            );
            const member = workflowMemberEvents(harness.events, 2).at(-1)?.subagent;
            assert.equal(member?.status, "interrupted");
            const root = harness.events.findLast(
              (event) =>
                event.type === "node.updated" && event.node.threadId === member?.childThreadId,
            );
            assert.equal(root?.type === "node.updated" ? root.node.status : null, "interrupted");
            const item = harness.events.findLast(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "subagent" &&
                event.turnItem.nativeItemRef?.nativeId === WORKFLOW_TASK_ID,
            );
            assert.equal(
              item?.type === "turn_item.updated" ? item.turnItem.status : null,
              "completed",
            );
          }).pipe(
            Effect.provideService(Clock.Clock, {
              ...clock,
              currentTimeMillis: Effect.gen(function* () {
                if (boundary === "registry" && pauseNextRead) {
                  pauseNextRead = false;
                  yield* Deferred.succeed(progressRead, undefined);
                  yield* Deferred.await(releaseProgress);
                }
                return yield* clock.currentTimeMillis;
              }),
            }),
            Effect.provideService(
              WorkflowAgentTranscriptReadObserver,
              Effect.gen(function* () {
                if (boundary === "transcript" && pauseNextRead) {
                  pauseNextRead = false;
                  yield* Deferred.succeed(progressRead, undefined);
                  yield* Deferred.await(releaseProgress);
                }
              }),
            ),
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each([
    "root result",
    "resume after root result",
    "completion before buffered start",
  ] as const)("orders %s arriving during workflow transcript replay", (arrival) =>
    Effect.scoped(
      Effect.gen(function* () {
        const readStarted = yield* Deferred.make<void>();
        const releaseRead = yield* Deferred.make<void>();
        const liveFrameOffered = yield* Deferred.make<void>();
        let pauseRead = false;
        yield* Effect.gen(function* () {
          const harness = yield* makeWorkflowHarnessWithOptions({ close: Queue.shutdown });
          const taskId = "task-resumed-during-workflow-replay";
          const taskStart = (toolUseId: string, prompt: string, uuid: string) =>
            claudeSdkFrame({
              ...workflowTaskStarted,
              task_id: taskId,
              task_type: "local_agent",
              is_backgrounded: true,
              subagent_type: "general-purpose",
              spawn_depth: 1,
              workflow_name: undefined,
              tool_use_id: toolUseId,
              prompt,
              uuid,
            });
          const taskFinished = (toolUseId: string, summary: string, uuid: string) =>
            claudeSdkFrame({
              ...workflowNotification({ uuid, status: "completed" }),
              task_id: taskId,
              tool_use_id: toolUseId,
              summary,
            });
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-workflow-replay-launch"),
              text: "Run the workflow and a background subagent.",
              attachments: [],
            }),
          );
          yield* harness.offerAndWait(workflowToolUse);
          yield* harness.offerAndWait(workflowTaskStarted);
          yield* harness.offerAndWait(workflowLaunchAck(harness.transcriptDir));
          yield* harness.offerAndWait(
            workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000003001", state: "start" }),
          );
          if (arrival !== "completion before buffered start") {
            yield* harness.offerAndWait(
              taskStart("toolu-initial", "Initial work.", "00000000-0000-4000-8000-000000003002"),
            );
          }
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000003003",
              result: "Launched both tasks.",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          yield* harness.offerAndWait(
            workflowNotification({
              uuid: "00000000-0000-4000-8000-000000003004",
              status: "completed",
            }),
          );
          yield* Queue.take(harness.continuationReceipts);
          if (arrival === "completion before buffered start") {
            yield* harness.offerAndWait(
              taskStart("toolu-initial", "Initial work.", "00000000-0000-4000-8000-000000003005"),
            );
          } else {
            yield* harness.offerAndWait(
              taskFinished(
                "toolu-initial",
                "Initial result.",
                "00000000-0000-4000-8000-000000003005",
              ),
            );
          }
          if (arrival === "root result") {
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "init",
                session_id: WAKE_NATIVE_SESSION,
                uuid: "00000000-0000-4000-8000-000000003006",
              }),
            );
          }
          pauseRead = true;
          const replay = yield* harness.runtime
            .startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("attempt-workflow-replay-continuation"),
                providerTurnOrdinal: 2,
                text: "Continue.",
                attachments: [],
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            )
            .pipe(Effect.forkScoped);
          yield* Deferred.await(readStarted);
          const liveFrames = yield* Effect.gen(function* () {
            if (arrival === "completion before buffered start") {
              yield* harness.offerAndWait(
                taskFinished(
                  "toolu-initial",
                  "Initial result.",
                  "00000000-0000-4000-8000-000000003007",
                ),
                liveFrameOffered,
              );
              return;
            }
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...makeResultFrame({
                  uuid: "00000000-0000-4000-8000-000000003008",
                  result: "Native wake turn finished.",
                }),
                origin: { kind: "task-notification" },
                num_turns: 1,
              }),
              liveFrameOffered,
            );
            if (arrival === "resume after root result") {
              yield* harness.offerAndWait(
                claudeSdkFrame({
                  type: "system",
                  subtype: "init",
                  session_id: WAKE_NATIVE_SESSION,
                  uuid: "00000000-0000-4000-8000-000000003009",
                }),
              );
              yield* harness.offerAndWait(
                taskStart(
                  "toolu-latest",
                  "Latest live resume.",
                  "00000000-0000-4000-8000-000000003010",
                ),
              );
            }
          }).pipe(Effect.forkScoped);
          yield* Deferred.await(liveFrameOffered);
          yield* Deferred.succeed(releaseRead, undefined);
          yield* Fiber.join(replay);
          yield* Fiber.join(liveFrames);
          if (arrival === "resume after root result") {
            yield* Queue.take(harness.terminalReceipts);
            yield* Queue.take(harness.continuationReceipts);
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("attempt-workflow-replay-resume-continuation"),
                providerTurnOrdinal: 3,
                text: "Continue.",
                attachments: [],
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            );
          }
          if (arrival !== "root result") {
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000003011",
                result: "Workflow answer delivered.",
              }),
            );
          }
          yield* Queue.take(harness.terminalReceipts);
          const latest = harness.events
            .flatMap((event) =>
              event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === taskId
                ? [event.subagent]
                : [],
            )
            .at(-1);
          if (arrival === "resume after root result") {
            assert.equal(latest?.status, "running");
            assert.equal(latest?.prompt, "Latest live resume.");
            assert.isNull(latest?.result);
            assert.isTrue(yield* harness.hasPendingBackgroundWork);
          } else {
            assert.equal(latest?.status, "completed");
            assert.equal(latest?.result, "Initial result.");
            assert.isFalse(yield* harness.hasPendingBackgroundWork);
            assert.lengthOf(harness.continuationRequests, 1);
            // The native wake turn ended once; no extra provider result will
            // arrive to settle a mistakenly opened continuation.
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("attempt-workflow-replay-next-user"),
                providerTurnOrdinal: 3,
                text: "Next task.",
                attachments: [],
              }),
            );
          }
        }).pipe(
          Effect.provideService(
            WorkflowAgentTranscriptReadObserver,
            Effect.gen(function* () {
              if (pauseRead) {
                pauseRead = false;
                yield* Deferred.succeed(readStarted, undefined);
                yield* Deferred.await(releaseRead);
              }
            }),
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("preserves buffered workflow outcomes when interrupted during replay", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const readStarted = yield* Deferred.make<void>();
        const releaseRead = yield* Deferred.make<void>();
        let pauseRead = false;
        yield* Effect.gen(function* () {
          const harness = yield* makeWorkflowHarnessWithOptions({ close: Queue.shutdown });
          const secondTaskId = "task-workflow-buffered-completion";
          const secondToolUseId = "toolu-workflow-buffered-completion";
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-workflow-buffered-launch"),
              text: "Run both workflows.",
              attachments: [],
            }),
          );
          yield* launchWorkflow({
            harness,
            snapshotUuid: "00000000-0000-4000-8000-000000003100",
          });
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...workflowTaskStarted,
              task_id: secondTaskId,
              tool_use_id: secondToolUseId,
              uuid: "00000000-0000-4000-8000-000000003101",
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...workflowSnapshot({
                uuid: "00000000-0000-4000-8000-000000003102",
                state: "start",
              }),
              task_id: secondTaskId,
              tool_use_id: secondToolUseId,
            }),
          );
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000003103",
              result: "Launched both workflows.",
            }),
          );
          yield* Queue.take(harness.terminalReceipts);
          yield* harness.offerAndWait(
            workflowNotification({
              uuid: "00000000-0000-4000-8000-000000003104",
              status: "completed",
            }),
          );
          yield* Queue.take(harness.continuationReceipts);
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...workflowNotification({
                uuid: "00000000-0000-4000-8000-000000003105",
                status: "completed",
              }),
              task_id: secondTaskId,
              tool_use_id: secondToolUseId,
            }),
          );
          const continuationInput = makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-workflow-buffered-replay"),
            providerTurnOrdinal: 2,
            text: "Continue.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          });
          pauseRead = true;
          const replay = yield* harness.runtime
            .startTurn(continuationInput)
            .pipe(Effect.forkScoped);
          yield* Deferred.await(readStarted);
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
              driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
              nativeTurnId: `turn:${continuationInput.attemptId}`,
            }),
          });
          yield* Deferred.succeed(releaseRead, undefined);
          yield* Fiber.join(replay);
          const second = harness.events
            .flatMap((event) =>
              event.type === "subagent.updated" &&
              event.subagent.nativeTaskRef?.nativeId === secondTaskId
                ? [event.subagent]
                : [],
            )
            .at(-1);
          assert.equal(second?.status, "completed");
          assert.equal(second?.result, "Workflow finished.");
        }).pipe(
          Effect.provideService(
            WorkflowAgentTranscriptReadObserver,
            Effect.gen(function* () {
              if (pauseRead) {
                pauseRead = false;
                yield* Deferred.succeed(readStarted, undefined);
                yield* Deferred.await(releaseRead);
              }
            }),
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    ["api_error", false],
    ["aborted_streaming", false],
    ["api_error", true],
  ] as const)(
    "stops the run's live workflow after root result %s, continuation=%s",
    ([terminalReason, continuation]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const stoppedTasks: Array<string> = [];
          const harness = yield* makeWorkflowHarnessWithOptions({
            stopTask: (taskId) => Effect.sync(() => void stoppedTasks.push(taskId)),
          });
          const now = yield* DateTime.now;
          const turnInput = {
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-root-failure"),
            text: "Run the workflow.",
            attachments: [],
          };
          yield* harness.runtime.startTurn(makeClaudeTestTurnInput(turnInput));
          yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001050" });
          if (continuation) {
            yield* harness.offerAndWait(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000001051",
                result: "Launched.",
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...workflowTaskStarted,
                uuid: "00000000-0000-4000-8000-000000001052",
              }),
            );
          }
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000001053",
              result: "Root turn ended.",
              terminalReason,
              isError: terminalReason === "api_error",
            }),
          );
          if (continuation) {
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                ...turnInput,
                attemptId: RunAttemptId.make("attempt-claude-workflow-root-failure-wake"),
                providerTurnOrdinal: 2,
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            );
          }
          const terminal = yield* Queue.take(harness.terminalReceipts);
          assert.equal(terminal.status, terminalReason === "api_error" ? "failed" : "interrupted");
          assert.equal(terminal.threadDisposition, "reusable");
          // The run following the workflow (its launcher, or the run a resumed
          // workflow was re-attributed to) stops following it, so it is stopped
          // instead of left running out of sight.
          const settled = terminalReason === "api_error" ? "failed" : "cancelled";
          assert.deepEqual(stoppedTasks, [WORKFLOW_TASK_ID]);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
          assert.equal(workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status, settled);
          for (const index of [1, 2]) {
            assert.equal(
              workflowMemberEvents(harness.events, index).at(-1)?.subagent.status,
              "interrupted",
            );
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each([
    ["stopped", false, false, false],
    ["failed", false, false, false],
    ["completed", false, false, false],
    ["stopped", true, false, false],
    ["failed", true, false, false],
    ["completed", true, false, false],
    ["interrupted", false, false, false],
    ["interrupted", true, false, false],
    ["interrupt_timeout", true, false, false],
    ["stop_buffered", true, false, false],
    ["stop_buffered", true, false, "buffered"],
    ["stop_buffered", true, false, "live"],
    ["drain_buffered", true, false, "live"],
    ["drain_buffered", true, false, "live_after_buffered"],
    ["query_failed", false, false, false],
    ["query_failed", true, false, false],
    ["query_failed", true, false, "buffered"],
    ["query_failed", true, true, false],
  ] as const)(
    "projects workflow members on %s, between turns=%s, after an unrelated failed turn=%s, resume=%s",
    ([status, betweenTurns, afterFailedTurn, resumed]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const interrupted = status === "interrupted" || status === "interrupt_timeout";
          const liveResume = resumed === "live" || resumed === "live_after_buffered";
          const expected =
            status === "drain_buffered"
              ? resumed === "live_after_buffered"
                ? "completed"
                : "running"
              : status === "stopped" || interrupted || (status === "stop_buffered" && resumed)
                ? "cancelled"
                : status === "query_failed"
                  ? "failed"
                  : status === "stop_buffered"
                    ? "completed"
                    : status;
          const harness = yield* makeWorkflowHarnessWithOptions({
            close: status === "interrupt_timeout" ? () => Effect.void : Queue.shutdown,
          });
          const now = yield* DateTime.now;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-workflow-terminal"),
              text: "Run the workflow.",
              attachments: [],
            }),
          );
          yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001010" });
          if (betweenTurns) {
            yield* Queue.offer(
              harness.sdkMessages,
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000001013",
                result: "Launched.",
              }),
            );
            yield* Queue.take(harness.terminalReceipts);
            if (afterFailedTurn || status === "interrupt_timeout") {
              yield* harness.runtime.startTurn(
                makeClaudeTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now,
                  attemptId: RunAttemptId.make("attempt-unrelated-failed"),
                  providerTurnOrdinal: 2,
                  text: "Unrelated follow-up.",
                  attachments: [],
                }),
              );
              if (afterFailedTurn) {
                yield* Queue.offer(
                  harness.sdkMessages,
                  makeResultFrame({
                    uuid: "00000000-0000-4000-8000-000000001015",
                    result: "Unrelated follow-up failed.",
                    terminalReason: "api_error",
                    isError: true,
                  }),
                );
                yield* Queue.take(harness.terminalReceipts);
              }
            }
            if (status === "query_failed") {
              yield* harness.offerAndWait(
                workflowSnapshot({
                  uuid: "00000000-0000-4000-8000-000000001014",
                  state: "start",
                  label: "Updated between turns",
                }),
              );
            }
          }
          const bufferedCompletion =
            status === "stop_buffered" || status === "drain_buffered" || resumed;
          if ((!interrupted && status !== "query_failed") || resumed)
            yield* Queue.offer(
              harness.sdkMessages,
              workflowNotification({
                uuid: "00000000-0000-4000-8000-000000001011",
                status: bufferedCompletion ? "completed" : status,
              }),
            );
          if (betweenTurns && ((status !== "query_failed" && !interrupted) || resumed)) {
            yield* Queue.take(harness.continuationReceipts);
          }
          if (resumed) {
            if (resumed === "live_after_buffered") {
              yield* harness.offerAndWait(
                claudeSdkFrame({
                  ...workflowTaskStarted,
                  tool_use_id: "toolu-workflow-earlier-resume",
                  prompt: "Earlier buffered resume.",
                  uuid: "00000000-0000-4000-8000-000000001019",
                }),
              );
              yield* harness.offerAndWait(
                claudeSdkFrame({
                  ...workflowNotification({
                    uuid: "00000000-0000-4000-8000-000000001020",
                    status: "completed",
                  }),
                  tool_use_id: "toolu-workflow-earlier-resume",
                }),
              );
            }
            if (liveResume) {
              yield* harness.runtime.startTurn(
                makeClaudeTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now,
                  attemptId: RunAttemptId.make("attempt-workflow-live-resume"),
                  providerTurnOrdinal: 2,
                  text: "Continue the workflow.",
                  attachments: [],
                }),
              );
            }
            yield* harness.offerAndWait(
              claudeSdkFrame({
                ...workflowTaskStarted,
                tool_use_id: "toolu-workflow-resume",
                prompt: "Continue the workflow.",
                uuid: "00000000-0000-4000-8000-000000001016",
              }),
            );
            yield* harness.offerAndWait(
              workflowSnapshot({
                uuid: "00000000-0000-4000-8000-000000001017",
                state: "start",
                attempt: 2,
                label: "Updated between turns",
              }),
            );
            if (liveResume) {
              if (resumed === "live_after_buffered") {
                yield* harness.offerAndWait(
                  claudeSdkFrame({
                    ...workflowNotification({
                      uuid: "00000000-0000-4000-8000-000000001021",
                      status: "completed",
                    }),
                    tool_use_id: "toolu-workflow-resume",
                    summary: "Latest workflow result.",
                  }),
                );
              }
              yield* harness.offerAndWait(
                makeResultFrame({
                  uuid: "00000000-0000-4000-8000-000000001018",
                  result: "Resumed the workflow.",
                }),
              );
              yield* Queue.take(harness.terminalReceipts);
            }
          }
          if (betweenTurns && status !== "query_failed" && !interrupted && !bufferedCompletion) {
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now,
                attemptId: RunAttemptId.make("attempt-workflow-terminal-wake"),
                text: "Workflow finished.",
                attachments: [],
                providerTurnOrdinal: 2,
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            );
          }
          if (interrupted || status === "stop_buffered") {
            const interrupt = harness.runtime.interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
                driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
                nativeTurnId:
                  status === "interrupt_timeout"
                    ? "turn:attempt-unrelated-failed"
                    : liveResume
                      ? "turn:attempt-workflow-live-resume"
                      : "turn:attempt-workflow-terminal",
              }),
              ...(betweenTurns ? { requestRuntimeRestart: true } : {}),
            });
            if (status === "interrupt_timeout") {
              const stop = yield* interrupt.pipe(Effect.forkScoped);
              yield* TestClock.adjust("10 seconds");
              yield* Fiber.join(stop);
              assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
              assert.isFalse(yield* harness.hasPendingBackgroundWork);
            } else {
              yield* interrupt;
            }
          } else if (status === "query_failed") {
            yield* Queue.shutdown(harness.sdkMessages);
          } else if (status === "drain_buffered") {
            yield* harness.runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now,
                attemptId: RunAttemptId.make("attempt-workflow-terminal-wake"),
                text: "Workflow finished.",
                attachments: [],
                providerTurnOrdinal: 3,
                messageCreatedBy: "agent",
                messageCreationSource: "provider",
              }),
            );
            assert.equal(
              workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status,
              expected,
            );
          } else {
            yield* Queue.offer(
              harness.sdkMessages,
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000001012",
                result: "Finished.",
              }),
            );
          }
          if (
            betweenTurns &&
            (status === "query_failed" || interrupted || status === "stop_buffered")
          ) {
            // The launching turn already ended. Await the last member's
            // terminal event, which follows its root node update.
            const lastMemberId = workflowMemberEvents(harness.events, 2)[0]?.subagent.id;
            while (true) {
              const update = yield* Queue.take(harness.subagentReceipts);
              if (update.subagent.id === lastMemberId && update.subagent.status !== "running")
                break;
            }
            assert.isFalse(yield* harness.hasPendingBackgroundWork);
            if (status === "query_failed") {
              assert.equal(
                workflowMemberEvents(harness.events, 1).at(-1)?.subagent.title,
                "Updated between turns",
              );
            }
          } else {
            yield* Queue.take(harness.terminalReceipts);
          }
          assert.equal(workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status, expected);
          if (status === "drain_buffered")
            assert.equal(yield* harness.hasPendingBackgroundWork, expected === "running");
          if (resumed === "live_after_buffered") {
            assert.equal(
              workflowCoordinatorEvents(harness.events).at(-1)?.subagent.result,
              "Latest workflow result.",
            );
          }
          if (resumed) {
            assert.notEqual(
              workflowCoordinatorEvents(harness.events).at(-1)?.subagent.result,
              "Workflow finished.",
            );
          }
          const memberStatus = expected === "running" ? "running" : "interrupted";
          for (const index of [1, 2]) {
            const updates = workflowMemberEvents(harness.events, index);
            const member = updates.at(-1)?.subagent;
            assert.equal(member?.status, memberStatus);
            assert.deepEqual(member?.startedAt, updates[0]?.subagent.startedAt);
            const root = harness.events.findLast(
              (event) =>
                event.type === "node.updated" && event.node.threadId === member?.childThreadId,
            );
            assert.equal(root?.type === "node.updated" ? root.node.status : null, memberStatus);
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("follows live member items in one read-only thread across a retry", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowTranscriptHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-live-transcript"),
            text: "Run the workflow.",
            attachments: [],
          }),
        );
        yield* launchWorkflow({
          harness,
          snapshotUuid: "workflow-live-queued",
          state: "queued",
        });
        const threadId = workflowMemberEvents(harness.events, 1)[0]?.subagent.childThreadId;
        const promptId = threadMessages(harness.events, threadId)[0]?.message.id;
        const items = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.threadId === threadId
              ? [event.turnItem]
              : [],
          );
        const update = (
          uuid: string,
          attempt = 1,
          agentId = "a1",
          state: "start" | "done" = "start",
        ) =>
          harness
            .offerAndWait(
              workflowSnapshot({ uuid, state, attempt, agentId, secondState: "queued" }),
            )
            .pipe(Effect.andThen(TestClock.adjust("50 millis")));
        const transcript = NodePath.join(harness.transcriptDir, "agent-a1.jsonl");
        const command = {
          type: "tool_use",
          id: "call-bash",
          name: "Bash",
          input: { command: "pwd" },
        };
        const thinking = workflowTranscriptLine({
          type: "assistant",
          uuid: "assistant-native",
          effort: "high",
          message: {
            stop_reason: "tool_use",
            usage: { speed: "fast" },
            content: [
              { type: "thinking", thinking: "Check the working directory." },
              { type: "text", text: "I’ll check first." },
              command,
            ],
          },
        });
        NodeFS.writeFileSync(
          transcript,
          workflowTranscriptLine({
            type: "user",
            uuid: "prompt-native",
            message: { content: "The full member prompt." },
          }) + thinking,
        );
        yield* update("workflow-live-started");
        yield* harness.waitForRecordedEvent(() =>
          items().some((item) => item.type === "command_execution" && item.status === "running"),
        );
        const running = items().find((item) => item.type === "command_execution");
        const reasoning = items().find((item) => item.type === "reasoning");
        assert.equal(reasoning?.text, "Check the working directory.");
        assert.isBelow(reasoning?.ordinal ?? 0, running?.ordinal ?? 0);
        const fullPrompt = threadMessages(harness.events, threadId).at(-2)?.message;
        assert.equal(fullPrompt?.text, "The full member prompt.");
        assert.equal(fullPrompt?.id, promptId);
        yield* harness.waitForRecordedEvent(
          () =>
            (workflowMemberEvents(harness.events, 1).at(-1)?.subagent.modelSelection?.options
              ?.length ?? 0) > 0,
        );
        assert.deepEqual(
          workflowMemberEvents(harness.events, 1).at(-1)?.subagent.modelSelection?.options,
          [
            { id: "effort", value: "high" },
            { id: "fastMode", value: true },
          ],
        );

        const result = workflowTranscriptLine({
          type: "user",
          uuid: "result-native",
          message: {
            content: [{ type: "tool_result", tool_use_id: "call-bash", content: "/work" }],
          },
        });
        const openEdit = workflowTranscriptLine({
          type: "assistant",
          uuid: "pending-native",
          message: {
            content: [
              {
                type: "tool_use",
                id: "pending-edit",
                name: "Edit",
                input: { file_path: "/work/test.ts" },
              },
            ],
          },
        });
        NodeFS.appendFileSync(transcript, thinking + result + openEdit);
        yield* update("workflow-live-result");
        yield* harness.waitForRecordedEvent(() =>
          items().some((item) => item.type === "file_change" && item.status === "running"),
        );
        assert.lengthOf(
          items().filter((item) => item.type === "reasoning"),
          1,
        );
        const completed = items()
          .filter((item) => item.type === "command_execution")
          .find((item) => item.status === "completed");
        assert.equal(completed?.id, running?.id);
        assert.equal(completed?.ordinal, running?.ordinal);
        assert.equal(completed?.output, "/work");

        const secondTranscript = NodePath.join(harness.transcriptDir, "agent-retry.jsonl");
        NodeFS.writeFileSync(
          secondTranscript,
          workflowTranscriptLine({
            type: "assistant",
            uuid: "retry-tool-native",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "inspect-retry",
                  name: "Read",
                  input: { file_path: "/work/test.ts" },
                },
              ],
            },
          }),
        );
        yield* update("workflow-live-retry", 2, "retry");
        yield* harness.waitForRecordedEvent(() =>
          items().some((item) => item.type === "dynamic_tool" && item.status === "running"),
        );
        NodeFS.appendFileSync(
          secondTranscript,
          workflowAnswerLine("retry-answer", "The retry finished."),
        );
        yield* harness.offerAndWait(
          workflowNotification({ uuid: "workflow-live-stop", status: "stopped" }),
        );
        yield* harness.waitForRecordedEvent(
          () =>
            threadMessages(harness.events, threadId).at(-1)?.message.text === "The retry finished.",
        );
        const edit = items().filter((item) => item.type === "file_change");
        assert.deepEqual(
          edit.map((item) => item.status),
          ["running", "interrupted"],
        );
        assert.equal(edit[0]?.id, edit[1]?.id);
        yield* harness.waitForRecordedEvent(() =>
          items().some((item) => item.type === "dynamic_tool" && item.status === "interrupted"),
        );
        const retryTool = items().filter((item) => item.type === "dynamic_tool");
        assert.deepEqual(
          retryTool.map((item) => item.status),
          ["running", "interrupted"],
        );
        assert.equal(retryTool[0]?.id, retryTool[1]?.id);
        assert.equal(
          workflowMemberEvents(harness.events, 1).at(-1)?.subagent.childThreadId,
          threadId,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("reads a transcript that appears after a terminal workflow notification", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-late-terminal-answer"),
            text: "Run the alpha workflow.",
            attachments: [],
          }),
        );
        yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001030" });
        const secondThreadId = workflowMemberEvents(harness.events, 2)[0]?.subagent.childThreadId;
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001031", state: "done" }),
        );
        yield* TestClock.adjust("50 millis");
        yield* awaitUntil(
          () => threadMessages(harness.events, secondThreadId).length === 2,
          "workflow member excerpt",
        );
        const partialId = threadMessages(harness.events, secondThreadId).at(-1)?.message.id;
        const notification = workflowNotification({
          uuid: "00000000-0000-4000-8000-000000001032",
          status: "completed",
        });
        yield* Queue.offer(harness.sdkMessages, notification);
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "subagent" &&
                event.turnItem.nativeItemRef?.nativeId === WORKFLOW_TASK_ID &&
                event.turnItem.status === "completed",
            ),
          "terminal workflow notification",
        );
        NodeFS.writeFileSync(
          NodePath.join(harness.transcriptDir, "agent-a2.jsonl"),
          workflowAnswerLine("answer-late", "A2 final answer"),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({ ...notification, uuid: "00000000-0000-4000-8000-000000001033" }),
        );
        yield* awaitUntil(
          () =>
            threadMessages(harness.events, secondThreadId).at(-1)?.message.text ===
            "A2 final answer",
          "late terminal transcript answer",
        );
        assert.equal(threadMessages(harness.events, secondThreadId).at(-1)?.message.id, partialId);

        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000001034", result: "Done." }),
        );
        yield* Queue.take(harness.terminalReceipts);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("projects a member's computed task and structured answer before an excerpt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWorkflowTranscriptHarness;
        const { waitForRecordedEvent } = harness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-workflow-settled"),
            text: "Run the alpha workflow in the background.",
            attachments: [],
          }),
        );
        const firstTranscript = NodePath.join(harness.transcriptDir, "agent-a1.jsonl");
        const answer = '```json\n{\n  "image": "A red maple leaf"\n}\n```';
        NodeFS.writeFileSync(
          firstTranscript,
          [
            {
              type: "user",
              uuid: "brief-a1",
              message: {
                content:
                  "[Workflow harness — computed task] Computed by the workflow. The computed task text follows:\n  Name an image for autumn.\n    Use a short phrase.",
              },
            },
            { type: "api-request", uuid: "bookkeeping-a1" },
            {
              type: "assistant",
              uuid: "thinking-a1",
              message: {
                stop_reason: "tool_use",
                content: [{ type: "thinking", thinking: "Choose a concrete image." }],
              },
            },
            {
              type: "assistant",
              uuid: "answer-a1",
              message: {
                stop_reason: "tool_use",
                content: [
                  {
                    type: "tool_use",
                    id: "structured-a1",
                    name: "StructuredOutput",
                    input: { image: "A red maple leaf" },
                  },
                ],
              },
            },
          ]
            .map(workflowTranscriptLine)
            .join(""),
        );
        yield* launchWorkflow({ harness, snapshotUuid: "00000000-0000-4000-8000-000000001007" });
        const firstThreadId = workflowMemberEvents(harness.events, 1)[0]?.subagent.childThreadId;
        const secondThreadId = workflowMemberEvents(harness.events, 2)[0]?.subagent.childThreadId;
        const currentAssistantAnswers = () => [
          ...new Map(
            threadMessages(harness.events, firstThreadId)
              .filter((event) => event.message.role === "assistant")
              .map((event) => [event.message.id, event.message.text]),
          ).values(),
        ];
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001008",
            result: "Launched the workflow.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-unrelated-failure"),
            text: "Do another task.",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001014",
            result: "Another task failed.",
            terminalReason: "api_error",
            isError: true,
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        assert.equal(workflowCoordinatorEvents(harness.events).at(-1)?.subagent.status, "running");
        assert.equal(workflowMemberEvents(harness.events, 1).at(-1)?.subagent.status, "running");
        NodeFS.appendFileSync(
          firstTranscript,
          workflowTranscriptLine({
            type: "user",
            uuid: "ack-a1",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "structured-a1",
                  content: "Structured output provided successfully",
                },
              ],
            },
          }),
        );

        // The run outlives the turn that launched it, so this snapshot arrives
        // with no turn context at all.
        yield* Queue.offer(
          harness.sdkMessages,
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001009", state: "done" }),
        );
        yield* waitForRecordedEvent(
          () => threadMessages(harness.events, secondThreadId).length === 2,
        );

        const coordinator = workflowCoordinatorEvents(harness.events).at(-1)?.subagent;
        assert.deepEqual(
          coordinator?.workflow?.agents.map((member) => member.state),
          ["completed", "completed"],
        );
        assert.equal(workflowMemberEvents(harness.events, 1).at(-1)?.subagent.status, "completed");
        assert.equal(workflowMemberEvents(harness.events, 2).at(-1)?.subagent.status, "completed");
        const computedBrief = threadMessages(harness.events, firstThreadId).findLast(
          (event) => event.message.role === "user",
        );
        assert.equal(computedBrief?.message.senderThreadId, coordinator?.childThreadId);
        assert.deepEqual(
          [
            ...new Map(
              threadMessages(harness.events, firstThreadId).map((event) => [
                event.message.id,
                event.message.text,
              ]),
            ).values(),
          ],
          ["Name an image for autumn.\n  Use a short phrase.", answer],
        );
        assert.deepEqual(
          [
            ...new Map(
              harness.events.flatMap((event) =>
                event.type === "turn_item.updated" && event.turnItem.threadId === firstThreadId
                  ? [[event.turnItem.id, event.turnItem.type] as const]
                  : [],
              ),
            ).values(),
          ],
          ["user_message", "reasoning", "assistant_message"],
        );
        assert.deepEqual(
          threadMessages(harness.events, secondThreadId).map((event) => event.message.text),
          ["Reply with exactly: A2", "Partial answer from workflow progress:\n\nA2 excerpt"],
        );
        const coordinatorEventsBeforeRepeat = workflowCoordinatorEvents(harness.events).length;
        const memberEventsBeforeRepeat = workflowMemberEvents(harness.events, 2).length;
        NodeFS.appendFileSync(
          NodePath.join(harness.transcriptDir, "agent-a1.jsonl"),
          workflowAnswerLine("answer-a1-continued", "A1 continued"),
        );
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001015", state: "done" }),
        );
        yield* TestClock.adjust("50 millis");
        yield* waitForRecordedEvent(
          () => workflowCoordinatorEvents(harness.events).length > coordinatorEventsBeforeRepeat,
        );
        yield* waitForRecordedEvent(
          () =>
            threadMessages(harness.events, firstThreadId).at(-1)?.message.text === "A1 continued",
        );
        assert.lengthOf(workflowMemberEvents(harness.events, 2), memberEventsBeforeRepeat);
        assert.lengthOf(threadMessages(harness.events, secondThreadId), 2);
        assert.deepEqual(currentAssistantAnswers(), [answer, "A1 continued"]);
        NodeFS.writeFileSync(
          NodePath.join(harness.transcriptDir, "agent-a2.jsonl"),
          workflowAnswerLine("answer-a2", "A2 from the transcript"),
        );
        yield* harness.offerAndWait(
          workflowSnapshot({ uuid: "00000000-0000-4000-8000-000000001016", state: "done" }),
        );
        yield* waitForRecordedEvent(
          () => threadMessages(harness.events, secondThreadId).length === 3,
        );
        assert.lengthOf(workflowMemberEvents(harness.events, 2), memberEventsBeforeRepeat);
        assert.equal(
          threadMessages(harness.events, secondThreadId).at(-1)?.message.text,
          "A2 from the transcript",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  describe("native goals", () => {
    const syntheticFrame = (uuid: string, text: string) =>
      claudeSdkFrame({
        type: "assistant",
        message: {
          model: "<synthetic>",
          id: uuid,
          type: "message",
          role: "assistant",
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
        parent_tool_use_id: null,
        uuid,
        session_id: WAKE_NATIVE_SESSION,
      });
    const stopHookFeedback = (uuid: string, condition: string, reason: string) =>
      claudeSdkFrame({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "text", text: `Stop hook feedback:\n[${condition}]: ${reason}` }],
        },
        parent_tool_use_id: null,
        isSynthetic: true,
        uuid,
        session_id: WAKE_NATIVE_SESSION,
      });
    const goalStatuses = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
      events.flatMap((event) =>
        event.type === "provider_thread.updated" && event.providerThread.goal != null
          ? [event.providerThread.goal]
          : [],
      );

    it.effect("tracks a /goal through unmet checks until Claude stops on its own", () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const condition = "all tests pass";
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-attempt"),
            text: `/goal ${condition}`,
            attachments: [],
          }),
        );
        for (const frame of [
          syntheticFrame("goal-set", `Goal set: ${condition}`),
          makeAssistantTextFrame({ uuid: "goal-work-1", text: "Fixing the first test." }),
          stopHookFeedback("goal-check-1", condition, "One test still fails."),
          makeAssistantTextFrame({ uuid: "goal-work-2", text: "All tests pass now." }),
          makeResultFrame({ uuid: "goal-result", result: "All tests pass now." }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "completed");
        const updatedAt = yield* DateTime.now;
        assert.deepEqual(goalStatuses(harness.events), [
          { objective: condition, status: "active", checks: 0, updatedAt },
          {
            objective: condition,
            status: "active",
            checks: 1,
            lastCheck: "One test still fails.",
            updatedAt,
          },
          { objective: condition, status: "complete", checks: 1, updatedAt },
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("keeps a goal active when a hook stops the turn before the goal passes", () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const condition = "the deploy succeeds";
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-hook-stop-attempt"),
            text: `/goal ${condition}`,
            attachments: [],
          }),
        );
        for (const frame of [
          syntheticFrame("goal-hook-set", `Goal set: ${condition}`),
          makeAssistantTextFrame({ uuid: "goal-hook-work", text: "Deploying." }),
          makeResultFrame({
            uuid: "goal-hook-result",
            result: "Deploying.",
            terminalReason: "hook_stopped",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* Queue.take(harness.terminalReceipts);
        assert.deepEqual(goalStatuses(harness.events).at(-1), {
          objective: condition,
          status: "active",
          updatedAt: yield* DateTime.now,
          checks: 0,
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("keeps a goal active after a command turn with no model output", () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const condition = "the build is green";
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: {
              ...harness.providerThread,
              goal: { objective: condition, status: "active", checks: 2 },
            },
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-show-attempt"),
            text: "/goal",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          syntheticFrame("goal-show", `Goal active: ${condition} (2 turns)`),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "goal-show-result", result: "", numTurns: 0 }),
        );
        yield* Queue.take(harness.terminalReceipts);
        assert.deepEqual(goalStatuses(harness.events).at(-1), {
          objective: condition,
          status: "active",
          checks: 2,
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );
  });
});

describe("ClaudeAdapterV2 query message stream", () => {
  it.effect("closes the query when the message stream is interrupted mid-read", () =>
    Effect.gen(function* () {
      let closed = false;
      let releaseRead = () => {};
      const readStarted = Promise.withResolvers<void>();
      // Never yields a message — the read stays pending until close() flips
      // `closed` and releases the in-flight await.
      // oxlint-disable-next-line require-yield
      async function* sdkMessages(): AsyncGenerator<SDKMessage, void> {
        for (;;) {
          if (closed) return;
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
            readStarted.resolve();
          });
        }
      }
      const generator = sdkMessages();
      const close = () => {
        closed = true;
        releaseRead();
      };
      const query = {
        next: () => generator.next(),
        return: async (value?: void) => {
          close();
          return generator.return(value);
        },
        throw: (error?: unknown) => generator.throw(error),
        [Symbol.asyncIterator]: () => generator,
        close,
      } as unknown as ClaudeQuery;

      const scope = yield* Scope.make();
      yield* Stream.fromAsyncIterable(
        ClaudeAdapterV2.claudeQueryMessages(query),
        (cause) => cause,
      ).pipe(
        Stream.runForEach(() => Effect.void),
        Effect.forkIn(scope),
      );
      yield* Effect.promise(() => readStarted.promise);

      // Iterating query[Symbol.asyncIterator]() directly deadlocks here:
      // the raw generator's return() queues behind the in-flight read and
      // scope close never completes.
      yield* Scope.close(scope, Exit.void);
      assert.isTrue(closed);
    }),
  );
});

it.each([undefined, "/profile/components/claude-code/pin/package/claude"])(
  "selects the isolated SDK executable (%s) and excludes filesystem settings",
  (executable) => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "isolated",
      resume: false,
      cwd: null,
      settings: {
        ...DEFAULT_CLAUDE_SETTINGS,
        binaryPath: "/user/claude",
        isolated: true,
        ...(executable
          ? {
              claudeCode: {
                executable,
                removalMarker: "/profile/components/claude-code/.remove",
                status: "ready",
              },
            }
          : {}),
      },
      environment: {
        ANTHROPIC_AUTH_TOKEN: "fixture-key",
        CLAUDE_CONFIG_DIR: "/profile/account/claude",
      },
    });
    assert.strictEqual(options.pathToClaudeCodeExecutable, executable);
    assert.deepEqual(options.settingSources, []);
    assert.strictEqual(options.env?.CLAUDE_CONFIG_DIR, "/profile/account/claude");
  },
);

it("describes the native permission suggestions in the remembered approval option", () => {
  const presentation = ClaudeAdapterV2.claudeApprovalPresentation({
    permissionMode: "acceptEdits",
    prompt: "git status",
    callbackOptions: {
      suggestions: [
        {
          type: "addRules",
          behavior: "allow",
          destination: "session",
          rules: [{ toolName: "Bash", ruleContent: "git:*" }],
        },
      ],
    },
  });
  assert.equal(
    presentation.options?.find((option) => option.decision === "acceptForSession")?.label,
    "Allow Bash(git:*) for this chat",
  );
});

it("pre-allows the exact tool inventory registered by the host for its HTTP MCP server", () => {
  const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
    mcpSession: {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("inventory"),
      providerSessionId: "inventory",
      providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer test",
      browserToolsAvailable: false,
      registeredToolNames: ["read_page", "delegate_task"],
    },
  });
  assert.deepEqual(overrides.allowedTools, [
    "mcp__nodex_app__read_page",
    "mcp__nodex_app__delegate_task",
  ]);
});
