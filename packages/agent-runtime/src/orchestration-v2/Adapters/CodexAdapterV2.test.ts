import * as NodeOS from "node:os";

import { historyResponseItems } from "@nodex/provider-core/server/handoffBudget";
import {
  makeProviderTextDeltaCoalescer,
  type ProviderTextDeltaUpdate,
} from "./ProviderTextDeltaCoalescer.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ChatAttachmentId,
  AudioInputAttachmentSource,
  ChatFileAttachment,
  ChatImageAttachment,
  CommandId,
  CheckpointId,
  CodexSettings,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2RuntimeRequest,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { SpawnExecutableResolution } from "@nodex/runtime-shared/shell";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexError from "effect-codex-app-server/errors";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as FileSystem from "effect/FileSystem";
import { MCP_APP_OUTPUT_KEY, readMcpAppReference } from "@nodex/runtime-shared/mcpApp";
import { resolveAttachmentPath, resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import packageJson from "../../../package.json" with { type: "json" };
import * as ServerConfig from "../../config.ts";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as EffectWorker from "../EffectWorker.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import { readRecordedSubagent } from "../RecordedSubagent.ts";
import { readRootActivity } from "../ExecutionActivity.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import * as CodexAdapterV2 from "./CodexAdapterV2.ts";
import { makeReplayServerConfig, withCodexReplayChildMetadata } from "./CodexAdapterV2.testkit.ts";
import * as CodexAdapterV2Testkit from "./CodexAdapterV2.testkit.ts";
import { readUserQuestion, pendingUserQuestionIds } from "../../nodex/PendingUserQuestions.ts";
import { codexAsyncQuestionId } from "../../nodex/CodexConventions.ts";
import { SIDE_CHAT_BOUNDARY_TEXT } from "../../nodex/SideChat.ts";
import { awaitUntil } from "../../testUtils/awaitUntil.ts";

const encodeUnknownJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const replayTranscriptJson = Schema.fromJsonString(CodexReplay.CodexAppServerReplayTranscript);
const encodeReplayTranscriptJson = Schema.encodeEffect(replayTranscriptJson);
const decodeReplayTranscriptJson = Schema.decodeUnknownEffect(replayTranscriptJson);
const encodeStringJson = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

describe("Codex command output buffers", () => {
  it.each(["a", "中", "😀"])(
    "bounds an oversized %s delta before retaining its bytes",
    (character) => {
      const output = character.repeat(20_000) + "\nready\n";
      const tail = CodexAdapterV2.appendCodexCommandOutput(undefined, output);
      assert.isAtMost(tail.bytes.length, 8 * 1024);
      assert.equal(tail.totalBytes, Buffer.byteLength(output));
      assert.isTrue(output.endsWith(tail.bytes.toString("utf8")));
      assert.isFalse(tail.bytes.toString("utf8").includes("�"));
    },
  );

  it("bounds storage on every append while counting all received UTF-8 bytes", () => {
    const chunks = Array.from(
      { length: 100 },
      (_, index) => `${index}:` + ["a", "中", "😀"][index % 3]!.repeat(300),
    );
    let tail: CodexAdapterV2.CodexCommandOutputTail | undefined;
    let totalBytes = 0;
    for (const chunk of chunks) {
      tail = CodexAdapterV2.appendCodexCommandOutput(tail, chunk);
      totalBytes += Buffer.byteLength(chunk);
      assert.isAtMost(tail.bytes.length, 8 * 1024);
      assert.equal(tail.totalBytes, totalBytes);
    }
    assert.isTrue(chunks.join("").endsWith(tail!.bytes.toString("utf8")));
    assert.isFalse(tail!.bytes.toString("utf8").includes("�"));
  });
});

describe("Codex context usage compatibility", () => {
  const previous: ModelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6-astra",
  };
  it("retains measured usage for reasoning-only changes in either direction", () => {
    const low: ModelSelection = { ...previous, options: [{ id: "reasoningEffort", value: "low" }] };
    assert.isTrue(CodexAdapterV2.canReuseCodexContextUsage(previous, low));
    assert.isTrue(CodexAdapterV2.canReuseCodexContextUsage(low, previous));
    assert.isTrue(
      CodexAdapterV2.canReuseCodexContextUsage(low, {
        ...low,
        options: [{ id: "reasoningEffort", value: "high" }],
      }),
    );
  });
  it("invalidates usage for model, instance, context-window and unknown option changes", () => {
    for (const next of [
      { ...previous, model: "other-model" },
      { ...previous, instanceId: ProviderInstanceId.make("other-codex") },
      { ...previous, options: [{ id: "contextWindow", value: "32k" }] },
      { ...previous, options: [{ id: "customOption", value: "value" }] },
    ])
      assert.isFalse(CodexAdapterV2.canReuseCodexContextUsage(previous, next));
  });
});

describe("CodexAdapterV2 file change approvals", () => {
  it("lists sorted file operations and renamed paths separately from reasons", () => {
    const fileChanges = {
      "/tmp/removed.md": { type: "delete" as const, content: "gone" },
      "/tmp/added.ts": { type: "add" as const, content: "export {};" },
      "/tmp/moved.ts": {
        type: "update" as const,
        unified_diff: "@@",
        move_path: "/tmp/renamed.ts",
      },
    };
    assert.equal(
      CodexAdapterV2.codexFileChangeApprovalPrompt({
        reason: "  Update configuration. ",
        fileChanges,
      }),
      "add /tmp/added.ts\nupdate /tmp/moved.ts -> /tmp/renamed.ts\ndelete /tmp/removed.md",
    );
    assert.equal(
      CodexAdapterV2.codexFileChangeApprovalPrompt({ reason: " ", fileChanges }),
      "add /tmp/added.ts\nupdate /tmp/moved.ts -> /tmp/renamed.ts\ndelete /tmp/removed.md",
    );
  });

  it("falls back to a nonblank grant root and omits empty details", () => {
    assert.equal(
      CodexAdapterV2.codexFileChangeApprovalPrompt({ reason: " ", grantRoot: " /workspace " }),
      "/workspace",
    );
    assert.equal(
      CodexAdapterV2.codexFileChangeApprovalPrompt({ fileChanges: {}, grantRoot: "/workspace" }),
      "/workspace",
    );
    assert.isUndefined(
      CodexAdapterV2.codexFileChangeApprovalPrompt({
        reason: " ",
        grantRoot: " ",
        fileChanges: {},
      }),
    );
  });

  it("bounds large patch descriptions without losing the remaining count", () => {
    const fileChanges = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => [
        `/tmp/file-${String(index).padStart(2, "0")}.ts`,
        { type: "add" as const, content: "" },
      ]),
    );
    const detail = CodexAdapterV2.codexFileChangeApprovalPrompt({ fileChanges });
    assert.equal(detail?.split("\n").length, 21);
    assert.isTrue(detail?.startsWith("add /tmp/file-00.ts") ?? false);
    assert.isTrue(detail?.endsWith("+5 more") ?? false);
    assert.notInclude(detail, "file-20.ts");
  });
});

describe("CodexAdapterV2 context usage", () => {
  it("uses the current context rather than cumulative processed tokens", () => {
    const usage = CodexAdapterV2.codexProviderTurnTokenUsage(
      {
        total: {
          totalTokens: 180_000,
          inputTokens: 160_000,
          cachedInputTokens: 20_000,
          outputTokens: 20_000,
          reasoningOutputTokens: 5_000,
        },
        last: {
          totalTokens: 50_000,
          inputTokens: 45_000,
          cachedInputTokens: 10_000,
          outputTokens: 5_000,
          reasoningOutputTokens: 1_000,
        },
        modelContextWindow: 200_000,
      },
      "2026-08-29T00:00:00.000Z",
    );

    assert.deepEqual(usage, {
      usedTokens: 50_000,
      maxTokens: 200_000,
      inputTokens: 45_000,
      cachedInputTokens: 10_000,
      outputTokens: 5_000,
      reasoningOutputTokens: 1_000,
      updatedAt: "2026-08-29T00:00:00.000Z",
    });
  });
});

describe("CodexAdapterV2 assistant message streaming", () => {
  it.effect("makes accumulated assistant text visible after the bounded flush interval", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<
        ReadonlyArray<{
          readonly turnId: string;
          readonly itemId: string;
          readonly text: string;
          readonly completed: boolean;
          readonly textAppend?: { readonly offset: number; readonly text: string };
        }>
      >([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: "partial" });
      assert.deepEqual(yield* Ref.get(updates), []);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;

      assert.deepEqual(yield* Ref.get(updates), [
        {
          turnId: "turn-1",
          itemId: "message-1",
          text: "partial",
          completed: false,
          textAppend: { offset: 0, text: "partial" },
        },
      ]);
    }),
  );

  it.effect("coalesces multiple token deltas into one assistant update per interval", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: "one" });
      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: " two" });
      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: " three" });
      yield* Effect.yieldNow;
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;

      assert.deepEqual(yield* Ref.get(updates), [
        {
          turnId: "turn-1",
          itemId: "message-1",
          text: "one two three",
          completed: false,
          textAppend: { offset: 0, text: "one two three" },
        },
      ]);
    }),
  );

  it.effect("flushes buffered text synchronously before item and turn completion", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: "item final" });
      const completedText = yield* coalescer.complete({
        turnId: "turn-1",
        itemId: "message-1",
      });
      yield* coalescer.append({ turnId: "turn-1", itemId: "message-2", delta: "turn final" });
      yield* coalescer.flushTurn("turn-1");

      assert.equal(completedText, "item final");
      assert.deepEqual(yield* Ref.get(updates), [
        { turnId: "turn-1", itemId: "message-1", text: "item final", completed: true },
        { turnId: "turn-1", itemId: "message-2", text: "turn final", completed: true },
      ]);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;
      assert.equal((yield* Ref.get(updates)).length, 2);
    }),
  );

  it.effect("retries only the buffered completions that were not emitted", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const failNext = yield* Ref.make(true);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) =>
          (update.itemId === "emitted"
            ? Effect.succeed(false)
            : Ref.getAndSet(failNext, false)
          ).pipe(
            Effect.flatMap((shouldFail) =>
              shouldFail
                ? Effect.die("projection unavailable")
                : Ref.update(updates, (current) => [...current, update]),
            ),
          ),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "emitted", delta: "first" });
      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: "turn final" });
      const failedFlush = yield* coalescer.flushTurn("turn-1").pipe(Effect.exit);
      assert.equal(failedFlush._tag, "Failure");
      yield* coalescer.flushTurn("turn-1");

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-2", delta: "item final" });
      yield* Ref.set(failNext, true);
      const failedComplete = yield* coalescer
        .complete({ turnId: "turn-1", itemId: "message-2" })
        .pipe(Effect.exit);
      assert.equal(failedComplete._tag, "Failure");
      const completedText = yield* coalescer.complete({
        turnId: "turn-1",
        itemId: "message-2",
      });

      assert.equal(completedText, "item final");
      assert.deepEqual(yield* Ref.get(updates), [
        { turnId: "turn-1", itemId: "emitted", text: "first", completed: true },
        { turnId: "turn-1", itemId: "message-1", text: "turn final", completed: true },
        { turnId: "turn-1", itemId: "message-2", text: "item final", completed: true },
      ]);
    }),
  );

  it.effect("can discard an empty completion without emitting an assistant update", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-1", delta: "" });
      yield* Effect.yieldNow;
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;
      const completedText = yield* coalescer.complete({
        turnId: "turn-1",
        itemId: "message-1",
        finalText: "",
        emitEmpty: false,
      });

      assert.equal(completedText, "");
      assert.deepEqual(yield* Ref.get(updates), []);

      yield* coalescer.append({ turnId: "turn-1", itemId: "message-2", delta: "buffered" });
      assert.equal(
        yield* coalescer.complete({
          turnId: "turn-1",
          itemId: "message-2",
          emitEmpty: false,
        }),
        "buffered",
      );
      assert.deepEqual(yield* Ref.get(updates), [
        {
          turnId: "turn-1",
          itemId: "message-2",
          text: "buffered",
          completed: true,
        },
      ]);
    }),
  );

  it.effect("treats explicit empty final text as authoritative over buffered deltas", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({
        turnId: "turn-1",
        itemId: "message-1",
        delta: "stale buffered text",
      });
      const completedText = yield* coalescer.complete({
        turnId: "turn-1",
        itemId: "message-1",
        finalText: "",
      });

      assert.equal(completedText, "");
      assert.deepEqual(yield* Ref.get(updates), [
        {
          turnId: "turn-1",
          itemId: "message-1",
          text: "",
          completed: true,
        },
      ]);
    }),
  );
});

describe("CodexAdapterV2 runtime policy", () => {
  it.effect("uses native full access without an approval prompt", () =>
    Effect.gen(function* () {
      const result = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-full-access",
        codexInput: [{ type: "text", text: "test" }],
        runtimePolicy: { runtimeMode: "full-access", interactionMode: "plan", cwd: "/workspace" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      });
      assert.equal(result.approvalPolicy, "never");
      assert.equal(result.approvalsReviewer, "user");
      assert.deepEqual(result.sandboxPolicy, { type: "dangerFullAccess" });
    }),
  );

  it.effect("sends the current sandbox and resets the reviewer on every mode transition", () =>
    Effect.gen(function* () {
      for (const runtimeMode of ["auto", "approval-required", "auto", "full-access"] as const) {
        const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
          nativeThreadId: "mode-thread",
          codexInput: [{ type: "text", text: "test" }],
          runtimePolicy: { runtimeMode, interactionMode: "default", cwd: "/workspace" },
          attachmentsDir: "/runtime/attachments",
          sourceRoots: ["/workspace", "/sources/docs"],
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        });
        assert.equal(params.approvalsReviewer, runtimeMode === "auto" ? "auto_review" : "user");
        assert.equal(params.approvalPolicy, runtimeMode === "full-access" ? "never" : "on-request");
        assert.deepEqual(
          params.sandboxPolicy,
          runtimeMode === "full-access"
            ? { type: "dangerFullAccess" }
            : {
                type: "workspaceWrite",
                writableRoots: ["/workspace", "/sources/docs", "/runtime/attachments"],
                networkAccess: false,
              },
        );
      }
    }),
  );

  it.effect("sends MCP app model context as untrusted Codex context", () =>
    Effect.gen(function* () {
      const policy = { runtimeMode: "full-access", interactionMode: "default", cwd: null } as const;
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const appContext = [{ key: "mcp_app_todos_list_todos_item-1", text: "Filtered to overdue" }];
      const alone = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-app-context",
        codexInput: [{ type: "text", text: "what's on my list?" }],
        runtimePolicy: policy,
        modelSelection,
        appContext,
      });
      assert.deepEqual(alone.additionalContext, {
        "mcp_app_todos_list_todos_item-1": { kind: "untrusted", value: "Filtered to overdue" },
      });
      // Alongside Nodex's own context, both are kept.
      const withT3 = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-app-context",
        codexInput: [{ type: "text", text: "what's on my list?" }],
        runtimePolicy: policy,
        modelSelection,
        hasAppTools: true,
        appContext,
      });
      assert.deepEqual(withT3.additionalContext?.["mcp_app_todos_list_todos_item-1"], {
        kind: "untrusted",
        value: "Filtered to overdue",
      });
      assert.isDefined(withT3.additionalContext?.["nodex_runtime"]);
    }),
  );

  it.effect("adds default-mode developer instructions and host tool guidance with the tools", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-orchestration-instructions",
        codexInput: [{ type: "text", text: "delegate this task" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: null,
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        hasAppTools: true,
        hostOrchestrationInstructions: "Use delegate_task for child work.",
      });

      assert.equal(params.collaborationMode?.mode, "default");
      assert.isNull(params.collaborationMode?.settings.reasoning_effort);
      assert.isUndefined(params.effort);
      assert.notInclude(
        params.additionalContext?.nodex_runtime?.value ?? "",
        "with medium reasoning effort",
      );
      assert.deepEqual(params.additionalContext?.nodex_tools, {
        kind: "application",
        value: "Use delegate_task for child work.",
      });
      assert.include(params.additionalContext?.nodex_runtime?.value ?? "", "running in Nodex");
    }),
  );

  it.effect("omits default-mode collaboration settings without the Nodex MCP server", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-default-without-nodex-mcp",
        codexInput: [{ type: "text", text: "implement this task" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: null,
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        hasAppTools: false,
      });

      assert.isUndefined(params.collaborationMode);
    }),
  );

  it.effect("adds plan-mode developer instructions when the application tools are attached", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-plan-with-nodex-mcp",
        codexInput: [{ type: "text", text: "plan this task" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "plan",
          cwd: null,
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        hasAppTools: true,
      });

      assert.equal(params.collaborationMode?.mode, "plan");
      assert.include(
        params.collaborationMode?.settings.developer_instructions ?? "",
        "request_user_input",
      );
    }),
  );

  it.effect("keeps Codex in plan mode without referencing unavailable Nodex MCP tools", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-plan-without-nodex-mcp",
        codexInput: [{ type: "text", text: "plan this task" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "plan",
          cwd: null,
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        hasAppTools: false,
      });

      assert.equal(params.collaborationMode?.mode, "plan");
      assert.notProperty(params.collaborationMode?.settings, "developer_instructions");
    }),
  );

  it.effect("keeps concurrent Codex Threads on their selected Fast and Standard tiers", () =>
    Effect.gen(function* () {
      const requests = yield* Effect.all(
        ["fast", "default"].map((serviceTier) =>
          CodexAdapterV2.buildCodexTurnStartParams({
            nativeThreadId: `native-${serviceTier}`,
            codexInput: [{ type: "text", text: "Continue" }],
            runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6-sol",
              options: [{ id: "serviceTier", value: serviceTier }],
            },
          }),
        ),
        { concurrency: 2 },
      );
      assert.deepEqual(
        requests.map(({ threadId, model, serviceTier }) => ({ threadId, model, serviceTier })),
        [
          { threadId: "native-fast", model: "gpt-6-sol", serviceTier: "fast" },
          { threadId: "native-default", model: "gpt-6-sol", serviceTier: "default" },
        ],
      );
    }),
  );

  it.effect("compiles per-turn Codex model options and cwd from their owning inputs", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-model-options",
        codexInput: [{ type: "text", text: "test" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "plan",
          cwd: "/workspace/model-options",
          reasoningEffort: "low",
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: [
            { id: "reasoningEffort", value: "xhigh" },
            { id: "serviceTier", value: "priority" },
          ],
        },
      });

      assert.equal(params.model, "gpt-5.4");
      assert.equal(params.effort, "xhigh");
      assert.equal(params.serviceTier, "priority");
      assert.equal(params.cwd, "/workspace/model-options");
      assert.equal(params.collaborationMode?.settings.model, "gpt-5.4");
      assert.equal(params.collaborationMode?.settings.reasoning_effort, "xhigh");

      // ChatGPT token sharing rejects service tiers, so managed sessions drop a stale pick.
      const managed = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-model-options",
        codexInput: [{ type: "text", text: "test" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace/model-options",
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: [{ id: "serviceTier", value: "priority" }],
        },
        omitServiceTier: true,
      });
      assert.equal(managed.serviceTier, undefined);
    }),
  );
});

describe("CodexAdapterV2 process spawning", () => {
  it("adds host tools and the application server beside the user's own MCP servers", () => {
    const threadId = ThreadId.make("thread-codex-mcp");
    const mcpSession = {
      environmentId: EnvironmentId.make("environment-codex-mcp"),
      threadId,
      providerSessionId: "mcp-session-codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer secret-codex-token",
      browserToolsAvailable: true,
    };

    assert.deepEqual(
      CodexAdapterV2.codexThreadRuntimeParams({
        mcpSession,
        modelSelection: { model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace/thread-codex-mcp",
        },
        hostConfig: {
          "mcp_servers.node_repl": { command: "/desktop/node", args: ["repl.js"] },
          // A host cannot take over the application server or the thread's own settings.
          "mcp_servers.nodex_app": { url: "http://host.invalid/mcp" },
          "tools.update_plan.enabled": true,
        },
      }),
      {
        cwd: "/workspace/thread-codex-mcp",
        model: "gpt-5.4",
        config: {
          "mcp_servers.node_repl": { command: "/desktop/node", args: ["repl.js"] },
          "tools.update_plan.enabled": false,
          "mcp_servers.nodex_app": {
            url: "http://127.0.0.1:43123/mcp",
            tool_timeout_sec: 3670,
            http_headers: {
              Authorization: "Bearer secret-codex-token",
            },
          },
        },
      },
    );
  });

  it.effect("resolves Windows command shims through the shared spawn policy", () =>
    Effect.gen(function* () {
      const command = yield* CodexAdapterV2.makeCodexAppServerSpawnCommand({
        command: "codex",
        args: ["app-server", "argument with spaces"],
        cwd: "C:\\workspace",
        env: { CUSTOM: "1" },
        extendEnv: true,
      });

      assert.isTrue(ChildProcess.isStandardCommand(command));
      if (!ChildProcess.isStandardCommand(command)) {
        return;
      }
      assert.equal(command.command, '^"C:\\npm\\codex.cmd^"');
      assert.deepEqual(command.args, ['^"app-server^"', '^"argument^ with^ spaces^"']);
      assert.equal(command.options.shell, true);
      assert.equal(command.options.cwd, "C:\\workspace");
      assert.deepEqual(command.options.env, { CUSTOM: "1" });
      assert.equal(command.options.extendEnv, true);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, {
        PATH: "C:\\Windows\\System32",
        HOST_ONLY: "1",
      }),
      Effect.provideService(SpawnExecutableResolution, (_command, _platform, environment) => {
        assert.equal(environment.HOST_ONLY, "1");
        assert.equal(environment.CUSTOM, "1");
        return "C:\\npm\\codex.cmd";
      }),
    ),
  );

  it.effect("uses direct execution for native executables", () =>
    Effect.gen(function* () {
      const command = yield* CodexAdapterV2.makeCodexAppServerSpawnCommand({
        command: "codex.exe",
        args: ["app-server"],
      });

      assert.isTrue(ChildProcess.isStandardCommand(command));
      if (!ChildProcess.isStandardCommand(command)) {
        return;
      }
      assert.equal(command.command, "C:\\bin\\codex.exe");
      assert.deepEqual(command.args, ["app-server"]);
      assert.equal(command.options.shell, false);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(SpawnExecutableResolution, () => "C:\\bin\\codex.exe"),
    ),
  );

  it.effect("launches the app-server with the configured launch arguments", () =>
    Effect.gen(function* () {
      const spawnedArgs: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args);
        return Effect.fail(
          PlatformError.systemError({ _tag: "NotFound", module: "ChildProcess", method: "spawn" }),
        );
      });
      const factory = yield* CodexAdapterV2.CodexAppServerClientFactory.pipe(
        Effect.provide(CodexAdapterV2.layerAppServerClientFactory),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(
          ProviderEventLoggers.ProviderEventLoggers,
          ProviderEventLoggers.NoOpProviderEventLoggers,
        ),
      );
      const open = (environment: NodeJS.ProcessEnv) =>
        factory
          .open({
            instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
            threadId: ThreadId.make("thread-launch-args"),
            providerSessionId: ProviderSessionId.make("provider-session-launch-args"),
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: "/workspace",
            }),
            settings: {
              ...DEFAULT_CODEX_SETTINGS,
              launchArgs: " --strict-config -c model_reasoning_summary=detailed ",
            },
            environment,
          })
          .pipe(Effect.scoped, Effect.exit);

      yield* open({});
      yield* open({ NODEX_CODEX_LAUNCH_ARGS: " --enable env-feature " });

      assert.deepEqual(spawnedArgs, [
        ["app-server", "--strict-config", "-c", "model_reasoning_summary=detailed"],
        ["app-server", "--enable", "env-feature"],
      ]);
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("expands ~ in the configured binary path before spawning", () =>
    Effect.gen(function* () {
      const spawnedCommands: Array<string> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) spawnedCommands.push(command.command);
        return Effect.fail(
          PlatformError.systemError({ _tag: "NotFound", module: "ChildProcess", method: "spawn" }),
        );
      });
      const path = yield* Path.Path;
      const adapter = yield* CodexAdapterV2.createCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        displayName: undefined,
        environment: [],
        enabled: true,
        config: { ...DEFAULT_CODEX_SETTINGS, binaryPath: "~/bin/codex" },
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            CodexAdapterV2.layerAppServerClientFactory,
            ServerConfig.layerTest(process.cwd(), { prefix: "nodex_appx-binary-home-" }),
          ),
        ),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(
          ProviderEventLoggers.ProviderEventLoggers,
          ProviderEventLoggers.NoOpProviderEventLoggers,
        ),
      );

      yield* adapter
        .openSession({
          threadId: ThreadId.make("thread-binary-home"),
          providerSessionId: ProviderSessionId.make("provider-session-binary-home"),
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        })
        .pipe(Effect.scoped, Effect.exit);

      assert.deepEqual(spawnedCommands, [path.join(NodeOS.homedir(), "bin", "codex")]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
  );
});

describe("CodexAdapterV2 dynamic tool projection", () => {
  it.effect("uses the CUA call title while leaving other MCP titles as tool arguments", () =>
    Effect.gen(function* () {
      const call = {
        type: "mcpToolCall" as const,
        id: "inspect",
        server: "cua_repl",
        tool: "js",
        status: "completed" as const,
        arguments: {
          code: "await game.getAXStateAndScreenshot();",
          title: "Inspect Saga music screen",
        },
        result: { content: [] },
      };
      assert.equal(
        (yield* CodexAdapterV2.projectCodexDynamicToolItem(call)).title,
        "Inspect Saga music screen",
      );
      assert.equal(
        (yield* CodexAdapterV2.projectCodexDynamicToolItem({ ...call, arguments: { title: "  " } }))
          .title,
        "js",
      );
      assert.equal(
        (yield* CodexAdapterV2.projectCodexDynamicToolItem({ ...call, server: "github" })).title,
        "js",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["inProgress", "completed", "failed"] as const)(
    "presents ordinary MCP calls when %s",
    (status) =>
      Effect.gen(function* () {
        const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
          type: "mcpToolCall",
          id: "weather-call",
          server: "weather",
          tool: "get_weather",
          status,
          arguments: { city: "Berlin" },
        });
        assert.equal(projection.title, "get weather");
        assert.deepEqual(projection.toolSource, {
          key: "mcp:weather",
          name: "weather",
          kind: "integration",
        });
        assert.deepEqual(projection.input, { city: "Berlin" });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses Codex connector names without reading a display title from arguments", () =>
    Effect.gen(function* () {
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        type: "mcpToolCall",
        id: "connector-call",
        server: "_apps",
        tool: "connector_get_weather",
        status: "completed",
        arguments: { title: "Argument, not display metadata" },
        appContext: {
          connectorId: "weather-app",
          appName: "Weather",
          actionName: "Check weather",
        },
        result: {
          content: [],
          _meta: { source: { logoUrl: "https://example.com/weather.png" } },
        },
      });
      assert.equal(projection.title, "Check weather");
      assert.equal(projection.toolSource?.name, "Weather");
      assert.deepEqual(projection.toolIcon, {
        _tag: "themed-logo",
        logoUrl: "https://example.com/weather.png",
      });
      assert.deepEqual(projection.toolSource?.icon, projection.toolIcon);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves native browser and app icons alongside MCP tool output", () =>
    Effect.gen(function* () {
      const browser = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        type: "mcpToolCall",
        id: "browser",
        server: "browser",
        tool: "open",
        status: "completed",
        arguments: {},
        result: {
          content: [],
          _meta: {
            "codex/toolSurface": {
              kind: "browserUse",
              browserFamily: "Chrome",
              screenshot: {
                pageUrl: "https://example.com/docs",
                faviconUrl: "https://example.com/icon.png",
              },
            },
          },
        },
      });
      assert.equal(browser.toolSurface, "browser");
      assert.deepEqual(browser.toolIcon, {
        _tag: "website",
        pageUrl: "https://example.com/docs",
        faviconUrl: "https://example.com/icon.png",
      });
      assert.equal(browser.toolSource?.name, "Chrome");
      const app = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        type: "mcpToolCall",
        id: "app",
        server: "computer",
        tool: "click",
        status: "completed",
        arguments: {},
        result: {
          content: [],
          _meta: {
            "codex/toolSurface": {
              kind: "computerUse",
              app: { kind: "appId", appId: "com.apple.finder" },
            },
          },
        },
      });
      assert.deepEqual(app.toolIcon, {
        _tag: "native-app",
        app: { _tag: "app-id", appId: "com.apple.finder" },
      });
      assert.equal(app.toolSource?.name, "Finder");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves MCP arguments and prefers structured output", () =>
    Effect.gen(function* () {
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        type: "mcpToolCall",
        id: "call-create-threads",
        server: "nodex_app",
        tool: "create_threads",
        status: "completed",
        arguments: {
          threads: [{ title: "Fixture child", prompt: "fixture child prompt" }],
        },
        result: {
          content: [{ type: "text", text: '{"threads":[{"threadId":"thread:mcp:fixture:0"}]}' }],
          structuredContent: {
            threads: [{ threadId: "thread:mcp:fixture:0" }],
          },
        },
      });

      assert.deepEqual(
        { ...projection, mcpToolCall: undefined },
        {
          mcpToolCall: undefined,
          toolName: "nodex_app.create_threads",
          input: {
            threads: [{ title: "Fixture child", prompt: "fixture child prompt" }],
          },
          output: {
            threads: [{ threadId: "thread:mcp:fixture:0" }],
          },
          status: "completed",
        },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("retains complete MCP content and metadata alongside structured output", () =>
    Effect.gen(function* () {
      const call = {
        type: "mcpToolCall" as const,
        id: "native-js-call",
        server: "node_repl",
        tool: "js",
        status: "completed" as const,
        arguments: { title: "Inspect page", code: "capture()" },
        result: {
          content: [
            { type: "text", text: "Captured page" },
            { type: "image", mimeType: "image/png", data: "AQID" },
          ],
          structuredContent: { width: 1200 },
          _meta: { "codex/toolSurface": { kind: "browser", browser: "chrome" } },
          extension: { preserved: true },
        },
      };
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem(call);
      assert.deepEqual(projection.mcpToolCall, call);
      assert.equal(projection.output, undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves namespaced dynamic tool output", () =>
    Effect.gen(function* () {
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        type: "dynamicToolCall",
        id: "call-dynamic",
        namespace: "workspace",
        tool: "inspect",
        status: "failed",
        arguments: { path: "package.json" },
        contentItems: [{ type: "inputText", text: "inspection failed" }],
        success: false,
      });

      assert.deepEqual(projection, {
        toolName: "workspace.inspect",
        input: { path: "package.json" },
        output: [{ type: "inputText", text: "inspection failed" }],
        status: "failed",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("CodexAdapterV2 native protocol logging", () => {
  it.effect("logs decoded app-server frames once with credentials redacted", () =>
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
      const protocolLogger = CodexAdapterV2.makeCodexAppServerProtocolLogger({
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
          method: "thread/event",
          params: {
            id: "evt-1",
            http_headers: { Authorization: "Bearer secret-codex-token" },
            usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
          },
        },
      });
      yield* protocolLogger({
        direction: "incoming",
        stage: "raw",
        payload:
          '{"method":"thread/event","params":{"http_headers":{"Authorization":"Bearer secret-codex-token"}}}\n',
      });

      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.threadId, threadId);
      assert.deepEqual(writes[0]?.event, {
        provider: "codex",
        protocol: "codex.app-server",
        kind: "protocol",
        providerSessionId,
        event: {
          direction: "incoming",
          stage: "decoded",
          payload: {
            method: "thread/event",
            params: {
              id: "evt-1",
              http_headers: { Authorization: "[REDACTED]" },
              usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
            },
          },
        },
      });
    }),
  );

  it.effect("filters streaming frames before redaction without losing decode failures", () =>
    Effect.gen(function* () {
      const writes: Array<unknown> = [];
      const protocolLogger = CodexAdapterV2.makeCodexAppServerProtocolLogger({
        nativeEventLogger: {
          filePath: "/tmp/events.log",
          write: (event) =>
            Effect.sync(() => {
              writes.push(event);
            }),
          close: () => Effect.void,
        },
        threadId: ThreadId.make("thread-1"),
        providerSessionId: ProviderSessionId.make("provider-session-1"),
      });
      assert.exists(protocolLogger);
      if (protocolLogger === undefined) return;

      yield* protocolLogger({
        direction: "incoming",
        stage: "decoded",
        payload: {
          method: "item/agentMessage/delta",
          get params() {
            throw new Error("delta must not be copied");
          },
        },
      });
      yield* protocolLogger({
        direction: "incoming",
        stage: "raw",
        get payload() {
          throw new Error("raw frame must not be parsed");
        },
      });
      yield* protocolLogger({
        direction: "incoming",
        stage: "decode_failed",
        payload: { operation: "decode", method: "turn/completed", issueCount: 1 },
      });

      assert.equal(writes.length, 1);
      assert.nestedPropertyVal(writes[0], "event.stage", "decode_failed");
      assert.nestedPropertyVal(writes[0], "event.payload.method", "turn/completed");
    }),
  );

  it.effect("retains redacted failures when large payloads are summarized", () =>
    Effect.gen(function* () {
      const writes: Array<unknown> = [];
      const protocolLogger = CodexAdapterV2.makeCodexAppServerProtocolLogger({
        nativeEventLogger: {
          filePath: "/tmp/events.log",
          write: (event) =>
            Effect.sync(() => {
              writes.push(event);
            }),
          close: () => Effect.void,
        },
        threadId: ThreadId.make("thread-1"),
        providerSessionId: ProviderSessionId.make("provider-session-1"),
      });
      assert.exists(protocolLogger);
      if (protocolLogger === undefined) return;

      yield* protocolLogger({
        direction: "incoming",
        stage: "decoded",
        payload: {
          method: "error",
          params: {
            threadId: "native-thread",
            turnId: "native-turn",
            error: {
              code: "unauthorized",
              message: '{"message":"Unauthorized","Authorization":"Bearer secret-token"}',
            },
            history: "x".repeat(128 * 1_024),
          },
        },
      });

      const serialized = encodeUnknownJson(writes);
      assert.equal(writes.length, 1);
      assert.isBelow(serialized.length, 2_048);
      assert.notInclude(serialized, "secret-token");
      assert.include(serialized, "[REDACTED]");
      assert.nestedPropertyVal(writes[0], "event.payload.params.error.code", "unauthorized");
      assert.nestedPropertyVal(writes[0], "event.payload.params.turnId", "native-turn");
    }),
  );
});

describe("CodexAdapterV2 rollback mapping", () => {
  it.effect("derives native rollback count from durable provider turns", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const providerThreadId = ProviderThreadId.make("provider-thread-codex-rollback");
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver: CodexAdapterV2.CODEX_DRIVER_KIND,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: ProviderSessionId.make("provider-session-codex-rollback"),
        appThreadId: ThreadId.make("thread-codex-rollback"),
        ownerNodeId: null,
        nativeThreadRef: {
          driver: CodexAdapterV2.CODEX_DRIVER_KIND,
          nativeId: "native-thread-codex-rollback",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 3,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const providerTurn = (
        id: string,
        ordinal: number,
        status: OrchestrationV2ProviderTurn["status"],
      ): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(id),
        providerThreadId,
        nodeId: NodeId.make(`node-${id}`),
        runAttemptId: RunAttemptId.make(`run-attempt-${id}`),
        nativeTurnRef: {
          driver: CodexAdapterV2.CODEX_DRIVER_KIND,
          nativeId: `native-${id}`,
          strength: "strong",
        },
        ordinal,
        status,
        startedAt: now,
        completedAt: status === "running" || status === "pending" ? null : now,
      });
      const firstTurn = providerTurn("provider-turn-first", 1, "completed");
      const secondTurn = providerTurn("provider-turn-second", 2, "completed");
      const runningTurn = providerTurn("provider-turn-running", 3, "running");
      const interruptedTurn = providerTurn("provider-turn-interrupted", 4, "interrupted");
      // `/goal` control turns never reached Codex, so revert must not count them.
      const goalCommandTurn = {
        ...providerTurn("provider-turn-goal-command", 5, "completed"),
        nativeTurnRef: null,
      };

      const numTurns = yield* CodexAdapterV2.resolveCodexRollbackTurnCount({
        providerThread,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint-first"),
          appRunOrdinal: 1,
          providerTurn: firstTurn,
        },
        providerThreadTurns: [goalCommandTurn, interruptedTurn, runningTurn, secondTurn, firstTurn],
      });

      assert.equal(numTurns, 2);
    }),
  );
});

describe("CodexAdapterV2 fork boundary", () => {
  const providerThreadId = ProviderThreadId.make("provider-thread-codex-fork-boundary");
  const makeProviderThread = (now: DateTime.Utc): OrchestrationV2ProviderThread => ({
    id: providerThreadId,
    driver: CodexAdapterV2.CODEX_DRIVER_KIND,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: ProviderSessionId.make("provider-session-codex-fork-boundary"),
    appThreadId: ThreadId.make("thread-codex-fork-boundary"),
    ownerNodeId: null,
    nativeThreadRef: {
      driver: CodexAdapterV2.CODEX_DRIVER_KIND,
      nativeId: "native-thread-codex-fork-boundary",
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  });
  const makeProviderTurn = (
    id: string,
    ordinal: number,
    nativeId: string | null,
    now: DateTime.Utc,
  ): OrchestrationV2ProviderTurn => ({
    id: ProviderTurnId.make(id),
    providerThreadId,
    nodeId: NodeId.make(`node-${id}`),
    runAttemptId: RunAttemptId.make(`run-attempt-${id}`),
    nativeTurnRef:
      nativeId === null
        ? { driver: CodexAdapterV2.CODEX_DRIVER_KIND, nativeId: null, strength: "none" }
        : { driver: CodexAdapterV2.CODEX_DRIVER_KIND, nativeId, strength: "strong" },
    ordinal,
    status: "completed",
    startedAt: now,
    completedAt: now,
  });

  it.effect("resolves the selected provider turn to an inclusive native fork boundary", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const firstTurn = makeProviderTurn("provider-turn-first", 1, "native-turn-first", now);
      const secondTurn = makeProviderTurn("provider-turn-second", 2, "native-turn-second", now);

      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [firstTurn, secondTurn],
        providerTurnId: firstTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });

      assert.deepEqual(boundary, {
        lastTurnId: "native-turn-first",
        rollbackTurnCount: 0,
      });
    }),
  );

  it.effect("resolves the latest source turn to a native fork boundary without rollback", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const firstTurn = makeProviderTurn("provider-turn-first", 1, "native-turn-first", now);
      const secondTurn = makeProviderTurn("provider-turn-second", 2, "native-turn-second", now);

      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [firstTurn, secondTurn],
        providerTurnId: secondTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });

      assert.deepEqual(boundary, {
        lastTurnId: "native-turn-second",
        rollbackTurnCount: 0,
      });
    }),
  );

  it.effect("keeps the rollback-count fallback when the boundary turn lacks a native id", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const firstTurn = makeProviderTurn("provider-turn-first", 1, null, now);
      const secondTurn = makeProviderTurn("provider-turn-second", 2, "native-turn-second", now);

      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [firstTurn, secondTurn],
        providerTurnId: firstTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });

      assert.deepEqual(boundary, { lastTurnId: undefined, rollbackTurnCount: 1 });
    }),
  );

  it.effect("uses the persisted rollback count without materializing later provider turns", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const boundaryTurn = makeProviderTurn("provider-turn-first", 1, null, now);
      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [boundaryTurn],
        sourceRollbackTurnCount: 1000,
        providerTurnId: boundaryTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });
      assert.deepEqual(boundary, { lastTurnId: undefined, rollbackTurnCount: 1000 });
      const native = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [
          {
            ...boundaryTurn,
            nativeTurnRef: {
              driver: CodexAdapterV2.CODEX_DRIVER_KIND,
              nativeId: "native-boundary",
              strength: "strong",
            },
          },
        ],
        sourceRollbackTurnCount: 1000,
        providerTurnId: boundaryTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });
      assert.deepEqual(native, { lastTurnId: "native-boundary", rollbackTurnCount: 0 });
    }),
  );

  it.effect("keeps the rollback-count fallback when the boundary turn has no native ref", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const firstTurn: OrchestrationV2ProviderTurn = {
        ...makeProviderTurn("provider-turn-first", 1, "native-turn-first", now),
        nativeTurnRef: null,
      };
      const secondTurn = makeProviderTurn("provider-turn-second", 2, "native-turn-second", now);

      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        sourceProviderTurns: [firstTurn, secondTurn],
        providerTurnId: firstTurn.id,
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });

      assert.deepEqual(boundary, { lastTurnId: undefined, rollbackTurnCount: 1 });
    }),
  );

  it.effect("forks at head without a boundary when no provider turn is selected", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;

      const boundary = yield* CodexAdapterV2.resolveCodexForkBoundary({
        sourceProviderThread: makeProviderThread(now),
        targetThreadId: ThreadId.make("thread-codex-fork-target"),
      });

      assert.deepEqual(boundary, { lastTurnId: undefined, rollbackTurnCount: 0 });
    }),
  );

  it.effect("fails with a typed error when the selected source turn is missing", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const firstTurn = makeProviderTurn("provider-turn-first", 1, "native-turn-first", now);

      const error = yield* Effect.flip(
        CodexAdapterV2.resolveCodexForkBoundary({
          sourceProviderThread: makeProviderThread(now),
          sourceProviderTurns: [firstTurn],
          providerTurnId: ProviderTurnId.make("provider-turn-missing"),
          targetThreadId: ThreadId.make("thread-codex-fork-target"),
        }),
      );

      assert.instanceOf(error, ProviderAdapter.ProviderAdapterForkThreadError);
      assert.include(String(error.cause), "provider-turn-missing");
    }),
  );
});

describe("CodexAdapterV2 skill mentions", () => {
  it("sends currency-sigil skill mentions as the $ mention Codex parses", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["€review do it", "$review do it"],
      ["£ship", "$ship"],
      ["please ¥review this diff", "please $review this diff"],
      ["first line\n₹ship it", "first line\n$ship it"],
      ["𑿝review then €2spec", "$review then $2spec"],
      ["$review", "$review"],
      ["costs €20", "costs €20"],
      ["€5k", "€5k"],
      ["budget €100M or €1e6", "budget €100M or €1e6"],
      ["5€review", "5€review"],
    ];
    for (const [text, expected] of cases) {
      assert.equal(CodexAdapterV2.codexSkillMentionText(text), expected, text);
    }
  });
});

describe("CodexAdapterV2 background command detail", () => {
  it("summarizes command, exit code, and output tail", () => {
    assert.equal(
      CodexAdapterV2.codexBackgroundCommandDetail({
        command: "sleep 20 && echo CODEX_BG_WAKE_DONE",
        exitCode: 0,
        aggregatedOutput: "CODEX_BG_WAKE_DONE\n",
      }),
      "Background command completed (exit 0): sleep 20 && echo CODEX_BG_WAKE_DONE\n\n" +
        "Output tail:\nCODEX_BG_WAKE_DONE",
    );
  });

  it("omits the output section and exit code when absent", () => {
    assert.equal(
      CodexAdapterV2.codexBackgroundCommandDetail({
        command: "sleep 20",
        exitCode: null,
        aggregatedOutput: null,
      }),
      "Background command completed: sleep 20",
    );
  });

  it("truncates long commands and keeps only the output tail", () => {
    const detail = CodexAdapterV2.codexBackgroundCommandDetail({
      command: "x".repeat(300),
      exitCode: 1,
      aggregatedOutput: `${"y".repeat(2000)}TAIL`,
    });
    assert.include(detail, `(exit 1): ${"x".repeat(200)}...`);
    assert.include(detail, "Output tail:\n...");
    assert.include(detail, "TAIL");
    assert.notInclude(detail, "y".repeat(1001));
  });
});

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeCodexTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: "Codex continuation test",
    providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
    modelSelection: CODEX_TEST_MODEL_SELECTION,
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

function makeCodexTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    appThread: makeCodexTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: [],
    },
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
  };
}

function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
}): Record<string, unknown> {
  const terminal =
    input.status === "completed" || input.status === "interrupted" || input.status === "failed";
  return {
    id: input.id,
    items: [],
    itemsView: "notLoaded",
    status: input.status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: null,
  };
}

function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  /** Text the adapter should send, when it differs from what the user typed. */
  readonly sentPrompt?: string;
  readonly serverVersion?: string;
  readonly effort?: string;
  readonly serviceTier?: string;
}): Array<CodexReplay.CodexAppServerReplayEntry> {
  return [
    {
      type: "expect_outbound",
      label: "initialize",
      frame: {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "nodex", title: "Nodex", version: packageJson.version },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "initialize",
      frame: {
        id: 1,
        result: {
          userAgent: `Nodex/${input.serverVersion ?? "0.156.1"}`,
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    },
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    {
      type: "expect_outbound",
      label: "thread/start",
      frame: {
        id: 2,
        method: "thread/start",
        params: { config: CodexAdapterV2.CODEX_THREAD_CONFIG },
      },
    },
    {
      type: "emit_inbound",
      label: "thread/start",
      frame: {
        id: 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            forkedFromId: null,
            preview: "",
            ephemeral: false,
            modelProvider: "openai",
            createdAt: 1782622440,
            updatedAt: 1782622440,
            status: { type: "idle" },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
            cwd: "/workspace",
            cliVersion: "0.144.0",
            source: "vscode",
            threadSource: null,
            agentNickname: null,
            agentRole: null,
            gitInfo: null,
            name: null,
            turns: [],
          },
          model: "gpt-5.4",
          modelProvider: "openai",
          serviceTier: null,
          cwd: "/workspace",
          instructionSources: [],
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          reasoningEffort: "medium",
        },
      },
    },
    {
      type: "expect_outbound",
      label: "turn/start",
      frame: {
        id: 3,
        method: "turn/start",
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: "text", text: input.sentPrompt ?? input.prompt }],
          cwd: "/workspace",
          model: "gpt-5.4",
          approvalPolicy: "never",
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          ...(input.serviceTier === undefined ? {} : { serviceTier: input.serviceTier }),
          approvalsReviewer: "user",
          sandboxPolicy: { type: "dangerFullAccess" },
          summary: "detailed",
        },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/start",
      frame: {
        id: 3,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }) },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/started",
      frame: {
        method: "turn/started",
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }),
        },
      },
    },
  ];
}

function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>;
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.144.0",
    scenario: input.scenario,
    entries: input.entries,
  };
}

function withReplayRequestId(
  entry: CodexReplay.CodexAppServerReplayEntry,
  id: number,
): CodexReplay.CodexAppServerReplayEntry {
  return entry.type !== "runtime_exit" && Predicate.isObject(entry.frame) && "id" in entry.frame
    ? { ...entry, frame: { ...entry.frame, id } }
    : entry;
}

describe("CodexAdapterV2 session initialize", () => {
  const openReplaySession = (
    transcript: CodexReplay.CodexAppServerReplayTranscript,
    beforeEmitInbound?: CodexReplay.CodexAppServerReplayDriver["beforeEmitInbound"],
    runtimeMode = CODEX_TEST_RUNTIME_POLICY.runtimeMode,
  ) =>
    Effect.gen(function* () {
      const driver = yield* CodexReplay.makeReplayDriver(
        transcript,
        beforeEmitInbound === undefined ? {} : { beforeEmitInbound },
      );
      let initializeRequests = 0;
      const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CODEX_SETTINGS,
        environment: {},
        clientFactory: {
          open: (openInput) =>
            Layer.build(CodexReplay.layerReplayWithDriver(driver)).pipe(
              Effect.flatMap((context) =>
                Effect.service(CodexClient.CodexAppServerClient).pipe(Effect.provide(context)),
              ),
              Effect.map(
                (client) =>
                  ({
                    ...client,
                    request: (method, params) =>
                      Effect.sync(() => {
                        if (method === "initialize") initializeRequests++;
                      }).pipe(Effect.andThen(client.request(method, params))),
                  }) satisfies CodexClient.CodexAppServerClient["Service"],
              ),
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterOpenSessionError({
                    driver: CodexAdapterV2.CODEX_DRIVER_KIND,
                    providerSessionId: openInput.providerSessionId,
                    cause,
                  }),
              ),
            ),
        },
        crypto: yield* Crypto.Crypto,
        fileSystem: yield* FileSystem.FileSystem,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        serverConfig: yield* makeReplayServerConfig(transcript.scenario).pipe(Effect.orDie),
      });
      const runtime = yield* adapter.openSession({
        threadId: ThreadId.make(`thread-${transcript.scenario}`),
        providerSessionId: ProviderSessionId.make(`provider-session-${transcript.scenario}`),
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, runtimeMode },
      });
      return {
        ensureThread: (threadId: string) =>
          runtime.ensureThread({
            threadId: ThreadId.make(threadId),
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          }),
        initializeRequests: () => initializeRequests,
        runtimeModeSwitch:
          runtime.providerSession.capabilities.sessions.supportsRuntimeModeSwitchInSession,
        replayState: Ref.get(driver.state),
      };
    });

  const replayPreamble = (nativeThreadId: string) =>
    codexReplayPreamble({ nativeThreadId, nativeTurnId: "unused", prompt: "unused" });

  for (const runtimeMode of ["approval-required", "auto"] as const) {
    for (const status of ["ready", "notConfigured", "updateRequired"] as const) {
      it.effect(
        `checks Windows sandbox readiness after initialization in ${runtimeMode}: ${status}`,
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              const transcript = makeCodexReplayTranscript({
                scenario: `windows-${runtimeMode}-${status}`,
                entries: [
                  ...replayPreamble("unused").slice(0, 3),
                  { type: "expect_outbound", frame: { id: 2, method: "windowsSandbox/readiness" } },
                  { type: "emit_inbound", frame: { id: 2, result: { status } } },
                ],
              });
              const result = yield* openReplaySession(transcript, undefined, runtimeMode).pipe(
                Effect.result,
              );
              assert.strictEqual(result._tag, status === "ready" ? "Success" : "Failure");
              if (result._tag === "Success") {
                assert.strictEqual(result.success.initializeRequests(), 1);
                assert.isFalse(result.success.runtimeModeSwitch);
              }
            }),
          ).pipe(
            Effect.provideService(HostProcess.Platform, "win32"),
            Effect.provide(
              Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
            ),
          ),
      );
    }
  }

  it.effect("opens Full access on Windows without a sandbox setup or readiness request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openReplaySession(
          makeCodexReplayTranscript({ scenario: "windows-full-access", entries: [] }),
        );
        assert.strictEqual(session.initializeRequests(), 0);
        assert.isFalse(session.runtimeModeSwitch);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("sends one initialize when two threads start on a fresh session at once", () =>
    Effect.gen(function* () {
      const initializeAwaitingResponse = yield* Deferred.make<void>();
      const releaseInitialize = yield* Deferred.make<void>();
      // The transcript allows exactly one handshake: a second `initialize`
      // frame fails the replay, as Codex rejects it with "Already initialized".
      const session = yield* openReplaySession(
        makeCodexReplayTranscript({
          scenario: "concurrent-initialize",
          entries: [
            ...replayPreamble("concurrent-first").slice(0, 5),
            ...replayPreamble("concurrent-second")
              .slice(3, 5)
              .map((entry) => withReplayRequestId(entry, 3)),
          ],
        }),
        (entry) =>
          entry.label === "initialize"
            ? Deferred.succeed(initializeAwaitingResponse, undefined).pipe(
                Effect.andThen(Deferred.await(releaseInitialize)),
              )
            : Effect.void,
      );

      const first = yield* session
        .ensureThread("thread-concurrent-first")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(initializeAwaitingResponse);
      // The second thread arrives while the handshake is still unanswered.
      const second = yield* session
        .ensureThread("thread-concurrent-second")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(releaseInitialize, undefined);

      const providerThreads = [yield* Fiber.join(first), yield* Fiber.join(second)];
      assert.equal(session.initializeRequests(), 1);
      assert.sameMembers(
        providerThreads.map((providerThread) => providerThread.nativeThreadRef?.nativeId),
        ["concurrent-first", "concurrent-second"],
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("retries initialize after a failed handshake", () =>
    Effect.gen(function* () {
      const preamble = replayPreamble("initialize-retry");
      const entries: Array<CodexReplay.CodexAppServerReplayEntry> = [
        ...preamble.slice(0, 1),
        {
          type: "emit_inbound",
          label: "initialize",
          frame: { id: 1, error: { code: -32603, message: "Codex is not ready." } },
        },
        ...preamble.slice(0, 2).map((entry) => withReplayRequestId(entry, 2)),
        ...preamble.slice(2, 3),
        ...preamble.slice(3, 5).map((entry) => withReplayRequestId(entry, 3)),
      ];
      const session = yield* openReplaySession(
        makeCodexReplayTranscript({ scenario: "initialize-retry", entries }),
      );

      const failure = yield* session.ensureThread("thread-initialize-retry").pipe(Effect.flip);
      assert.equal(failure._tag, "ProviderAdapterEnsureThreadError");
      const providerThread = yield* session.ensureThread("thread-initialize-retry");
      assert.equal(providerThread.nativeThreadRef?.nativeId, "initialize-retry");
      assert.equal(session.initializeRequests(), 2);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("completes the handshake after a caller is interrupted mid-initialize", () =>
    Effect.gen(function* () {
      const initializeAwaitingResponse = yield* Deferred.make<void>();
      const releaseInitialize = yield* Deferred.make<void>();
      const preamble = replayPreamble("initialize-interrupted");
      const session = yield* openReplaySession(
        makeCodexReplayTranscript({
          scenario: "initialize-interrupted",
          entries: [
            ...preamble.slice(0, 2),
            // Codex handled the interrupted caller's `initialize`, so it
            // rejects the next one.
            ...preamble.slice(0, 1).map((entry) => withReplayRequestId(entry, 2)),
            {
              type: "emit_inbound",
              label: "initialize-rejected",
              frame: { id: 2, error: { code: -32600, message: "Already initialized" } },
            },
            ...preamble.slice(2, 3),
            ...preamble.slice(3, 5).map((entry) => withReplayRequestId(entry, 3)),
          ],
        }),
        (entry) =>
          entry.label === "initialize"
            ? Deferred.succeed(initializeAwaitingResponse, undefined).pipe(
                Effect.andThen(Deferred.await(releaseInitialize)),
              )
            : Effect.void,
      );

      const interrupted = yield* session
        .ensureThread("thread-initialize-interrupted")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(initializeAwaitingResponse);
      yield* Fiber.interrupt(interrupted);
      yield* Deferred.succeed(releaseInitialize, undefined);

      const providerThread = yield* session.ensureThread("thread-initialize-interrupted");
      assert.equal(providerThread.nativeThreadRef?.nativeId, "initialize-interrupted");
      assert.equal(session.initializeRequests(), 2);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );
});

describe("CodexAdapterV2 post-settle continuation", () => {
  const notification = (
    label: string,
    method: string,
    params: unknown,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label,
    frame: { method, params },
  });
  const request = (id: number, method: string, params: unknown, result: unknown) =>
    [
      { type: "expect_outbound", label: method, frame: { id, method, params } },
      { type: "emit_inbound", label: method, frame: { id, result } },
    ] satisfies Array<CodexReplay.CodexAppServerReplayEntry>;

  const makeCodexReplayHarness = (
    transcript: CodexReplay.CodexAppServerReplayTranscript,
    onEvent: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<unknown> = () =>
      Effect.void,
    onRequest: (method: string, params: unknown) => Effect.Effect<void> = () => Effect.void,
    child: {
      readonly readMetadata?: Parameters<typeof withCodexReplayChildMetadata>[2];
      readonly recordedSubagent?: ProviderAdapter.ProviderAdapterV2OpenSessionInput["recordedSubagent"];
    } = {},
    transformClient?: (
      client: CodexClient.CodexAppServerClient["Service"],
    ) => CodexClient.CodexAppServerClient["Service"],
    serverConfigOverride?: ServerConfig.ServerConfig["Service"],
    continuationFailure?: ProviderContinuationRequests.ProviderContinuationQueueFull,
    audioModels?: readonly string[],
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const serverConfig =
        serverConfigOverride ??
        (yield* makeReplayServerConfig(transcript.scenario).pipe(Effect.orDie));
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const clientFactory: CodexAdapterV2.CodexAppServerClientFactoryShape = {
        open: (openInput) =>
          Layer.build(CodexReplay.layerReplay(transcript)).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CodexAdapterV2.CODEX_DRIVER_KIND,
                  providerSessionId: openInput.providerSessionId,
                  cause,
                }),
            ),
            Effect.flatMap((context) =>
              Effect.service(CodexClient.CodexAppServerClient).pipe(
                Effect.map((client) => {
                  const replay = withCodexReplayChildMetadata(
                    client,
                    transcript,
                    child.readMetadata,
                  );
                  return transformClient?.(replay) ?? replay;
                }),
                Effect.map(
                  (client) =>
                    ({
                      ...client,
                      request: (method, params) =>
                        onRequest(method, params).pipe(
                          Effect.andThen(client.request(method, params)),
                        ),
                    }) satisfies CodexClient.CodexAppServerClient["Service"],
                ),
                Effect.provide(context),
              ),
            ),
          ),
      };
      const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CODEX_SETTINGS,
        environment: {},
        clientFactory,
        ...(audioModels ? { audioModels: Effect.succeed(audioModels) } : {}),
        crypto: yield* Crypto.Crypto,
        fileSystem,
        idAllocator,
        serverConfig,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(
              Effect.andThen(
                continuationFailure === undefined ? Effect.void : Effect.fail(continuationFailure),
              ),
            ),
        },
      }).pipe(
        // These wire recordings report a macOS endpoint. Windows admission has dedicated replays.
        Effect.provideService(HostProcess.Platform, "darwin"),
      );
      const threadId = ThreadId.make(`thread-${transcript.scenario}`);
      const runtime = yield* adapter.openSession({
        threadId,
        ...(child.recordedSubagent && { recordedSubagent: child.recordedSubagent }),
        providerSessionId: ProviderSessionId.make(`provider-session-${transcript.scenario}`),
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const observationLosses: Array<ProviderAdapter.ProviderAdapterV2Observation> = [];
      const firstTerminal = yield* Deferred.make<void>();
      yield* (
        runtime.observations ??
        runtime.events.pipe(
          Stream.map((event): ProviderAdapter.ProviderAdapterV2Observation => ({
            type: "event",
            event,
          })),
        )
      ).pipe(
        Stream.runForEach((signal) => {
          if (signal.type === "observation_loss")
            return Effect.sync(() => {
              observationLosses.push(signal);
            });
          const event = signal.event;
          return Effect.sync(() => {
            events.push(event);
          }).pipe(
            Effect.andThen(
              event.type === "turn.terminal"
                ? Deferred.succeed(firstTerminal, undefined)
                : Effect.void,
            ),
            Effect.andThen(onEvent(event)),
          );
        }),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Codex adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      const subagentUpdates = () =>
        events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "subagent.updated" }
          > => event.type === "subagent.updated",
        );
      return {
        runtime,
        providerThread,
        threadId,
        serverConfig,
        events,
        continuationRequests,
        observationLosses,
        terminalEvents,
        subagentUpdates,
        hasPendingBackgroundWork,
        firstTerminal: Deferred.await(firstTerminal),
      };
    });

  it.effect.each([true, false])(
    "fences a reused native turn when its previous owner is terminal=%s",
    (terminalOwner) =>
      Effect.gen(function* () {
        const nativeThreadId = "ownership-thread";
        const nativeTurnId = "ownership-turn";
        const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Research." });
        const secondStart = preamble[5]!;
        if (secondStart.type !== "expect_outbound" || !Predicate.isObject(secondStart.frame))
          return yield* Effect.die("Missing start fixture");
        const transcript = makeCodexReplayTranscript({
          scenario: `ownership-${terminalOwner}`,
          entries: [
            ...preamble,
            {
              type: "expect_outbound",
              frame: {
                ...secondStart.frame,
                id: 4,
                params: {
                  ...(secondStart.frame.params as Record<string, unknown>),
                  input: [{ type: "text", text: "Continue." }],
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 4,
                result: { turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }) },
              },
            },
            {
              type: "emit_inbound",
              afterMs: 1000,
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const first = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("owner-1"),
          text: "Research.",
        });
        const second = {
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("owner-2"),
            text: "Continue.",
          }),
          runOrdinal: 2,
          providerTurnOrdinal: 2,
          isRunTerminal: (runId: RunId) => Effect.succeed(terminalOwner && runId === first.runId),
        };
        yield* harness.runtime.startTurn(first);
        const result = yield* Effect.exit(harness.runtime.startTurn(second));
        if (terminalOwner) assert.isTrue(Exit.isSuccess(result));
        else {
          assert.isTrue(Exit.isFailure(result));
          if (Exit.isFailure(result))
            assert.instanceOf(
              Cause.squash(result.cause),
              ProviderAdapter.ProviderTurnOwnershipConflictError,
            );
        }
        yield* TestClock.adjust("2 seconds");
        yield* harness.firstTerminal;
        const expected = terminalOwner ? second : first;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.runOrdinal),
          [expected.runOrdinal],
        );
        assert.isTrue(
          harness.events.some(
            (event) =>
              event.type === "provider_turn.updated" &&
              event.providerTurn.runAttemptId === expected.attemptId &&
              event.providerTurn.nodeId === expected.rootNodeId,
          ),
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  /** The exchange that reads one turn: its status, then, when wanted, its items alone. */
  const readTurnEntries = (input: {
    readonly id: number;
    readonly threadId: string;
    readonly turn: Record<string, unknown>;
    readonly withItems: boolean;
  }): Array<CodexReplay.CodexAppServerReplayEntry> =>
    [
      { params: { limit: 50, itemsView: "notLoaded" }, turn: { ...input.turn, items: [] } },
      ...(input.withItems
        ? [{ params: { limit: 1, itemsView: "full" }, turn: { ...input.turn, itemsView: "full" } }]
        : []),
    ].flatMap(({ params, turn }, index) => [
      {
        type: "expect_outbound" as const,
        frame: {
          id: input.id + index,
          method: "thread/turns/list",
          params: { threadId: input.threadId, sortDirection: "desc", ...params },
        },
      },
      {
        type: "emit_inbound" as const,
        frame: {
          id: input.id + index,
          result: { data: [turn], nextCursor: null, backwardsCursor: null },
        },
      },
    ]);

  it.effect.each(["inProgress", "completed", "failed"] as const)(
    "recovers a reply whose native turn is %s",
    (nativeStatus) =>
      Effect.gen(function* () {
        const nativeThreadId = "recovery-thread";
        const nativeTurnId = "recovery-turn";
        const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Research." });
        const firstStart = preamble[5]!;
        if (firstStart.type !== "expect_outbound" || !Predicate.isObject(firstStart.frame))
          return yield* Effect.die("Missing start fixture");
        const turn = {
          ...makeCodexReplayTurn({ id: nativeTurnId, status: nativeStatus }),
          items: [
            {
              type: "agentMessage",
              id: "missed-answer",
              text: "The answer Nodex missed.",
              phase: "final_answer",
              memoryCitation: null,
            },
          ],
        };
        const completed = (id: string, status: "completed" | "failed") => ({
          type: "emit_inbound" as const,
          afterMs: 1000,
          frame: {
            method: "turn/completed",
            params: { threadId: nativeThreadId, turn: makeCodexReplayTurn({ id, status }) },
          },
        });
        const read = (id: number, withItems: boolean) =>
          readTurnEntries({ id, threadId: nativeThreadId, turn, withItems });
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: `recovery-${nativeStatus}`,
            entries: [
              ...preamble,
              ...(nativeStatus === "failed"
                ? [
                    completed(nativeTurnId, "failed"),
                    {
                      type: "expect_outbound" as const,
                      frame: {
                        ...firstStart.frame,
                        id: 4,
                        params: { ...(firstStart.frame.params as object), input: [] },
                      },
                    },
                    {
                      type: "emit_inbound" as const,
                      frame: {
                        id: 4,
                        result: {
                          turn: makeCodexReplayTurn({ id: "next-turn", status: "inProgress" }),
                        },
                      },
                    },
                    completed("next-turn", "completed"),
                  ]
                : // Codex refuses empty input while a turn runs, so none may be sent.
                  [
                    ...read(4, false),
                    ...read(5, true),
                    ...(nativeStatus === "inProgress"
                      ? [completed(nativeTurnId, "completed")]
                      : []),
                  ]),
            ],
          }),
        );
        const first = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("recovery-attempt-1"),
          text: "Research.",
        });
        yield* harness.runtime.startTurn(first);
        if (nativeStatus === "failed") {
          yield* TestClock.adjust("2 seconds");
          yield* harness.firstTerminal;
        }
        const recovery = {
          ...first,
          attemptId: RunAttemptId.make("recovery-attempt-2"),
          providerTurnOrdinal: 2,
          continuation: "empty" as const,
        };
        yield* harness.runtime.startTurn(recovery);
        // The attempt that takes a turn back learns that it missed output, and asks for it.
        yield* TestClock.adjust("10 millis");
        assert.lengthOf(harness.observationLosses, nativeStatus === "failed" ? 0 : 1);
        const replayed =
          nativeStatus === "failed"
            ? []
            : (yield* harness.runtime.reconcileTurnByAttempt!({
                providerThread: harness.providerThread,
                attemptId: recovery.attemptId,
                outputMissed: true,
                sinceTurnId: null,
              })).events;
        yield* TestClock.adjust("2 seconds");
        const providerTurnId = IdAllocator.derive.providerTurn({
          driver: CodexAdapterV2.CODEX_DRIVER_KIND,
          nativeTurnId: nativeStatus === "failed" ? "next-turn" : nativeTurnId,
        });
        const heard = () => [...harness.events, ...replayed];
        const lastTerminal = () => heard().findLast((event) => event.type === "turn.terminal");
        yield* awaitUntil(
          () => lastTerminal()?.providerTurnId === providerTurnId,
          "the recovered turn to end",
        );
        assert.equal(lastTerminal()?.status, "completed");
        assert.isTrue(
          heard().some(
            (event) =>
              event.type === "provider_turn.updated" &&
              event.providerTurn.id === providerTurnId &&
              event.providerTurn.runAttemptId === recovery.attemptId &&
              event.providerTurn.status ===
                (nativeStatus === "completed" ? "completed" : "running"),
          ),
        );
        assert.equal(
          heard().filter(
            (event) =>
              event.type === "message.updated" && event.message.text === "The answer Nodex missed.",
          ).length,
          nativeStatus === "failed" ? 0 : 1,
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([
    { listing: "another turn", thread: "idle", expected: "unknown" },
    { listing: "another turn", thread: "active", expected: "active" },
    { listing: "refused", thread: "active", expected: "active" },
    { listing: "refused", thread: "finished", expected: "completed" },
    { listing: "overloaded", thread: "active", expected: "no answer" },
  ] as const)(
    "reconciles a turn missing from a listing ($listing) of a thread that is $thread as $expected",
    ({ listing, thread, expected }) =>
      Effect.gen(function* () {
        const nativeThreadId = "missing-snapshot-thread";
        const nativeTurnId = "missing-snapshot-turn";
        const attemptId = RunAttemptId.make("missing-snapshot-attempt");
        const [listRequest, listed] = readTurnEntries({
          id: 4,
          threadId: nativeThreadId,
          turn: makeCodexReplayTurn({ id: "other-turn", status: "completed" }),
          withItems: false,
        });
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: `missing-turn-${listing}-${thread}`,
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Research." }),
              ...(thread === "finished"
                ? [
                    {
                      type: "emit_inbound" as const,
                      frame: {
                        method: "turn/completed",
                        params: {
                          threadId: nativeThreadId,
                          turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                        },
                      },
                    },
                  ]
                : []),
              listRequest!,
              listing === "another turn"
                ? listed!
                : {
                    type: "emit_inbound",
                    frame: {
                      id: 4,
                      error:
                        listing === "refused"
                          ? {
                              code: -32600,
                              message: "ephemeral threads do not support thread/turns/list",
                            }
                          : { code: -32001, message: "Server overloaded; retry later." },
                    },
                  },
              ...(thread === "finished" || listing === "overloaded"
                ? []
                : [
                    {
                      type: "expect_outbound" as const,
                      frame: {
                        id: 5,
                        method: "thread/read",
                        params: { threadId: nativeThreadId, includeTurns: false },
                      },
                    },
                    {
                      type: "emit_inbound" as const,
                      frame: {
                        id: 5,
                        result: { thread: { id: nativeThreadId, status: { type: thread } } },
                      },
                    },
                  ]),
            ],
          }),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId,
            text: "Research.",
          }),
        );
        if (thread === "finished") yield* harness.firstTerminal;
        const answer = yield* harness.runtime.reconcileTurnByAttempt!({
          providerThread: harness.providerThread,
          attemptId,
        }).pipe(Effect.option);
        if (expected === "no answer") return assert.isTrue(Option.isNone(answer));
        const result = Option.getOrThrow(answer);
        assert.equal(result.status, expected);
        assert.equal(result.outputUnavailable, expected === "unknown" ? undefined : true);
        assert.deepEqual(
          result.events.map((event) => event.type),
          expected === "completed" ? ["provider_turn.updated", "turn.terminal"] : [],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "normalizes a reconciled Codex snapshot exactly like completed item notifications",
    () =>
      Effect.gen(function* () {
        const nativeThreadId = "snapshot-thread";
        const nativeTurnId = "snapshot-turn";
        const item = {
          type: "agentMessage",
          id: "snapshot-answer",
          text: "Recovered answer.",
          phase: "final_answer",
          memoryCitation: null,
        };
        const nativeItems = [
          {
            type: "reasoning",
            id: "snapshot-reasoning",
            summary: ["Checking the workspace."],
            content: [],
          },
          {
            type: "commandExecution",
            id: "snapshot-command",
            command: "pwd",
            cwd: "/workspace",
            processId: null,
            source: "agent",
            status: "completed",
            commandActions: [],
            aggregatedOutput: "/workspace",
            exitCode: 0,
            durationMs: 1,
          },
          {
            type: "agentMessage",
            id: "snapshot-question",
            text: "Which branch?",
            delivery: "async",
            questions: [{ title: "Which branch?" }],
          },
          item,
        ];
        const collect = (snapshot: boolean) =>
          Effect.gen(function* () {
            const preamble = codexReplayPreamble({
              nativeThreadId,
              nativeTurnId,
              prompt: "Research.",
            });
            const turn = {
              ...makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
              items: nativeItems,
              itemsView: "full",
            };
            const transcript = makeCodexReplayTranscript({
              scenario: `snapshot-${snapshot}`,
              entries: [
                ...preamble,
                ...(snapshot
                  ? // A newer turn exists, so this one's items are read from where the newer page ends.
                    [
                      {
                        params: { limit: 50, itemsView: "notLoaded" },
                        data: [
                          makeCodexReplayTurn({ id: "newer-turn", status: "completed" }),
                          makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                        ],
                        nextCursor: null,
                      },
                      {
                        params: { limit: 1, itemsView: "notLoaded" },
                        data: [makeCodexReplayTurn({ id: "newer-turn", status: "completed" })],
                        nextCursor: "older-turns",
                      },
                      {
                        params: { limit: 1, itemsView: "full", cursor: "older-turns" },
                        data: [turn],
                        nextCursor: null,
                      },
                    ].flatMap(({ params, data, nextCursor }, index) => [
                      {
                        type: "expect_outbound" as const,
                        frame: {
                          id: 4 + index,
                          method: "thread/turns/list",
                          params: { threadId: nativeThreadId, sortDirection: "desc", ...params },
                        },
                      },
                      {
                        type: "emit_inbound" as const,
                        frame: {
                          id: 4 + index,
                          result: { data, nextCursor, backwardsCursor: null },
                        },
                      },
                    ])
                  : [
                      ...nativeItems.map((item) => ({
                        type: "emit_inbound" as const,
                        frame: {
                          method: "item/completed",
                          params: { threadId: nativeThreadId, turnId: nativeTurnId, item },
                        },
                      })),
                      {
                        type: "emit_inbound" as const,
                        frame: {
                          method: "turn/completed",
                          params: { threadId: nativeThreadId, turn },
                        },
                      },
                    ]),
              ],
            });
            const harness = yield* makeCodexReplayHarness(transcript);
            yield* harness.runtime.startTurn(
              makeCodexTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("snapshot-attempt"),
                text: "Research.",
              }),
            );
            if (!snapshot) {
              yield* harness.firstTerminal;
              return harness.events;
            }
            const result = yield* harness.runtime.reconcileTurn!({
              providerThread: harness.providerThread,
              providerTurnId: IdAllocator.derive.providerTurn({
                driver: CodexAdapterV2.CODEX_DRIVER_KIND,
                nativeTurnId,
              }),
            });
            assert.equal(result.status, "completed");
            assert.deepEqual(harness.continuationRequests, []);
            return result.events;
          }).pipe(Effect.scoped);
        const live = yield* collect(false);
        const snapshot = yield* collect(true);
        const items = (events: readonly ProviderAdapter.ProviderAdapterV2Event[]) =>
          events.flatMap((event) =>
            event.type === "turn_item.updated"
              ? [
                  {
                    id: event.turnItem.id,
                    type: event.turnItem.type,
                    text: "text" in event.turnItem ? event.turnItem.text : null,
                    command: "command" in event.turnItem ? event.turnItem.command : null,
                    output: "output" in event.turnItem ? event.turnItem.output : null,
                    status: event.turnItem.status,
                    ordinal: event.turnItem.ordinal,
                  },
                ]
              : [],
          );
        assert.deepEqual(
          items(snapshot).map((item) => item.type),
          ["reasoning", "command_execution", "user_input_request", "assistant_message"],
        );
        assert.deepEqual(items(snapshot), items(live));
        const questions = (events: readonly ProviderAdapter.ProviderAdapterV2Event[]) =>
          events.flatMap((event) =>
            event.type === "runtime_request.updated" ? [event.runtimeRequest.id] : [],
          );
        assert.lengthOf(questions(live), 1);
        assert.deepEqual(questions(snapshot), questions(live));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("reuses session grants only on their native thread and current mode epoch", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeThreadId = "session-grants";
        const modes = [
          "approval-required",
          "approval-required",
          "auto",
          "approval-required",
        ] as const;
        const config = yield* makeReplayServerConfig("session-grants").pipe(Effect.orDie);
        const requests = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
        const terminals = yield* Queue.unbounded<void>();
        const entries: Array<CodexReplay.CodexAppServerReplayEntry> = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "unused",
          prompt: "unused",
        }).slice(0, -3);
        for (const [index, runtimeMode] of modes.entries()) {
          const turnId = `grant-turn-${index}`;
          const turn = makeCodexReplayTurn({ id: turnId, status: "inProgress" });
          entries.push(
            {
              type: "expect_outbound",
              frame: {
                id: 3 + index,
                method: "turn/start",
                params: {
                  threadId: nativeThreadId,
                  input: [{ type: "text", text: `round ${index}` }],
                  cwd: "/workspace",
                  model: "gpt-5.4",
                  approvalPolicy: "on-request",
                  approvalsReviewer: runtimeMode === "auto" ? "auto_review" : "user",
                  sandboxPolicy: {
                    type: "workspaceWrite",
                    writableRoots: ["/workspace", config.attachmentsDir],
                    networkAccess: false,
                  },
                  summary: "detailed",
                },
              },
            },
            { type: "emit_inbound", frame: { id: 3 + index, result: { turn } } },
            {
              type: "emit_inbound",
              frame: { method: "turn/started", params: { threadId: nativeThreadId, turn } },
            },
          );
          for (const kind of ["commandExecution", "fileChange"] as const) {
            const id = `${turnId}-${kind}`;
            entries.push(
              {
                type: "emit_inbound",
                frame: {
                  id,
                  method: `item/${kind}/requestApproval`,
                  params: {
                    threadId: nativeThreadId,
                    turnId,
                    itemId: id,
                    ...(kind === "commandExecution"
                      ? {
                          command: `cat ${id}`,
                          ...(index === 1 ? { availableDecisions: ["accept", "decline"] } : {}),
                        }
                      : {}),
                  },
                },
              },
              {
                type: "expect_outbound",
                frame: {
                  id,
                  result: {
                    decision:
                      index === 1 && kind === "commandExecution" ? "accept" : "acceptForSession",
                  },
                },
              },
            );
          }
          entries.push({
            type: "emit_inbound",
            frame: {
              method: "turn/completed",
              params: { threadId: nativeThreadId, turn: { ...turn, status: "completed" } },
            },
          });
        }
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: "session-grants", entries }),
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
              ? Queue.offer(requests, event.runtimeRequest)
              : event.type === "turn.terminal"
                ? Queue.offer(terminals, undefined)
                : Effect.void,
          undefined,
          undefined,
          undefined,
          config,
        );
        for (const [index, runtimeMode] of modes.entries()) {
          yield* harness.runtime.startTurn({
            ...makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`grant-attempt-${index}`),
              text: `round ${index}`,
            }),
            runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, runtimeMode },
            providerTurnOrdinal: index + 1,
          });
          if (index !== 1) {
            for (const kind of ["command", "file-change"]) {
              const request = yield* Queue.take(requests);
              assert.equal(request.kind, kind);
              yield* harness.runtime.respondToRuntimeRequest({
                requestId: request.id,
                decision: "acceptForSession",
              });
            }
          }
          yield* Queue.take(terminals);
        }
        assert.equal(
          harness.events.filter(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          ).length,
          6,
        );
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("cancels unanswered approvals when their native turn ends", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pending = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
        const cancelled = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
        const transcript = makeCodexReplayTranscript({
          scenario: "approval-terminal",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId: "approval-thread",
              nativeTurnId: "approval-turn",
              prompt: "test approval",
            }),
            {
              type: "emit_inbound",
              frame: {
                id: "unanswered",
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: "approval-thread",
                  turnId: "approval-turn",
                  itemId: "unanswered",
                  command: "curl example.com",
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: "approval-thread",
                  turn: makeCodexReplayTurn({ id: "approval-turn", status: "completed" }),
                },
              },
            },
            {
              type: "expect_outbound",
              frame: { id: "unanswered", result: { decision: "cancel" } },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript, (event) =>
          event.type !== "runtime_request.updated"
            ? Effect.void
            : event.runtimeRequest.status === "pending"
              ? Deferred.succeed(pending, event.runtimeRequest)
              : Deferred.succeed(cancelled, event.runtimeRequest),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("approval-terminal"),
            text: "test approval",
          }),
        );
        const request = yield* Deferred.await(pending);
        const terminal = yield* Deferred.await(cancelled);
        assert.equal(terminal.id, request.id);
        assert.equal(terminal.status, "cancelled");
        assert.equal(terminal.responseCapability.type, "not_resumable");
        const response = yield* harness.runtime
          .respondToRuntimeRequest({ requestId: request.id, decision: "accept" })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(response));
        yield* harness.firstTerminal;
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  const spawnWorker = (
    parent: string,
    threadId: string,
    callId: string,
    turnId: string,
    rootTurnId?: string,
  ) => [
    notification(callId, "item/completed", {
      threadId: parent,
      turnId,
      item: {
        type: "subAgentActivity",
        id: callId,
        kind: "started",
        agentThreadId: threadId,
        agentPath: "/root/worker",
      },
    }),
    notification(threadId, "turn/started", {
      threadId,
      turn: {
        ...makeCodexReplayTurn({ id: threadId + "-turn", status: "inProgress" }),
        rootTurnId,
      },
    }),
  ];

  const nativeRequestOwnershipPreamble = (nested: boolean, withSource = false) => {
    const root = "ownership-root";
    const child = "ownership-child";
    const grandchild = "ownership-grandchild";
    const entries = codexReplayPreamble({
      nativeThreadId: root,
      nativeTurnId: `${root}-turn`,
      prompt: "spawn",
    });
    entries.push(...spawnWorker(root, child, "spawn-child", root + "-turn"));
    if (nested)
      entries.push(
        ...spawnWorker(
          child,
          grandchild,
          "spawn-grandchild",
          child + "-turn",
          withSource ? root + "-turn" : undefined,
        ),
      );
    return { root, child, grandchild, entries };
  };

  it.effect.each([false, true])(
    "routes a nested=%s native approval to one root-owned request",
    (nested) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root, child, grandchild, entries } = nativeRequestOwnershipPreamble(nested);
          const askingThread = nested ? grandchild : child;
          entries.push(
            {
              type: "emit_inbound",
              frame: {
                id: "owned-request",
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: askingThread,
                  turnId: `${askingThread}-turn`,
                  itemId: "child-command",
                  command: "curl example.com",
                },
              },
            },
            {
              type: "expect_outbound",
              frame: { id: "owned-request", result: { decision: "accept" } },
            },
          );
          for (const threadId of [...(nested ? [grandchild] : []), child, root])
            entries.push({
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId,
                  turn: makeCodexReplayTurn({ id: `${threadId}-turn`, status: "completed" }),
                },
              },
            });
          const pending = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: `approval-ownership-${nested}`, entries }),
            (event) =>
              event.type === "runtime_request.updated"
                ? Deferred.succeed(pending, event.runtimeRequest)
                : Effect.void,
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("ownership-attempt"),
              text: "spawn",
            }),
          );
          const request = yield* Deferred.await(pending);
          const nodeEvent = harness.events.find(
            (event) => event.type === "node.updated" && event.node.id === request.nodeId,
          );
          if (nodeEvent?.type !== "node.updated") return yield* Effect.die("Missing approval node");
          assert.equal(nodeEvent.node.threadId, harness.threadId);
          assert.equal(nodeEvent.node.providerThreadId, harness.providerThread.id);
          assert.equal(nodeEvent.node.parentNodeId, harness.subagentUpdates()[0]?.subagent.id);
          assert.equal(
            nodeEvent.node.providerTurnId,
            (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
              driver: CodexAdapterV2.CODEX_DRIVER_KIND,
              nativeTurnId: `${root}-turn`,
            }),
          );
          assert.equal(
            harness.events.filter((event) => event.type === "runtime_request.updated").length,
            1,
          );
          yield* harness.runtime.respondToRuntimeRequest({
            requestId: request.id,
            decision: "accept",
          });
          yield* harness.firstTerminal;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([false, true])(
    "routes a nested=%s native informational MCP elicitation to one root-owned request",
    (nested) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root, child, grandchild, entries } = nativeRequestOwnershipPreamble(nested);
          const askingThread = nested ? grandchild : child;
          entries.push(
            {
              type: "emit_inbound",
              frame: {
                id: "owned-request",
                method: "mcpServer/elicitation/request",
                params: {
                  threadId: askingThread,
                  turnId: `${askingThread}-turn`,
                  serverName: "project-settings",
                  _meta: null,
                  mode: "form",
                  message: "Which branch?",
                  requestedSchema: {
                    type: "object",
                    properties: { branch: { type: "string" } },
                    required: ["branch"],
                  },
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: "owned-request",
                result: { action: "accept", content: { branch: "main" } },
              },
            },
          );
          for (const threadId of [...(nested ? [grandchild] : []), child, root])
            entries.push({
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId,
                  turn: makeCodexReplayTurn({ id: `${threadId}-turn`, status: "completed" }),
                },
              },
            });
          const pending = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: `information-ownership-${nested}`, entries }),
            (event) =>
              event.type === "runtime_request.updated"
                ? Deferred.succeed(pending, event.runtimeRequest)
                : Effect.void,
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("ownership-attempt"),
              text: "spawn",
            }),
          );
          const request = yield* Deferred.await(pending);
          const nodeEvent = harness.events.find(
            (event) => event.type === "node.updated" && event.node.id === request.nodeId,
          );
          if (nodeEvent?.type !== "node.updated")
            return yield* Effect.die("Missing information node");
          assert.equal(nodeEvent.node.threadId, harness.threadId);
          assert.isNotNull(nodeEvent.node.runId);
          assert.equal(request.kind, "user_input");
          const card = harness.events.findLast(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.nodeId === request.nodeId,
          );
          assert.equal(
            card?.type === "turn_item.updated" && card.turnItem.threadId,
            harness.threadId,
          );
          assert.equal(nodeEvent.node.providerThreadId, harness.providerThread.id);
          assert.equal(nodeEvent.node.parentNodeId, harness.subagentUpdates()[0]?.subagent.id);
          assert.equal(
            nodeEvent.node.providerTurnId,
            (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
              driver: CodexAdapterV2.CODEX_DRIVER_KIND,
              nativeTurnId: `${root}-turn`,
            }),
          );
          assert.equal(
            harness.events.filter((event) => event.type === "runtime_request.updated").length,
            1,
          );
          yield* harness.runtime.respondToRuntimeRequest({
            requestId: request.id,
            answers: { branch: "main" },
          });
          yield* harness.firstTerminal;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "rejects native-child async questions because Codex exposes that tool only to roots",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const failures: string[] = [];
          const root = "async-owner-root";
          const child = "async-owner-child";
          const entries = codexReplayPreamble({
            nativeThreadId: root,
            nativeTurnId: `${root}-turn`,
            prompt: "spawn",
          });
          entries.push(
            {
              type: "emit_inbound",
              frame: {
                method: "item/completed",
                params: {
                  threadId: root,
                  turnId: `${root}-turn`,
                  item: {
                    type: "subAgentActivity",
                    id: "spawn-child",
                    kind: "started",
                    agentThreadId: child,
                    agentPath: "/root/worker",
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/started",
                params: {
                  threadId: child,
                  turn: makeCodexReplayTurn({ id: `${child}-turn`, status: "inProgress" }),
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "item/completed",
                params: {
                  threadId: child,
                  turnId: `${child}-turn`,
                  item: {
                    type: "agentMessage",
                    id: "unsupported-question",
                    text: "Which branch?",
                    delivery: "async",
                    questions: [{ title: "Which branch?" }],
                  },
                },
              },
            },
          );
          for (const threadId of [child, root])
            entries.push({
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId,
                  turn: makeCodexReplayTurn({ id: `${threadId}-turn`, status: "completed" }),
                },
              },
            });
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: "unsupported-child-async-question", entries }),
            undefined,
            undefined,
            undefined,
            (client) => ({
              ...client,
              handleServerNotification: (method, handler) =>
                client.handleServerNotification(method, (payload) =>
                  handler(payload).pipe(
                    Effect.catchCause((cause) =>
                      Effect.sync(() => {
                        failures.push(Cause.pretty(cause));
                      }),
                    ),
                  ),
                ),
            }),
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("async-owner-attempt"),
              text: "spawn",
            }),
          );
          yield* harness.firstTerminal;
          assert.lengthOf(failures, 1);
          assert.include(failures[0], "Asynchronous user questions require a native root thread");
          assert.isEmpty(
            harness.events.filter((event) => event.type === "runtime_request.updated"),
          );
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("cancels native-resolved approvals without answering a cleared callback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cancelled = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
        const transcript = makeCodexReplayTranscript({
          scenario: "approval-cleared",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId: "approval-thread",
              nativeTurnId: "approval-turn",
              prompt: "test approval",
            }),
            {
              type: "emit_inbound",
              frame: {
                id: "cleared",
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: "approval-thread",
                  turnId: "approval-turn",
                  itemId: "cleared",
                  command: "curl example.com",
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "serverRequest/resolved",
                params: { threadId: "approval-thread", requestId: "cleared" },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: "approval-thread",
                  turn: makeCodexReplayTurn({ id: "approval-turn", status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript, (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "cancelled"
            ? Deferred.succeed(cancelled, event.runtimeRequest)
            : Effect.void,
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("approval-cleared"),
            text: "test approval",
          }),
        );
        const request = yield* Deferred.await(cancelled);
        assert.equal(request.responseCapability.type, "not_resumable");
        assert.isTrue(
          Exit.isFailure(
            yield* harness.runtime
              .respondToRuntimeRequest({ requestId: request.id, decision: "accept" })
              .pipe(Effect.exit),
          ),
        );
        yield* harness.firstTerminal;
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  const approvalCase = (method: string, permissions?: Record<string, unknown>) => {
    const common = {
      threadId: "approval-thread",
      turnId: "approval-turn",
      itemId: "action",
      startedAtMs: 1,
      reason: "Escalation reason",
      environmentId: null,
      cwd: "/workspace",
    };
    const legacy = {
      conversationId: common.threadId,
      callId: common.itemId,
      reason: common.reason,
      cwd: "/workspace",
    };
    switch (method) {
      case "item/commandExecution/requestApproval":
        return {
          ...common,
          command: "curl https://example.com",
          approvalId: "callback-id",
          availableDecisions: ["accept", "decline", "cancel", "acceptForSession"],
        };
      case "item/fileChange/requestApproval":
        return common;
      case "item/permissions/requestApproval":
        return { ...common, permissions };
      case "execCommandApproval":
        return { ...legacy, command: ["curl", "https://example.com"], parsedCmd: [] };
      case "applyPatchApproval":
        return {
          ...legacy,
          fileChanges: { "/tmp/secret.txt": { type: "add", content: "PRIVATE PATCH BODY" } },
        };
      default:
        return {
          threadId: common.threadId,
          turnId: common.turnId,
          serverName: "external-tools",
          mode: "form",
          _meta: { codex_approval_kind: "mcp_tool_call" },
          message: "Send deployment",
          requestedSchema: {
            type: "object",
            properties: { scope: { type: "string", enum: ["once", "session"] } },
            required: ["scope"],
          },
        };
    }
  };
  const permissionProfiles = [
    {
      kind: "file-change",
      permissions: {
        fileSystem: {
          entries: [{ path: { type: "glob_pattern", pattern: "/outside/**" }, access: "write" }],
        },
      },
    },
    {
      kind: "file-read",
      permissions: {
        fileSystem: {
          entries: [{ path: { type: "glob_pattern", pattern: "/outside/**" }, access: "read" }],
        },
      },
    },
    { kind: "file-change", permissions: { fileSystem: { read: ["/read"], write: ["/write"] } } },
    { kind: "file-read", permissions: { fileSystem: { read: ["/read"] } } },
    { kind: "command", permissions: { network: { enabled: true } } },
  ];
  const approvalMethods = [
    { method: "item/commandExecution/requestApproval", kind: "permission", network: true },
    { method: "item/commandExecution/requestApproval", kind: "command" },
    { method: "item/fileChange/requestApproval", kind: "file-change" },
    { method: "execCommandApproval", kind: "command" },
    { method: "applyPatchApproval", kind: "file-change" },
    { method: "mcpServer/elicitation/request", kind: "mcp-elicitation" },
    ...permissionProfiles.map((profile) => ({
      method: "item/permissions/requestApproval",
      ...profile,
    })),
  ];
  for (const testCase of approvalMethods) {
    for (const decision of ["accept", "acceptForSession", "decline", "cancel"] as const) {
      it.effect(`answers ${testCase.method} ${testCase.kind} with ${decision}`, () =>
        Effect.scoped(
          Effect.gen(function* () {
            const permissions = "permissions" in testCase ? testCase.permissions : undefined;
            const nativeResult =
              testCase.method === "item/permissions/requestApproval"
                ? {
                    permissions:
                      decision === "accept" || decision === "acceptForSession" ? permissions : {},
                    scope: decision === "acceptForSession" ? "session" : "turn",
                  }
                : testCase.method === "mcpServer/elicitation/request"
                  ? decision === "accept" || decision === "acceptForSession"
                    ? {
                        action: "accept",
                        content: { scope: decision === "accept" ? "once" : "session" },
                        ...(decision === "acceptForSession"
                          ? { _meta: { persist: "session" } }
                          : {}),
                      }
                    : { action: decision }
                  : testCase.method === "execCommandApproval" ||
                      testCase.method === "applyPatchApproval"
                    ? {
                        decision:
                          decision === "accept"
                            ? "approved"
                            : decision === "acceptForSession"
                              ? "approved_for_session"
                              : decision === "cancel"
                                ? "abort"
                                : { denied: { rejection: "User declined the request." } },
                      }
                    : { decision };
            const preamble = codexReplayPreamble({
              nativeThreadId: "approval-thread",
              nativeTurnId: "approval-turn",
              prompt: "test approval",
            });
            const transcript = makeCodexReplayTranscript({
              scenario: "native-approval",
              entries: [
                ...preamble,
                {
                  type: "emit_inbound",
                  frame: {
                    method: "item/started",
                    params: {
                      threadId: "approval-thread",
                      turnId: "approval-turn",
                      item: {
                        id: "action",
                        type: "fileChange",
                        status: "inProgress",
                        changes: [
                          {
                            path: "/tmp/proposed.txt",
                            kind: { type: "update", move_path: "/tmp/renamed.txt" },
                            diff: "PRIVATE PATCH BODY",
                          },
                        ],
                      },
                    },
                  },
                },
                {
                  type: "emit_inbound",
                  frame: {
                    id: "request-id",
                    method: testCase.method,
                    params: {
                      ...approvalCase(testCase.method, permissions),
                      ...("network" in testCase
                        ? {
                            networkApprovalContext: {
                              protocol: "https",
                              host: "uploads.example:8443",
                            },
                          }
                        : {}),
                      ...(testCase.method === "item/commandExecution/requestApproval" &&
                      decision === "decline"
                        ? { availableDecisions: ["decline", "cancel"] }
                        : {}),
                    },
                  },
                },
                { type: "expect_outbound", frame: { id: "request-id", result: nativeResult } },
                {
                  type: "emit_inbound",
                  frame: {
                    method: "turn/completed",
                    params: {
                      threadId: "approval-thread",
                      turn: makeCodexReplayTurn({ id: "approval-turn", status: "completed" }),
                    },
                  },
                },
              ],
            });
            const requests = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
            const harness = yield* makeCodexReplayHarness(transcript, (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
                ? Queue.offer(requests, event.runtimeRequest)
                : Effect.void,
            );
            yield* harness.runtime.startTurn(
              makeCodexTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("approval-attempt"),
                text: "test approval",
              }),
            );
            const request = yield* Queue.take(requests);
            assert.equal(request.kind, testCase.kind);
            assert.deepEqual(request.responseCapability, {
              type: "live",
              providerSessionId: harness.providerThread.providerSessionId!,
            });
            const node = harness.events.find(
              (event) => event.type === "node.updated" && event.node.id === request.nodeId,
            );
            assert.isTrue(node?.type === "node.updated" && node.node.status === "waiting");
            const itemEvent = harness.events.find(
              (event) =>
                event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
            );
            assert.isTrue(
              itemEvent?.type === "turn_item.updated" &&
                itemEvent.turnItem.type === "approval_request",
            );
            if (
              itemEvent?.type !== "turn_item.updated" ||
              itemEvent.turnItem.type !== "approval_request"
            )
              return yield* Effect.die("Missing approval item");
            const item = itemEvent.turnItem;
            assert.equal(item.requestId, request.id);
            assert.equal(item.status, "waiting");
            assert.notInclude(item.prompt, "PRIVATE PATCH BODY");
            if (
              testCase.kind === "command" &&
              testCase.method !== "item/permissions/requestApproval"
            )
              assert.equal(item.prompt, "curl https://example.com");
            if (testCase.method === "item/fileChange/requestApproval")
              assert.equal(item.prompt, "update /tmp/proposed.txt -> /tmp/renamed.txt");
            if ("network" in testCase) {
              assert.equal(item.prompt, "https://uploads.example:8443");
              assert.equal(item.reason, "Escalation reason\nCommand: curl https://example.com");
            } else if (testCase.method !== "mcpServer/elicitation/request")
              assert.equal(item.reason, "Escalation reason");
            assert.isTrue(item.options?.some((option) => option.decision === decision));
            if (
              testCase.method !== "mcpServer/elicitation/request" &&
              item.options?.some((option) => option.decision === "acceptForSession")
            )
              assert.equal(
                item.options.find((option) => option.decision === "acceptForSession")?.label,
                "Allow for this chat",
              );
            if (
              testCase.method === "item/commandExecution/requestApproval" &&
              decision === "decline"
            ) {
              assert.deepEqual(
                item.options?.map((option) => option.decision),
                ["decline", "cancel"],
              );
              assert.isTrue(
                Exit.isFailure(
                  yield* harness.runtime
                    .respondToRuntimeRequest({ requestId: request.id, decision: "accept" })
                    .pipe(Effect.exit),
                ),
              );
            }
            const missingDecision = yield* harness.runtime
              .respondToRuntimeRequest({ requestId: request.id, answers: {} })
              .pipe(Effect.exit);
            assert.isTrue(Exit.isFailure(missingDecision));
            yield* harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision });
            yield* harness.firstTerminal;
          }),
        ).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      );
    }
  }

  it.effect("stops one background terminal by its process id and leaves its sibling alone", () =>
    Effect.gen(function* () {
      const nativeThreadId = "background-individual";
      const transcript = makeCodexReplayTranscript({
        scenario: "background-individual",
        entries: [
          ...codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused",
            prompt: "unused",
          }).slice(0, 5),
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/backgroundTerminals/list",
              params: { threadId: nativeThreadId },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              id: 3,
              result: {
                data: [
                  { itemId: "first", processId: "42", command: "sleep 60" },
                  { itemId: "second", processId: "43", command: "sleep 60" },
                ],
                nextCursor: null,
              },
            },
          },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "thread/backgroundTerminals/terminate",
              params: { threadId: nativeThreadId, processId: "42" },
            },
          },
          { type: "emit_inbound", frame: { id: 4, result: { terminated: true } } },
          {
            type: "expect_outbound",
            frame: {
              id: 5,
              method: "thread/backgroundTerminals/list",
              params: { threadId: nativeThreadId },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              id: 5,
              result: {
                data: [{ itemId: "second", processId: "43", command: "sleep 60" }],
                nextCursor: null,
              },
            },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      yield* harness.runtime.stopTask!({
        providerThread: harness.providerThread,
        taskId: "first",
        kind: "command",
      });
      yield* harness.runtime.stopTask!({
        providerThread: harness.providerThread,
        taskId: "first",
        kind: "command",
      });
      assert.equal(harness.terminalEvents().length, 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("does not recreate canceled native input when its terminal notification arrives", () =>
    Effect.gen(function* () {
      const nativeThreadId = "voice-cancel";
      const nativeTurnId = "voice-canceled-turn";
      const terminalFrame = {
        method: "turn/completed",
        params: {
          threadId: nativeThreadId,
          turn: makeCodexReplayTurn({ id: nativeTurnId, status: "interrupted" }),
        },
      };
      const transcript = makeCodexReplayTranscript({
        scenario: "voice-cancel",
        entries: [
          ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Voice" }).slice(0, 5),
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/realtime/start",
              params: { threadId: nativeThreadId, outputModality: "audio" },
            },
          },
          { type: "emit_inbound", frame: { id: 3, result: {} } },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/started",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "item/started",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                item: {
                  type: "userMessage",
                  id: "voice-user",
                  content: [{ type: "text", text: "Voice", text_elements: [] }],
                },
              },
            },
          },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "turn/interrupt",
              params: { threadId: nativeThreadId, turnId: nativeTurnId },
            },
          },
          { type: "emit_inbound", frame: { id: 4, result: {} } },
          { type: "emit_inbound", frame: terminalFrame },
          { type: "emit_inbound", frame: terminalFrame },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const native = harness.runtime.codexNative!;
      const ready = yield* native.inputs.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped);
      const terminal = yield* native.notifications.pipe(
        Stream.filter((event) => event.method === "turn/completed"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* native.voice(nativeThreadId, true);
      yield* Effect.yieldNow;
      yield* native.request("thread/realtime/start", {
        threadId: nativeThreadId,
        outputModality: "audio",
      });
      yield* Fiber.join(ready);
      assert.isTrue(yield* native.hasPendingTurn(nativeThreadId, nativeTurnId));
      yield* native.cancelPendingTurn(nativeThreadId, nativeTurnId);
      yield* Fiber.join(terminal);
      for (let i = 0; i < 100 && (yield* harness.hasPendingBackgroundWork); i++)
        yield* Effect.yieldNow;
      assert.isFalse(yield* native.hasPendingTurn(nativeThreadId, nativeTurnId));
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
      assert.equal(harness.terminalEvents().length, 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  for (const boundary of ["frames", "bytes"] as const) {
    it.effect(
      `releases native input when the terminal notification exceeds its ${boundary} budget`,
      () =>
        Effect.gen(function* () {
          const nativeThreadId = `voice-terminal-${boundary}`;
          const nativeTurnId = "voice-terminal";
          const deltas: Array<CodexReplay.CodexAppServerReplayEntry> =
            boundary === "frames"
              ? Array.from({ length: 255 }, () => ({
                  type: "emit_inbound" as const,
                  frame: {
                    method: "item/agentMessage/delta",
                    params: {
                      threadId: nativeThreadId,
                      turnId: nativeTurnId,
                      itemId: "answer",
                      delta: "x",
                    },
                  },
                }))
              : [];
          const turn = {
            ...makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
            ...(boundary === "bytes"
              ? {
                  items: [
                    {
                      type: "agentMessage",
                      id: "huge",
                      text: "x".repeat(300000),
                      phase: "final_answer",
                      memoryCitation: null,
                    },
                  ],
                }
              : {}),
          };
          const transcript = makeCodexReplayTranscript({
            scenario: `voice-terminal-${boundary}`,
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Voice" }).slice(0, 5),
              {
                type: "expect_outbound",
                frame: {
                  id: 3,
                  method: "thread/realtime/start",
                  params: { threadId: nativeThreadId, outputModality: "audio" },
                },
              },
              { type: "emit_inbound", frame: { id: 3, result: {} } },
              {
                type: "emit_inbound",
                frame: {
                  method: "turn/started",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
                  },
                },
              },
              ...deltas,
              {
                type: "emit_inbound",
                frame: { method: "turn/completed", params: { threadId: nativeThreadId, turn } },
              },
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          const native = harness.runtime.codexNative!;
          const terminal = yield* native.notifications.pipe(
            Stream.filter((event) => event.method === "turn/completed"),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* native.voice(nativeThreadId, true);
          yield* Effect.yieldNow;
          yield* native.request("thread/realtime/start", {
            threadId: nativeThreadId,
            outputModality: "audio",
          });
          yield* Fiber.join(terminal);
          for (let i = 0; i < 100 && (yield* harness.hasPendingBackgroundWork); i++)
            yield* Effect.yieldNow;
          assert.isFalse(yield* native.hasPendingTurn(nativeThreadId, nativeTurnId));
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
          assert.equal(harness.terminalEvents().length, 0);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
    );
  }

  it.effect("interrupts oversized unadopted native input and releases its pending-work hold", () =>
    Effect.gen(function* () {
      const nativeThreadId = "voice-native";
      const nativeTurnId = "voice-overflow";
      const transcript = makeCodexReplayTranscript({
        scenario: "voice-overflow",
        entries: [
          ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Voice" }).slice(0, 5),
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/realtime/start",
              params: { threadId: nativeThreadId, outputModality: "audio" },
            },
          },
          { type: "emit_inbound", frame: { id: 3, result: {} } },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/started",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "item/completed",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                item: {
                  type: "agentMessage",
                  id: "huge",
                  text: "x".repeat(300000),
                  phase: "final_answer",
                  memoryCitation: null,
                },
              },
            },
          },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "turn/interrupt",
              params: { threadId: nativeThreadId, turnId: nativeTurnId },
            },
          },
          { type: "emit_inbound", frame: { id: 4, result: {} } },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "interrupted" }),
              },
            },
          },
        ],
      });
      const starts: string[] = [];
      const harness = yield* makeCodexReplayHarness(transcript, undefined, (method) =>
        Effect.sync(() => {
          starts.push(method);
        }),
      );
      const native = harness.runtime.codexNative!;
      const terminal = yield* Deferred.make<void>();
      yield* native.notifications.pipe(
        Stream.runForEach((event) =>
          event.method === "turn/completed"
            ? Deferred.succeed(terminal, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* native.voice(nativeThreadId, true);
      yield* Effect.yieldNow;
      yield* native.request("thread/realtime/start", {
        threadId: nativeThreadId,
        outputModality: "audio",
      });
      yield* Deferred.await(terminal);
      for (let i = 0; i < 100 && (yield* native.hasPendingTurn(nativeThreadId, nativeTurnId)); i++)
        yield* Effect.yieldNow;
      assert.isFalse(yield* native.hasPendingTurn(nativeThreadId, nativeTurnId));
      const input = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: DateTime.makeUnsafe(0),
        attemptId: RunAttemptId.make("voice"),
        text: "Voice",
      });
      const result = yield* harness.runtime
        .startTurn({
          ...input,
          nativeInput: {
            runtimeGeneration: "runtime",
            providerSessionId: harness.providerThread.providerSessionId!,
            nativeGeneration: 1,
            nativeThreadId,
            nativeTurnId,
          },
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.isFalse(starts.includes("turn/start"));
      assert.equal(harness.terminalEvents().length, 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("adopts an observed voice Turn without starting another native Turn", () =>
    Effect.gen(function* () {
      const nativeThreadId = "voice-native";
      const nativeTurnId = "voice-observed";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId,
        prompt: "Spoken request",
      });
      const transcript = makeCodexReplayTranscript({
        scenario: "voice-adoption",
        entries: [
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/realtime/start",
              params: { threadId: nativeThreadId, outputModality: "audio" },
            },
          },
          { type: "emit_inbound", frame: { id: 3, result: {} } },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/started",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "item/started",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                item: {
                  type: "userMessage",
                  id: "voice-user",
                  content: [{ type: "text", text: "Spoken request", text_elements: [] }],
                },
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "item/completed",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                item: {
                  type: "agentMessage",
                  id: "voice-answer",
                  text: "Completed spoken request",
                  phase: "final_answer",
                  memoryCitation: null,
                },
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
              },
            },
          },
        ],
      });
      const starts: string[] = [];
      const harness = yield* makeCodexReplayHarness(transcript, undefined, (method) =>
        Effect.sync(() => {
          starts.push(method);
        }),
      );
      const native = harness.runtime.codexNative!;
      const framesReady = yield* Deferred.make<void>();
      yield* native.notifications.pipe(
        Stream.runForEach((event) =>
          event.method === "turn/completed"
            ? Deferred.succeed(framesReady, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* native.voice(nativeThreadId, true);
      yield* Effect.yieldNow;
      yield* native.request("thread/realtime/start", {
        threadId: nativeThreadId,
        outputModality: "audio",
      });
      yield* Deferred.await(framesReady);
      const input = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: DateTime.makeUnsafe(0),
        attemptId: RunAttemptId.make("voice"),
        text: "Spoken request",
      });
      yield* harness.runtime.startTurn({
        ...input,
        nativeInput: {
          runtimeGeneration: "runtime",
          providerSessionId: harness.providerThread.providerSessionId!,
          nativeGeneration: 1,
          nativeThreadId,
          nativeTurnId,
        },
      });
      yield* harness.firstTerminal;
      assert.isFalse(starts.includes("turn/start"));
      assert.equal(harness.terminalEvents().length, 1);
      assert.isTrue(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.runId === input.runId &&
            event.turnItem.text === "Completed spoken request",
        ),
      );
      assert.equal(harness.subagentUpdates().length, 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("reports live desktop activity and Turn lifecycle from Codex", () =>
    Effect.gen(function* () {
      const nativeThreadId = "host-tools";
      const nativeTurnId = "host-tools-turn";
      const prompt = "Open the page";
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
      const transcript = makeCodexReplayTranscript({
        scenario: "host-tools",
        entries: [
          ...preamble.slice(0, 3),
          {
            type: "expect_outbound",
            label: "thread/start",
            frame: {
              id: 2,
              method: "thread/start",
              params: {
                // The thread's own settings win over a host key of the same name.
                config: {
                  "features.image_generation": true,
                  ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
          },
          ...preamble.slice(4),
          {
            type: "emit_inbound",
            frame: {
              method: "item/completed",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                item: {
                  type: "mcpToolCall",
                  id: "browser-item",
                  server: "node_repl",
                  tool: "js",
                  status: "completed",
                  arguments: {},
                  appContext: null,
                  mcpAppUi: null,
                  pluginId: null,
                  readOnlyHint: null,
                  error: null,
                  durationMs: 1,
                  result: {
                    content: [],
                    structuredContent: null,
                    _meta: {
                      "codex/toolSurface": {
                        kind: "browserUse",
                        backend: "iab",
                        browserId: "browser",
                        openTabIds: ["1"],
                      },
                    },
                  },
                },
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
              },
            },
          },
        ],
      });
      const prepared: unknown[] = [];
      const observed: unknown[] = [];
      const harness = yield* makeCodexReplayHarness(transcript).pipe(
        Effect.provideService(ExecutionHost.ExecutionHost, {
          prepareTurn: () => Effect.succeed({}),
          prepareThread: (input) =>
            Effect.sync(() => {
              prepared.push(input);
              return {
                config: {
                  "features.image_generation": true,
                  "tools.update_plan.enabled": true,
                  "mcp_servers.node_repl": { command: "/desktop/node" },
                },
              };
            }),
          observeNativeTurn: (input) =>
            Effect.sync(() => {
              observed.push({
                runId: input.identity.runId,
                nativeTurnId: input.nativeTurnId,
                phase: input.phase,
                ...(input.phase === "activity" ? { activity: input.activity } : {}),
              });
            }),
        }),
      );
      const input = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: DateTime.makeUnsafe(0),
        attemptId: RunAttemptId.make("host-tools"),
        text: prompt,
      });
      yield* harness.runtime.startTurn({
        ...input,
        hostExecutionIdentity: {
          projectId: input.appThread.projectId,
          threadId: input.threadId,
          runId: input.runId,
          attemptId: input.attemptId,
          providerInstanceId: input.modelSelection.instanceId,
          providerSessionId: ProviderSessionId.make("provider-session-host-tools"),
          providerThreadId: input.providerThread.id,
          nativeGeneration: 1,
          nativeThreadRef: input.providerThread.nativeThreadRef,
          cwd: input.runtimePolicy.cwd,
        },
      });
      yield* harness.firstTerminal;
      assert.deepEqual(prepared, [
        {
          threadId: harness.threadId,
          providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
          nativeDriver: CodexAdapterV2.CODEX_DRIVER_KIND,
          cwd: "/workspace",
        },
      ]);
      assert.deepEqual(observed, [
        { runId: input.runId, nativeTurnId, phase: "started" },
        {
          runId: input.runId,
          nativeTurnId,
          phase: "activity",
          activity: {
            kind: "browser-use",
            surface: { backend: "iab", browserId: "browser", openTabIds: ["1"] },
          },
        },
        { runId: input.runId, nativeTurnId, phase: "ended" },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["supported", "unsupported", "invalid"] as const)(
    "delivers native history with %s app-server protocol",
    (response) =>
      Effect.gen(function* () {
        const nativeThreadId = `inject-${response}`;
        const prompt = "Only the current request";
        const history: ProviderAdapter.ProviderAdapterV2HistoricalContext = {
          context: "Historical conversation",
          messages: (["user", "assistant"] as const).map((role) => ({
            role,
            text:
              role === "user"
                ? "Original request\n" + "界".repeat(300)
                : "Partial interrupted work",
            threadId: ThreadId.make("source"),
            runId: RunId.make("source-run"),
            itemId: TurnItemId.make(`source-${role}`),
            providerThreadId: null,
            kind: `${role}_message`,
            status: "interrupted",
          })),
        };
        const items = historyResponseItems(history.messages, history.context);
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "current-turn",
          prompt,
        });
        const transcript = makeCodexReplayTranscript({
          scenario: `inject-${response}`,
          entries: [
            ...preamble.slice(0, -3),
            {
              type: "expect_outbound",
              label: "inject",
              frame: {
                id: 3,
                method: "thread/inject_items",
                params: { threadId: nativeThreadId, items },
              },
            },
            {
              type: "emit_inbound",
              label: "inject-result",
              frame:
                response === "supported"
                  ? { id: 3, result: {} }
                  : {
                      id: 3,
                      error: {
                        code: response === "unsupported" ? -32601 : -32602,
                        message: "Injection rejected",
                      },
                    },
            },
            ...(response === "invalid"
              ? []
              : preamble
                  .slice(-3)
                  .map((entry) =>
                    "frame" in entry && Predicate.isObject(entry.frame) && "id" in entry.frame
                      ? { ...entry, frame: { ...entry.frame, id: 4 } }
                      : entry,
                  )),
          ],
        });
        const requests: string[] = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        const injection = yield* harness.runtime.injectHistory!({
          providerThread: harness.providerThread,
          ...history,
        }).pipe(Effect.result);
        if (response === "invalid") {
          assert.equal(injection._tag, "Failure");
          if (injection._tag === "Failure") {
            assert.equal(injection.failure._tag, "ProviderAdapterProtocolError");
            assert.propertyVal(injection.failure.cause, "code", -32602);
            assert.notProperty(injection.failure, "payload");
          }
          assert.notInclude(requests, "turn/start");
          return;
        }
        assert.equal(injection._tag, "Success");
        if (injection._tag === "Success") assert.equal(injection.success, response === "supported");
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("inject-attempt"),
            text: prompt,
          }),
        );
        assert.equal(requests.filter((method) => method === "turn/start").length, 1);
        assert.isBelow(requests.indexOf("thread/inject_items"), requests.indexOf("turn/start"));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("identifies sessions and their Threads to Codex as Nodex Runtime work", () =>
    Effect.gen(function* () {
      const transcript = makeCodexReplayTranscript({
        scenario: "initialize-client-info",
        entries: codexReplayPreamble({
          nativeThreadId: "client-info-thread",
          nativeTurnId: "unused",
          prompt: "unused",
        }).slice(0, 5),
      });
      const initializeParams: Array<unknown> = [];
      const threadStarts: Array<{ readonly threadSource?: unknown }> = [];
      yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method, params) =>
          Effect.sync(() => {
            if (method === "initialize") initializeParams.push(params);
            if (method === "thread/start") threadStarts.push(params as never);
          }),
      );
      // Main's native conversation catalog excludes Threads with this source.
      assert.deepEqual(
        threadStarts.map((params) => params.threadSource),
        ["agent_runtime"],
      );
      // Codex uses clientInfo.name as the request originator. Replays ignore the
      // version, so pin the whole value here.
      assert.deepEqual(initializeParams, [
        {
          clientInfo: { name: "nodex", title: "Nodex", version: packageJson.version },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          },
        },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("unsubscribes from the native thread when it is unloaded", () =>
    Effect.gen(function* () {
      const nativeThreadId = "unload-thread";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId: "unused",
        prompt: "unused",
      });
      const transcript = makeCodexReplayTranscript({
        scenario: "unload-thread",
        entries: [
          // initialize + thread/start only; no turn runs.
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            label: "thread/unsubscribe",
            frame: { id: 3, method: "thread/unsubscribe", params: { threadId: nativeThreadId } },
          },
          // Response shape recorded from codex app-server 0.156.1.
          {
            type: "emit_inbound",
            label: "thread/unsubscribe",
            frame: { id: 3, result: { status: "unsubscribed" } },
          },
        ],
      });
      const requests: Array<string> = [];
      const harness = yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method) => Effect.sync(() => requests.push(method)),
      );
      assert.isDefined(harness.runtime.unloadThread);
      yield* harness.runtime.unloadThread!({ providerThread: harness.providerThread });
      assert.deepEqual(requests, ["initialize", "thread/start", "thread/unsubscribe"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("keeps the app-server failure as the cause when an unload is rejected", () =>
    Effect.gen(function* () {
      const nativeThreadId = "unload-thread-rejected";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId: "unused",
        prompt: "unused",
      });
      const transcript = makeCodexReplayTranscript({
        scenario: "unload-thread-rejected",
        entries: [
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            label: "thread/unsubscribe",
            frame: { id: 3, method: "thread/unsubscribe", params: { threadId: nativeThreadId } },
          },
          {
            type: "emit_inbound",
            label: "thread/unsubscribe",
            frame: { id: 3, error: { code: -32600, message: "invalid thread id" } },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const error = yield* harness.runtime.unloadThread!({
        providerThread: harness.providerThread,
      }).pipe(Effect.flip);
      assert.equal(error._tag, "ProviderAdapterProtocolError");
      const cause = error._tag === "ProviderAdapterProtocolError" ? error.cause : undefined;
      assert.equal((cause as { _tag?: string } | undefined)?._tag, "CodexAppServerRequestError");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("waits for native start before interrupting an acknowledged queued turn", () =>
    Effect.gen(function* () {
      const nativeThreadId = "early-stop-thread";
      const nativeTurnId = "early-stop-turn";
      const prompt = "Run a command.";
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
      const transcript = makeCodexReplayTranscript({
        scenario: "early-stop-await-native-start",
        entries: [
          ...preamble.slice(0, -2),
          {
            type: "emit_inbound",
            label: "turn/start/queued",
            frame: {
              id: 3,
              result: {
                turn: {
                  ...makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
                  startedAt: null,
                },
              },
            },
          },
          {
            type: "emit_inbound",
            label: "turn/started",
            afterMs: 1000,
            frame: {
              method: "turn/started",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
              },
            },
          },
          {
            type: "expect_outbound",
            label: "turn/interrupt",
            frame: {
              id: 4,
              method: "turn/interrupt",
              params: { threadId: nativeThreadId, turnId: nativeTurnId },
            },
          },
          { type: "emit_inbound", label: "turn/interrupt", frame: { id: 4, result: {} } },
          {
            type: "emit_inbound",
            label: "turn/completed",
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "interrupted" }),
              },
            },
          },
        ],
      });
      let interruptSent = false;
      const harness = yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method) =>
          Effect.sync(() => {
            if (method === "turn/interrupt") interruptSent = true;
          }),
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("early-stop-attempt"),
          text: prompt,
        }),
      );
      const providerTurnId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
        driver: CodexAdapterV2.CODEX_DRIVER_KIND,
        nativeTurnId,
      });
      const interrupt = yield* harness.runtime
        .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
        .pipe(Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      assert.isFalse(interruptSent, "Stop must not reach Codex before native turn/started");
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(interrupt);
      yield* harness.firstTerminal;
      assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("settles Stop when a queued native turn fails before starting", () =>
    Effect.gen(function* () {
      const nativeThreadId = "early-stop-thread";
      const nativeTurnId = "early-stop-turn";
      const prompt = "Run a command.";
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
      const transcript = makeCodexReplayTranscript({
        scenario: "early-stop-failed-before-native-start",
        entries: [
          ...preamble.slice(0, -2),
          {
            type: "emit_inbound",
            label: "turn/start/queued",
            frame: {
              id: 3,
              result: {
                turn: {
                  ...makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
                  startedAt: null,
                },
              },
            },
          },
          {
            type: "emit_inbound",
            label: "turn/failed",
            afterMs: 1000,
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: {
                  ...makeCodexReplayTurn({ id: nativeTurnId, status: "failed" }),
                  startedAt: null,
                  error: {
                    message: "Failed before native start",
                    codexErrorInfo: null,
                    additionalDetails: null,
                  },
                },
              },
            },
          },
        ],
      });
      let interruptSent = false;
      const harness = yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method) =>
          Effect.sync(() => {
            if (method === "turn/interrupt") interruptSent = true;
          }),
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("early-stop-attempt"),
          text: prompt,
        }),
      );
      const providerTurnId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
        driver: CodexAdapterV2.CODEX_DRIVER_KIND,
        nativeTurnId,
      });
      const interrupt = yield* harness.runtime
        .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
        .pipe(Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      assert.isFalse(interruptSent, "Stop must not reach Codex before native turn/started");
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(interrupt);
      yield* harness.firstTerminal;
      assert.equal(harness.terminalEvents()[0]?.status, "failed");
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isFalse(interruptSent, "A terminal native turn must not receive turn/interrupt");
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("bounds Stop when a queued native turn never starts", () =>
    Effect.gen(function* () {
      const nativeThreadId = "early-stop-thread";
      const nativeTurnId = "early-stop-turn";
      const prompt = "Run a command.";
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
      const transcript = makeCodexReplayTranscript({
        scenario: "early-stop-never-starts",
        entries: [
          ...preamble.slice(0, -2),
          {
            type: "emit_inbound",
            label: "turn/start/queued",
            frame: {
              id: 3,
              result: {
                turn: {
                  ...makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
                  startedAt: null,
                },
              },
            },
          },
        ],
      });
      let interruptSent = false;
      const harness = yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method) =>
          Effect.sync(() => {
            if (method === "turn/interrupt") interruptSent = true;
          }),
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("early-stop-attempt"),
          text: prompt,
        }),
      );
      const providerTurnId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
        driver: CodexAdapterV2.CODEX_DRIVER_KIND,
        nativeTurnId,
      });
      const interrupt = yield* harness.runtime
        .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* TestClock.adjust("10 seconds");
      assert.equal((yield* Fiber.join(interrupt))._tag, "Failure");
      yield* harness.firstTerminal;
      assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isFalse(interruptSent, "An unstarted native turn must not receive turn/interrupt");
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("sends verified Inbox skills as native items and records an unavailable binding", () =>
    Effect.gen(function* () {
      const nativeThreadId = "inbox-skill-thread";
      const nativeTurnId = "inbox-skill-turn";
      const prompt = "$required Review the diff.";
      const skills = ["audit", "review", "gone"].map((name) => ({
        name,
        path: `/workspace/.agents/skills/${name}/SKILL.md`,
        cwd: "/workspace",
        instanceId: "codex",
      }));
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId,
        prompt,
        sentPrompt: `${prompt}\n\n$audit $review`,
      });
      const start = preamble[5]!;
      if (start.type !== "expect_outbound") throw new Error("Expected the turn start fixture");
      const frame = start.frame as { params: { input: readonly unknown[] } };
      const transcript = makeCodexReplayTranscript({
        scenario: "inbox-skill-items",
        entries: [
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            label: "revalidate skills",
            frame: {
              id: 3,
              method: "skills/list",
              params: { cwds: ["/workspace"], forceReload: true },
            },
          },
          {
            type: "emit_inbound",
            label: "skill inventory",
            frame: {
              id: 3,
              result: {
                data: [
                  {
                    cwd: "/workspace",
                    errors: [],
                    skills: skills.map(({ name, path }) => ({
                      name,
                      path,
                      description: name,
                      scope: "repo",
                      pluginId: null,
                      enabled: name !== "gone",
                    })),
                  },
                ],
              },
            },
          },
          {
            ...start,
            frame: {
              ...frame,
              id: 4,
              method: "turn/start",
              params: {
                ...frame.params,
                input: [
                  ...frame.params.input,
                  ...skills.slice(0, 2).map(({ name, path }) => ({ type: "skill", name, path })),
                ],
              },
            },
          },
          withReplayRequestId(preamble[6]!, 4),
          ...preamble.slice(7),
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const input = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("inbox-skill-attempt"),
        text: prompt,
      });
      const unavailable: string[] = [];
      yield* harness.runtime.startTurn({
        ...input,
        message: { ...input.message, skillInvocations: skills },
        reportUnavailableSkills: (names) =>
          Effect.sync(() => {
            unavailable.push(...names);
          }),
      });
      assert.deepEqual(unavailable, ["gone"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "sends a local image and clip with no duplicate path note, then steers with the stored copy",
    () =>
      Effect.gen(function* () {
        const nativeThreadId = "local-image-thread";
        const nativeTurnId = "local-image-turn";
        const scenario = "local-image-input";
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const serverConfig = yield* makeReplayServerConfig(scenario);
        const { attachmentsDir } = serverConfig;
        const originalPath = path.join(path.dirname(attachmentsDir), "person's design.png");
        const image = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make("design"),
          name: "design.png",
          mimeType: "image/jpeg",
          sizeBytes: 2,
          width: 20,
          height: 10,
          original: { kind: "file", path: originalPath, mimeType: "image/png", sizeBytes: 3 },
        });
        const document = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make("notes"),
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 3,
        });
        const clip = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make("dictation"),
          name: "dictation.webm",
          mimeType: "audio/webm",
          sizeBytes: 3,
          source: AudioInputAttachmentSource.make({ dictation: { durationMs: 1_200 } }),
        });
        const clipPath = resolveAttachmentPath({ attachmentsDir, attachment: clip })!;
        yield* fs.writeFileString(clipPath, "raw");
        const storedPath = resolveAttachmentPath({ attachmentsDir, attachment: image })!;
        const documentPath = resolveAttachmentPath({ attachmentsDir, attachment: document })!;
        yield* fs.writeFileString(originalPath, "raw");
        yield* fs.writeFileString(storedPath, "cp");
        const prompt = "Compare this image with the notes.";
        const sentPrompt = `${prompt}\n\n[Attached file "notes.txt" is saved at: ${documentPath}]`;
        const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt, sentPrompt });
        const start = preamble[5]!;
        if (start.type !== "expect_outbound") throw new Error("Expected a turn/start request");
        const frame = start.frame as { params: { input: readonly unknown[] } };
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble.slice(0, 5),
            {
              ...start,
              frame: {
                ...frame,
                params: {
                  ...frame.params,
                  input: [
                    ...frame.params.input,
                    { type: "localImage", path: originalPath },
                    { type: "localAudio", path: clipPath },
                  ],
                },
              },
            },
            ...preamble.slice(6),
            {
              type: "expect_outbound",
              label: "turn/steer",
              frame: {
                id: 4,
                method: "turn/steer",
                params: {
                  expectedTurnId: nativeTurnId,
                  input: [{ type: "localImage", path: storedPath }],
                  threadId: nativeThreadId,
                  clientUserMessageId: "message-local-image-steer",
                },
              },
            },
            {
              type: "emit_inbound",
              label: "turn/steer",
              frame: { id: 4, result: { turnId: nativeTurnId } },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(
          transcript,
          undefined,
          undefined,
          undefined,
          undefined,
          serverConfig,
        );
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("local-image-attempt"),
          text: prompt,
        });
        yield* harness.runtime.startTurn({
          ...turnInput,
          message: { ...turnInput.message, attachments: [image, clip, document] },
        });

        yield* fs.writeFileString(originalPath, "changed size");
        yield* harness.runtime.steerTurn({
          delivery: "prompt",
          threadId: harness.threadId,
          runId: turnInput.runId,
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId,
          }),
          message: {
            ...turnInput.message,
            messageId: MessageId.make("message-local-image-steer"),
            text: "",
            attachments: [image],
          },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "names a clip by its copy, and leaves a dictation out, when the model hears no audio",
    () =>
      Effect.gen(function* () {
        const scenario = "unheard-clip";
        const serverConfig = yield* makeReplayServerConfig(scenario);
        const clip = (
          id: string,
          audio: { readonly dictation?: { readonly durationMs: number } },
        ) =>
          ChatFileAttachment.make({
            type: "file",
            id: ChatAttachmentId.make(id),
            name: `${id}.webm`,
            mimeType: "audio/webm",
            sizeBytes: 3,
            source: AudioInputAttachmentSource.make(audio),
          });
        const memo = clip("memo", {});
        const memoPath = resolveAttachmentPath({
          attachmentsDir: serverConfig.attachmentsDir,
          attachment: memo,
        })!;
        const prompt = "Summarize the memo.";
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: codexReplayPreamble({
              nativeThreadId: "unheard-thread",
              nativeTurnId: "unheard-turn",
              prompt,
              sentPrompt: `${prompt}\n\n[Attached file "memo.webm" is saved at: ${memoPath}]`,
            }),
          }),
          undefined,
          undefined,
          undefined,
          undefined,
          serverConfig,
          undefined,
          ["another-model"],
        );
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("unheard-attempt"),
          text: prompt,
        });
        yield* harness.runtime.startTurn({
          ...turnInput,
          message: {
            ...turnInput.message,
            attachments: [clip("dictation", { dictation: { durationMs: 1_200 } }), memo],
          },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("sends currency-sigil skill mentions to Codex as $ mentions", () =>
    Effect.gen(function* () {
      const nativeThreadId = "skill-sigil-thread";
      const nativeTurnId = "skill-sigil-turn";
      const transcript = makeCodexReplayTranscript({
        scenario: "skill-sigil-canonicalized",
        entries: [
          ...codexReplayPreamble({
            nativeThreadId,
            nativeTurnId,
            prompt: "€review do it",
            sentPrompt: "$review do it",
          }),
          {
            type: "expect_outbound",
            label: "turn/steer",
            frame: {
              id: 4,
              method: "turn/steer",
              params: {
                expectedTurnId: nativeTurnId,
                input: [{ type: "text", text: "then $ship it" }],
                threadId: nativeThreadId,
                clientUserMessageId: "message-skill-sigil-steer",
              },
            },
          },
          {
            type: "emit_inbound",
            label: "turn/steer",
            frame: { id: 4, result: { turnId: nativeTurnId } },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const turnInput = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("skill-sigil-attempt"),
        text: "€review do it",
      });
      yield* harness.runtime.startTurn(turnInput);
      yield* harness.runtime.steerTurn({
        delivery: "prompt",
        threadId: harness.threadId,
        runId: turnInput.runId,
        providerThread: harness.providerThread,
        providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
          driver: CodexAdapterV2.CODEX_DRIVER_KIND,
          nativeTurnId,
        }),
        message: {
          ...turnInput.message,
          messageId: MessageId.make("message-skill-sigil-steer"),
          text: "then £ship it",
        },
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each([true, false])(
    "retries a Codex steer mismatch only for a wrapped ID (wrapped=%s)",
    (wrapped) =>
      Effect.gen(function* () {
        const nativeThreadId = "continued-turn-thread";
        const continuedTurnId = "continued-turn-current";
        const nativeTurnId = wrapped ? `${continuedTurnId}-berry-display-1` : "different-turn";
        const input = [{ type: "text", text: "Use the release branch." }];
        const transcript = makeCodexReplayTranscript({
          scenario: "steer-expected-turn-corrected",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId,
              prompt: "Prepare the release.",
            }),
            {
              type: "expect_outbound",
              label: "turn/steer",
              frame: {
                id: 4,
                method: "turn/steer",
                params: {
                  expectedTurnId: nativeTurnId,
                  input,
                  threadId: nativeThreadId,
                  clientUserMessageId: "message-continued-turn-steer",
                },
              },
            },
            {
              type: "emit_inbound",
              label: "turn/steer/mismatch",
              frame: {
                id: 4,
                error: {
                  code: -32600,
                  message: `expected active turn id \`${nativeTurnId}\` but found \`${continuedTurnId}\``,
                },
              },
            },
            ...(wrapped
              ? ([
                  {
                    type: "expect_outbound",
                    label: "turn/steer/corrected",
                    frame: {
                      id: 5,
                      method: "turn/steer",
                      params: {
                        expectedTurnId: continuedTurnId,
                        input,
                        threadId: nativeThreadId,
                        clientUserMessageId: "message-continued-turn-steer",
                      },
                    },
                  },
                  {
                    type: "emit_inbound",
                    label: "turn/steer/corrected",
                    frame: { id: 5, result: { turnId: continuedTurnId } },
                  },
                ] as const)
              : []),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("continued-turn-attempt"),
          text: "Prepare the release.",
        });
        yield* harness.runtime.startTurn(turnInput);
        const steer = harness.runtime.steerTurn({
          delivery: "prompt",
          threadId: harness.threadId,
          runId: turnInput.runId,
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId,
          }),
          message: {
            ...turnInput.message,
            messageId: MessageId.make("message-continued-turn-steer"),
            text: "Use the release branch.",
          },
        });
        if (wrapped) yield* steer;
        else
          assert.include(yield* Effect.flip(steer), {
            _tag: "ProviderAdapterSteerRunError",
            delivery: "rejected",
          });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([
    { delivery: "not_dispatched", echo: "item/completed" },
    { delivery: "rejected", echo: "item/completed" },
    { delivery: "unknown", echo: "item/started" },
    { delivery: "unknown", echo: "item/completed" },
  ] as const)(
    "classifies $delivery steering and correlates a late $echo receipt",
    ({ delivery, echo }) =>
      Effect.gen(function* () {
        const nativeThreadId = "delivery-thread";
        const nativeTurnId = "delivery-turn";
        const messageId = MessageId.make("exact-delivery-message");
        const text = "Use the release branch.";
        const transcript = makeCodexReplayTranscript({
          scenario: `delivery-${delivery}-${echo.replace("/", "-")}`,
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Prepare it." }),
            ...(delivery === "not_dispatched"
              ? []
              : [
                  {
                    type: "expect_outbound" as const,
                    frame: {
                      id: 4,
                      method: "turn/steer",
                      params: {
                        threadId: nativeThreadId,
                        expectedTurnId: nativeTurnId,
                        clientUserMessageId: messageId,
                        input: [{ type: "text", text }],
                      },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    frame:
                      delivery === "rejected"
                        ? { id: 4, error: { code: -32600, message: "Turn already ended" } }
                        : { id: 4, result: { turnId: 17 } },
                  },
                ]),
            ...(delivery !== "unknown"
              ? []
              : [
                  {
                    type: "emit_inbound" as const,
                    frame: {
                      method: "turn/completed",
                      params: {
                        threadId: nativeThreadId,
                        turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                      },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    frame: {
                      method: "item/completed",
                      params: {
                        threadId: nativeThreadId,
                        turnId: nativeTurnId,
                        item: {
                          type: "userMessage",
                          id: "other-native-message",
                          clientId: "unrelated-client-id",
                          content: [{ type: "text", text }],
                        },
                      },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    afterMs: 10,
                    frame: {
                      method: echo,
                      params: {
                        threadId: nativeThreadId,
                        turnId: nativeTurnId,
                        startedAtMs: 1_800_000_000_000,
                        item: {
                          type: "userMessage",
                          id: "accepted-native-message",
                          clientId: messageId,
                          content: [{ type: "text", text }],
                        },
                      },
                    },
                  },
                ]),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const input = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("delivery-attempt"),
          text: "Prepare it.",
        });
        yield* harness.runtime.startTurn(input);
        const steerInput = {
          delivery: "prompt" as const,
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: delivery === "not_dispatched" ? "missing-turn" : nativeTurnId,
          }),
          message: { ...input.message, messageId, text },
        };
        const error = yield* harness.runtime.steerTurn(steerInput).pipe(Effect.flip);
        if (error._tag !== "ProviderAdapterSteerRunError")
          return yield* Effect.die(
            "Steering failures must preserve their delivery classification.",
          );
        assert.equal(error.delivery, delivery);
        assert.equal(error.targetEnded, delivery === "unknown" ? undefined : true);
        const receipts = () =>
          harness.events.filter((event) => event.type === "message.delivery.updated");
        assert.isEmpty(receipts());
        if (delivery !== "unknown") return;
        yield* harness.firstTerminal;
        const retry = yield* harness.runtime.steerTurn(steerInput).pipe(Effect.flip);
        assert.equal(retry._tag === "ProviderAdapterSteerRunError" && retry.delivery, "unknown");
        yield* TestClock.adjust("10 millis");
        yield* awaitUntil(() => receipts().length === 1, "exact native message receipt");
        assert.deepInclude(receipts()[0], {
          threadId: harness.threadId,
          messageId,
          delivery: "accepted",
          nativeItemRef: {
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeId: "accepted-native-message",
            strength: "strong",
          },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  const assistantMessages = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    events.filter(
      (
        event,
      ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "message.updated" }> =>
        event.type === "message.updated" && event.message.role === "assistant",
    );
  const assistantTurnItems = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    events.flatMap((event) =>
      event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
        ? [event.turnItem]
        : [],
    );

  it.effect(
    "keeps hooks, automatic reviews, memory, moderation and command reads as Turn metadata",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const nativeThreadId = "turn-metadata-thread";
          const nativeTurnId = "turn-metadata-turn";
          const run = {
            id: "hook-run",
            eventName: "sessionStart",
            handlerType: "command",
            executionMode: "sync",
            scope: "turn",
            sourcePath: "/workspace/.codex/hooks.json",
            source: "project",
            displayOrder: 0,
            status: "running",
            statusMessage: null,
            startedAt: 1,
            completedAt: null,
            durationMs: null,
            entries: [{ kind: "context", text: "Injected for the model" }],
          };
          const quietRun = { ...run, id: "quiet-hook-run" };
          const review = {
            threadId: nativeThreadId,
            turnId: nativeTurnId,
            reviewId: "review",
            targetItemId: "read-skill",
            startedAtMs: 1,
            action: {
              type: "execve",
              source: "unifiedExec",
              program: "touch",
              argv: ["protected file.txt"],
              cwd: "/workspace",
            },
          };
          const transcript = makeCodexReplayTranscript({
            scenario: "turn-metadata",
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Review it." }),
              {
                type: "emit_inbound",
                label: "hook/started",
                frame: {
                  method: "hook/started",
                  params: { threadId: nativeThreadId, turnId: nativeTurnId, run },
                },
              },
              {
                type: "emit_inbound",
                label: "hook/completed",
                frame: {
                  method: "hook/completed",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    run: {
                      ...run,
                      status: "completed",
                      completedAt: 2,
                      durationMs: 1,
                      entries: [...run.entries, { kind: "warning", text: "Check the config" }],
                    },
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "quiet hook/completed",
                frame: {
                  method: "hook/completed",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    run: { ...quietRun, status: "completed", completedAt: 2, durationMs: 1 },
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "read-skill",
                frame: {
                  method: "item/completed",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    item: {
                      type: "commandExecution",
                      id: "read-skill",
                      command: "cat SKILL.md",
                      cwd: "/workspace",
                      processId: null,
                      source: "agent",
                      status: "completed",
                      commandActions: [
                        {
                          type: "read",
                          command: "cat SKILL.md",
                          name: "SKILL.md",
                          path: "/workspace/SKILL.md",
                        },
                      ],
                      aggregatedOutput: "Read it.",
                      exitCode: 0,
                      durationMs: 1,
                    },
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "review",
                frame: {
                  method: "item/autoApprovalReview/completed",
                  params: {
                    ...review,
                    completedAtMs: 2,
                    decisionSource: "agent",
                    review: {
                      status: "denied",
                      riskLevel: "low",
                      userAuthorization: "low",
                      rationale: "Not requested.",
                    },
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "reply",
                frame: {
                  method: "item/completed",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    item: {
                      type: "agentMessage",
                      id: "reply",
                      text: "Reviewed.",
                      phase: "final_answer",
                      delivery: null,
                      questions: null,
                      memoryCitation: {
                        entries: [
                          { path: "MEMORY.md", lineStart: 2, lineEnd: 4, note: "Convention." },
                        ],
                        threadIds: [],
                      },
                      moderation: {
                        moderated: true,
                        display: { mode: "block", version: 1, reason: { kind: "cyber" } },
                      },
                    },
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "complete",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                  },
                },
              },
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          const turnInput = makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("turn-metadata-attempt"),
            text: "Review it.",
          });
          yield* harness.runtime.startTurn(turnInput);
          yield* harness.firstTerminal;
          const latest = new Map<string, OrchestrationV2TurnItem>();
          for (const event of harness.events)
            if (event.type === "turn_item.updated") latest.set(event.turnItem.id, event.turnItem);
          const items = [...latest.values()];
          // A hook that only injected context for the model has nothing to show.
          const hooks = items.filter((item) => item.type === "hook_run");
          assert.lengthOf(hooks, 1);
          assert.deepInclude(hooks[0], {
            eventName: "sessionStart",
            source: "project",
            hookStatus: "completed",
            entries: [
              { kind: "context", text: "Injected for the model" },
              { kind: "warning", text: "Check the config" },
            ],
          });
          const reviewItem = items.find((item) => item.type === "approval_review");
          const command = items.find((item) => item.type === "command_execution");
          assert.deepInclude(reviewItem, {
            actionKind: "command",
            actionSummary: "touch 'protected file.txt'",
            decision: "denied",
            rationale: "Not requested.",
            targetItemId: command?.id ?? null,
          });
          assert.deepEqual(command?.type === "command_execution" ? command.commandActions : null, [
            {
              type: "read",
              command: "cat SKILL.md",
              name: "SKILL.md",
              path: "/workspace/SKILL.md",
            },
          ]);
          const reply = items.find((item) => item.type === "assistant_message");
          assert.deepEqual(reply?.type === "assistant_message" ? reply.memoryCitation : null, {
            entries: [{ path: "MEMORY.md", lineStart: 2, lineEnd: 4, note: "Convention." }],
            threadIds: [],
          });
          // The provider's verdict travels with the reply so every surface can honor it.
          assert.deepEqual(reply?.type === "assistant_message" ? reply.moderation : null, {
            moderated: true,
            display: { mode: "block", version: 1, reason: { kind: "cyber" } },
          });
          // Feed actual Adapter output to the outcome reader: assistant item identity is not root identity.
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const now = yield* DateTime.now;
          const common = { threadId: turnInput.threadId, occurredAt: now };
          yield* store.apply({
            ...common,
            id: EventId.make("outcome:thread"),
            type: "thread.created",
            payload: turnInput.appThread,
          });
          yield* store.apply({
            ...common,
            id: EventId.make("outcome:run"),
            type: "run.created",
            payload: {
              id: turnInput.runId,
              threadId: turnInput.threadId,
              ordinal: turnInput.runOrdinal,
              providerInstanceId: turnInput.providerThread.providerInstanceId,
              modelSelection: turnInput.modelSelection,
              providerThreadId: turnInput.providerThread.id,
              userMessageId: turnInput.message.messageId,
              rootNodeId: turnInput.rootNodeId,
              activeAttemptId: turnInput.attemptId,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          });
          for (const [index, event] of harness.events.entries()) {
            const base = { ...common, id: EventId.make(`outcome:item:${index}`) };
            if (event.type === "node.updated")
              yield* store.apply({ ...base, type: "node.updated", payload: event.node });
            if (event.type === "turn_item.updated")
              yield* store.apply({ ...base, type: "turn-item.updated", payload: event.turnItem });
          }
          const outcome = yield* store.getRunOutcome({
            threadId: turnInput.threadId,
            runId: turnInput.runId,
          });
          assert.isDefined(reply);
          assert.notStrictEqual(reply?.nodeId, turnInput.rootNodeId);
          assert.strictEqual(outcome?.finalAssistantItemId, reply?.id);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            ProjectionStore.layerMemory,
          ),
        ),
      ),
  );

  it.effect("keeps the pictures Codex viewed and generated with the chat", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-codex-pictures-" });
        const star = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 1)]);
        const drawn = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 2)]);
        const starPath = `${workspace}/luna-star.png`;
        const drawnPath = `${workspace}/generated_images/drawn.png`;
        const gonePath = `${workspace}/gone.png`;
        yield* fs.writeFile(starPath, star);
        const nativeThreadId = "pictures-thread";
        const nativeTurnId = "pictures-turn";
        const item = (method: "item/started" | "item/completed", value: object) => ({
          type: "emit_inbound" as const,
          label: `${method}/${(value as { id: string }).id}`,
          frame: {
            method,
            params: { threadId: nativeThreadId, turnId: nativeTurnId, item: value },
          },
        });
        const view = { type: "imageView", id: "view-star", path: `file://${starPath}` };
        const gone = { type: "imageView", id: "view-gone", path: gonePath };
        const generation = {
          type: "imageGeneration",
          id: "generate-drawing",
          revisedPrompt: "A small drawing",
          failure: null,
          generationId: null,
        };
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-pictures",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Look and draw." }),
            item("item/started", view),
            item("item/completed", view),
            item("item/started", { ...generation, status: "in_progress", result: "" }),
            item("item/completed", {
              ...generation,
              status: "completed",
              result: drawn.toString("base64"),
              savedPath: drawnPath,
            }),
            item("item/completed", gone),
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const serverConfig = yield* makeReplayServerConfig(transcript.scenario);
        const harness = yield* makeCodexReplayHarness(
          transcript,
          undefined,
          undefined,
          undefined,
          undefined,
          serverConfig,
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("pictures-attempt"),
            text: "Look and draw.",
          }),
        );
        yield* harness.firstTerminal;
        const updates = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
            ? [event.turnItem]
            : [],
        );
        const latest = (nativeId: string) =>
          updates.findLast((turnItem) => turnItem.nativeItemRef?.nativeId === nativeId);
        const keptBytes = (turnItem: OrchestrationV2TurnItem | undefined) =>
          Effect.gen(function* () {
            if (turnItem?.type !== "dynamic_tool") throw new Error("Expected a picture step");
            const [copy] = turnItem.attachments ?? [];
            assert.equal(copy?.type, "image");
            return Buffer.from(
              yield* fs.readFile(
                (yield* Effect.promise(() =>
                  resolveAttachmentPathById({
                    attachmentsDir: serverConfig.attachmentsDir,
                    attachmentId: copy!.id,
                  }),
                ))!,
              ),
            );
          });

        // A viewed picture is the step's own copy of the file Codex read.
        assert.deepInclude(latest("view-star"), {
          status: "completed",
          title: "View image",
          toolName: "imageView",
          viewedImagePath: starPath,
        });
        assert.deepEqual(yield* keptBytes(latest("view-star")), star);
        // A generated picture keeps the bytes Codex produced; it shows while it is generating.
        assert.isTrue(
          updates.some(
            (turnItem) =>
              turnItem.nativeItemRef?.nativeId === "generate-drawing" &&
              turnItem.status === "running",
          ),
        );
        assert.deepInclude(latest("generate-drawing"), {
          status: "completed",
          title: "Generate image",
          toolName: "imageGeneration",
          input: { prompt: "A small drawing" },
        });
        assert.notProperty(latest("generate-drawing"), "viewedImagePath");
        assert.deepEqual(yield* keptBytes(latest("generate-drawing")), drawn);
        // A missing file still identifies the inspection, with no readable attachment.
        const missing = latest("view-gone");
        assert.equal(missing?.type === "dynamic_tool" ? missing.viewedImagePath : null, gonePath);
        assert.deepEqual(missing?.unavailableImages, [
          { name: "gone.png", sourcePath: gonePath, reason: "source_missing" },
        ]);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("keeps an asynchronous Codex question actionable after the turn completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeThreadId = "async-question-thread";
        const nativeTurnId = "async-question-turn";
        const usage = {
          totalTokens: 15,
          inputTokens: 10,
          cachedInputTokens: 2,
          outputTokens: 5,
          reasoningOutputTokens: 1,
        };
        const transcript = makeCodexReplayTranscript({
          scenario: "async-question-and-billed-usage",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId,
              prompt: "Continue while I decide.",
            }),
            {
              type: "emit_inbound",
              frame: {
                method: "item/agentMessage/delta",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  itemId: "async-question-item",
                  delta: "Which branch?",
                },
              },
            },
            {
              type: "emit_inbound",
              label: "question",
              frame: {
                method: "item/completed",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  item: {
                    type: "agentMessage",
                    id: "async-question-item",
                    text: "Which branch?",
                    delivery: "async",
                    questions: [{ title: "Which branch?", options: ["main", "dev"] }],
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              label: "usage",
              frame: {
                method: "thread/tokenUsage/updated",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  tokenUsage: { total: usage, last: usage, modelContextWindow: 200_000 },
                },
              },
            },
            {
              type: "emit_inbound",
              label: "complete",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("async-question-attempt"),
            text: "Continue while I decide.",
          }),
        );
        yield* harness.firstTerminal;
        const requests = harness.events.flatMap((event) =>
          event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
        );
        assert.lengthOf(requests, 1);
        assert.equal(requests[0]?.status, "pending");
        assert.deepEqual(requests[0]?.responseCapability, {
          type: "message",
          replyFormat: "codex_question_reply",
        });
        const questionItem = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
        );
        assert.equal(questionItem?.type, "turn_item.updated");
        if (
          questionItem?.type === "turn_item.updated" &&
          questionItem.turnItem.type === "user_input_request"
        ) {
          assert.deepEqual(
            questionItem.turnItem.questions[0]?.options.map((option) => option.label),
            ["main", "dev"],
          );
          // Replies name each question the way Codex's own clients do; answering is optional.
          assert.equal(
            questionItem.turnItem.questions[0]?.id,
            codexAsyncQuestionId("async-question-item", 0),
          );
          assert.equal(questionItem.turnItem.questions[0]?.required, false);
          assert.equal(questionItem.turnItem.responseMode, "message");
        }
        const latestItem = harness.events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "async-question-item",
        );
        assert.equal(
          latestItem?.type === "turn_item.updated" && latestItem.turnItem.type,
          "user_input_request",
        );
        const projection = {
          runtimeRequests: requests,
          turnItems: [
            ...new Map(
              harness.events.flatMap((event) =>
                event.type === "turn_item.updated"
                  ? [[event.turnItem.id, event.turnItem] as const]
                  : [],
              ),
            ).values(),
          ],
        };
        const listed = pendingUserQuestionIds(projection.runtimeRequests);
        assert.lengthOf(listed, 1);
        assert.notProperty(readUserQuestion(projection, listed[0]!), "error");
        const questionNode = harness.events.find(
          (event) => event.type === "node.updated" && event.node.id === requests[0]?.nodeId,
        );
        assert.equal(
          questionNode?.type === "node.updated" && questionNode.node.countsForRun,
          false,
        );
        const contextReport = harness.events.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.tokenUsage !== undefined,
        );
        assert.equal(contextReport?.type, "provider_turn.updated");
        if (contextReport?.type === "provider_turn.updated") {
          assert.equal(
            contextReport.providerTurn.runAttemptId,
            RunAttemptId.make("async-question-attempt"),
          );
          assert.equal(contextReport.providerTurn.providerThreadId, harness.providerThread.id);
          assert.equal(contextReport.providerTurn.tokenUsage?.usedTokens, 15);
          assert.equal(contextReport.providerTurn.tokenUsage?.maxTokens, 200_000);
        }
        const completed = harness.events.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        assert.equal(completed?.type, "provider_turn.updated");
        if (completed?.type === "provider_turn.updated") {
          assert.deepEqual(completed.providerTurn.turnTokenUsage, {
            usageStatus: "complete",
            usageScope: "main_agent",
            hasSubagents: false,
            inputTokens: 10,
            cachedInputTokens: 2,
            outputTokens: 5,
            reasoningTokens: 1,
          });
        }
        assert.isEmpty(assistantMessages(harness.events));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([true, false])(
    "preserves native questionnaire metadata when blocking is %s",
    (isBlocking) =>
      Effect.gen(function* () {
        const nativeThreadId = "question-metadata-thread";
        const nativeTurnId = "question-metadata-turn";
        const prompt = "Choose the release destination.";
        let runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
        const transcript = makeCodexReplayTranscript({
          scenario: "question-metadata",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
            {
              type: "emit_inbound",
              frame: {
                id: "question-request",
                method: "item/tool/requestUserInput",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  itemId: "question-item",
                  isBlocking,
                  autoResolutionMs: 12_000,
                  questions: [
                    {
                      id: "destination",
                      header: "Destination",
                      question: "Where should it go?",
                      isOther: false,
                      isSecret: true,
                      options: [{ label: "Release", description: "Publish the release" }],
                    },
                    {
                      id: "notes",
                      header: "Notes",
                      question: "Any notes?",
                      isOther: true,
                      isSecret: false,
                      options: [],
                    },
                  ],
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: "question-request",
                result: {
                  answers: { destination: { answers: ["Release"] }, notes: { answers: ["Ready"] } },
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript, (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
            ? runtime!
                .respondToRuntimeRequest({
                  requestId: event.runtimeRequest.id,
                  answers: { destination: "Release", notes: "Ready" },
                })
                .pipe(Effect.orDie)
            : Effect.void,
        );
        runtime = harness.runtime;
        yield* runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("question-metadata-attempt"),
            text: prompt,
          }),
        );
        yield* harness.firstTerminal;
        const item = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request"
            ? [event.turnItem]
            : [],
        )[0];
        const request = harness.events.flatMap((event) =>
          event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
        )[0];
        assert.deepInclude(item, { isBlocking, autoResolutionMs: 12_000 });
        assert.deepInclude(request, { isBlocking, autoResolutionMs: 12_000 });
        assert.deepInclude(item?.questions[0], { allowCustomAnswer: false, isSecret: true });
        assert.deepInclude(item?.questions[1], { allowCustomAnswer: true, isSecret: false });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([
    { serverVersion: "0.156.1", restore: true, reminder: "Steps left: Build" },
    { serverVersion: "0.175.0", restore: false, reminder: "Steps left: Build" },
    { serverVersion: "0.179.0", restore: false, reminder: undefined },
    { serverVersion: "unknown", restore: false, reminder: "Steps left: Build" },
  ])(
    "restores only missing context after compaction on Codex $serverVersion",
    ({ serverVersion, restore, reminder }) =>
      Effect.gen(function* () {
        const nativeThreadId = "context-thread";
        const nativeTurnId = "context-turn";
        const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
          nativeThreadId,
          codexInput: [{ type: "text", text: "work" }],
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          hasAppTools: true,
        });
        assert.include(params.additionalContext?.nodex_runtime?.value ?? "", "running in Nodex");
        const entries = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId,
          prompt: "work",
          serverVersion,
        });
        const items = [
          ...(restore
            ? Object.entries(params.additionalContext ?? {}).map(
                ([key, entry]) => `<${key}>${entry.value}</${key}>`,
              )
            : []),
          ...(reminder === undefined ? [] : [reminder]),
        ].map((text) => ({
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text }],
        }));
        const injections = items.length ? [{ threadId: nativeThreadId, items }] : [];
        const transcript = makeCodexReplayTranscript({
          scenario: "restore-context",
          entries: [
            ...entries.slice(0, 5),
            { type: "expect_outbound", frame: { id: 3, method: "turn/start", params } },
            ...entries.slice(6),
            notification("compacted", "item/completed", {
              threadId: nativeThreadId,
              turnId: nativeTurnId,
              item: { type: "contextCompaction", id: "compact-context" },
            }),
            ...injections.flatMap((body) => request(4, "thread/inject_items", body, {})),
            notification("done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
            }),
          ],
        });
        // Injection failures are nonfatal, so also check for unexpected attempts.
        const sent: unknown[] = [];
        const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, body) =>
          Effect.sync(() => {
            if (method === "thread/inject_items") sent.push(body);
          }),
        );
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("test"),
          threadId: harness.threadId,
          providerSessionId: "context-session",
          providerInstanceId: ProviderInstanceId.make("codex"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer test",
          browserToolsAvailable: true,
        });
        yield* harness.runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("context-attempt"),
            text: "work",
          }),
          stepsReminder: Effect.succeed(reminder),
        });
        // A mismatched request stops the replay before the terminal notification.
        yield* awaitUntil(
          () => sent.length > 0 || harness.terminalEvents().length > 0,
          "context injection or completed turn",
        );
        assert.deepEqual(sent, injections);
        yield* harness.firstTerminal;
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("compacts Codex with the native RPC and completes the compaction turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeThreadId = "compact-thread";
        const nativeTurnId = "compact-turn";
        const item = { type: "contextCompaction", id: "compact-item" };
        const transcript = makeCodexReplayTranscript({
          scenario: "native-compaction",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "unused" }).slice(0, 5),
            {
              type: "expect_outbound",
              label: "compact",
              frame: {
                id: 3,
                method: "thread/compact/start",
                params: { threadId: nativeThreadId },
              },
            },
            { type: "emit_inbound", label: "compact", frame: { id: 3, result: {} } },
            {
              type: "emit_inbound",
              label: "start",
              frame: {
                method: "turn/started",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
                },
              },
            },
            ...(["item/started", "item/completed"] as const).map((method) => ({
              type: "emit_inbound" as const,
              label: method,
              frame: { method, params: { threadId: nativeThreadId, turnId: nativeTurnId, item } },
            })),
            {
              type: "emit_inbound",
              label: "complete",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        assert.isDefined(harness.runtime.compactThread);
        yield* harness.runtime.compactThread!(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("compact-attempt"),
            text: "/compact",
          }),
        );
        yield* harness.firstTerminal;
        const items = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "compaction"
            ? [event.turnItem]
            : [],
        );
        assert.deepEqual(
          items.map((entry) => entry.status),
          ["running", "completed"],
        );
        assert.equal(items[0]?.id, items[1]?.id);
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("reconciles a persisted unknown answer from a bounded native page after restart", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-resume-message-receipt";
        const nativeThreadId = `native-${scenario}-thread`;
        const messageId = MessageId.make("persisted-question-answer");
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "unused-turn",
          prompt: "unused",
        }).slice(0, 5);
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            {
              type: "expect_outbound",
              frame: {
                id: 3,
                method: "thread/resume",
                params: {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              frame: { id: 3, result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/items/list",
                params: {
                  threadId: nativeThreadId,
                  limit: 100,
                  sortDirection: "desc",
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 4,
                result: {
                  nextCursor: null,
                  backwardsCursor: null,
                  data: [
                    {
                      turnId: "previous-turn",
                      startedAtMs: null,
                      completedAtMs: null,
                      item: {
                        type: "userMessage",
                        id: "unrelated-server-message",
                        clientId: "someone-else",
                        content: [{ type: "text", text: "same answer" }],
                      },
                    },
                    {
                      turnId: "previous-turn",
                      startedAtMs: null,
                      completedAtMs: null,
                      item: {
                        type: "userMessage",
                        id: "accepted-before-restart",
                        clientId: messageId,
                        content: [{ type: "text", text: "same answer" }],
                      },
                    },
                  ],
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          threadId: harness.threadId,
          pendingDeliveries: [{ messageId, text: "same answer", attachments: [] }],
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        });
        yield* awaitUntil(
          () => harness.events.some((event) => event.type === "message.delivery.updated"),
          "restored native message receipt",
        );
        const receipts = harness.events.filter(
          (event) => event.type === "message.delivery.updated",
        );
        assert.lengthOf(receipts, 1);
        assert.deepInclude(receipts[0], {
          threadId: harness.threadId,
          messageId,
          delivery: "accepted",
          nativeItemRef: {
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeId: "accepted-before-restart",
            strength: "strong",
          },
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("sends one nested plugin setting to start, fork and cold resume", () => {
    const requested: ExecutionHost.OpenSessionPluginsRequest[] = [];
    return Effect.gen(function* () {
      const nativeThreadId = "native-plugin-scope";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId: "unused",
        prompt: "unused",
      }).slice(0, 5);
      const start = preamble[3] as Extract<
        CodexReplay.CodexAppServerReplayEntry,
        { type: "expect_outbound" }
      >;
      const overrides = {
        ...CodexAdapterV2.CODEX_THREAD_CONFIG,
        "mcp_servers.node_repl": { enabled: true },
        plugins: {
          "browser@nodex-desktop": { enabled: true },
          "example.local@market": { enabled: false },
        },
      };
      preamble[3] = {
        ...start,
        frame: { id: 2, method: "thread/start", params: { config: overrides } },
      };
      const transcript = makeCodexReplayTranscript({
        scenario: "scoped-plugins",
        entries: [
          ...preamble,
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/fork",
              params: {
                threadId: nativeThreadId,
                excludeTurns: true,
                config: overrides,
              },
            },
          },
          {
            type: "emit_inbound",
            frame: {
              id: 3,
              result: codexReplayThreadResult({
                nativeThreadId: "forked",
                forkedFromId: nativeThreadId,
              }),
            },
          },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "thread/resume",
              params: {
                threadId: nativeThreadId,
                excludeTurns: true,
                config: overrides,
              },
            },
          },
          {
            type: "emit_inbound",
            frame: { id: 4, result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      yield* harness.runtime.forkThread({
        sourceProviderThread: harness.providerThread,
        targetThreadId: ThreadId.make("fork-target"),
      });
      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: null,
          systemPrompt: { name: "Mine", text: null, nodex: true, mods: false, instructions: true },
        },
      });
      // A chat whose own system prompt leaves Mods out asks for none of them.
      assert.deepEqual(
        requested.map(({ onlyPluginIds }) => onlyPluginIds),
        [undefined, undefined, []],
      );
    }).pipe(
      Effect.provideService(ExecutionHost.ExecutionHost, {
        prepareTurn: () => Effect.succeed({}),
        prepareThread: () =>
          Effect.succeed({
            config: {
              "plugins.browser@nodex-desktop.enabled": true,
              "mcp_servers.node_repl": { enabled: true },
            },
          }),
        openPlugins: (request) =>
          Effect.sync(() => {
            requested.push(request);
            return {
              revision: Effect.succeed("revision"),
              plugins: {
                revision: "revision",
                skillsRoot: null,
                skills: [],
                claudePlugins: [],
                mcpServers: [],
                pluginIds: [],
                codexDisabledPluginIds: ["example.local@market"],
              },
            };
          }),
      }),
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
      Effect.scoped,
    );
  });

  it.effect("resumes a provider thread without requesting or decoding its history", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-resume-metadata";
        const nativeThreadId = `native-${scenario}-thread`;
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "unused-turn",
          prompt: "unused-prompt",
        }).slice(0, 5);
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            {
              type: "expect_outbound",
              label: "thread/resume",
              frame: {
                id: 3,
                method: "thread/resume",
                params: {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/resume",
              frame: { id: 3, result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const resumed = yield* harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        });

        assert.equal(resumed.nativeThreadRef?.nativeId, nativeThreadId);
        assert.equal(resumed.status, "idle");
        assert.equal(DateTime.toEpochMillis(resumed.updatedAt), 1782622450000);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(
    (
      [
        ["recovers archived-session errors", "session saved-thread is archived", 0, ""],
        [
          "recovers unarchive hints",
          "Run `codex unarchive saved-thread` to unarchive it first.",
          0,
          "",
        ],
        ["preserves missing-thread errors", "thread not found", 3, "thread not found"],
        ["preserves missing-rollout errors", "no rollout found", 3, "no rollout found"],
        ["preserves authentication errors", "authentication failed", 3, "authentication failed"],
        [
          "preserves archived-workspace errors",
          "workspace is archived",
          3,
          "workspace is archived",
        ],
        [
          "preserves unrelated archive-path errors",
          "permission denied reading archived_sessions/saved-thread",
          3,
          "permission denied reading archived_sessions/saved-thread",
        ],
        [
          "propagates unarchive missing-thread errors",
          "session saved-thread is archived",
          4,
          "thread not found",
        ],
        [
          "propagates unarchive archived errors",
          "session saved-thread is archived",
          4,
          "session saved-thread is archived",
        ],
        [
          "propagates retry missing-thread errors",
          "session saved-thread is archived",
          5,
          "thread not found",
        ],
        [
          "does not retry archived errors twice",
          "session saved-thread is archived",
          5,
          "session saved-thread is archived",
        ],
      ] as const
    ).map(([name, resumeError, failAt, finalError]) => ({ name, resumeError, failAt, finalError })),
  )("$name", ({ name, resumeError, failAt, finalError }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeThreadId = "saved-thread";
        const params = {
          threadId: nativeThreadId,
          excludeTurns: true,
          cwd: CODEX_TEST_RUNTIME_POLICY.cwd,
          model: CODEX_TEST_MODEL_SELECTION.model,
          config: CodexAdapterV2.CODEX_THREAD_CONFIG,
        };
        const entries: Array<CodexReplay.CodexAppServerReplayEntry> = [
          ...codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused-turn",
            prompt: "unused-prompt",
          }).slice(0, 5),
          {
            type: "expect_outbound",
            label: "resume archived thread",
            frame: { id: 3, method: "thread/resume", params },
          },
          {
            type: "emit_inbound",
            label: "resume error",
            frame: { id: 3, error: { code: -32600, message: resumeError } },
          },
        ];
        if (failAt !== 3) {
          entries.push(
            {
              type: "expect_outbound",
              label: "unarchive same thread",
              frame: { id: 4, method: "thread/unarchive", params: { threadId: nativeThreadId } },
            },
            {
              type: "emit_inbound",
              label: "unarchive result",
              frame:
                failAt === 4
                  ? { id: 4, error: { code: -32600, message: finalError } }
                  : { id: 4, result: { thread: { turns: [{ type: "unknown-history-item" }] } } },
            },
          );
        }
        if (failAt === 0 || failAt === 5) {
          entries.push(
            {
              type: "expect_outbound",
              label: "retry identical resume",
              frame: { id: 5, method: "thread/resume", params },
            },
            {
              type: "emit_inbound",
              label: "retry result",
              frame:
                failAt === 5
                  ? { id: 5, error: { code: -32600, message: finalError } }
                  : {
                      id: 5,
                      result: {
                        thread: {
                          id: nativeThreadId,
                          updatedAt: 1782622450,
                          turns: [{ type: "unknown-history-item" }],
                        },
                      },
                    },
            },
          );
        }
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: name, entries }),
        );
        const resume = harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        });
        if (failAt !== 0) {
          const error = yield* Effect.flip(resume);
          assert.equal(error._tag, "ProviderAdapterResumeThreadError");
          assert.nestedPropertyVal(error, "cause.errorMessage", finalError);
          assert.nestedPropertyVal(
            error,
            "cause.method",
            failAt === 4 ? "thread/unarchive" : "thread/resume",
          );
          assert.nestedPropertyVal(error, "cause.requestId", String(failAt));
          return;
        }
        const resumed = yield* resume;
        assert.equal(resumed.id, harness.providerThread.id);
        assert.equal(resumed.nativeThreadRef?.nativeId, nativeThreadId);
        assert.deepEqual(
          resumed.nativeConversationHeadRef,
          harness.providerThread.nativeConversationHeadRef,
        );
        assert.equal(resumed.status, "idle");
        assert.equal(DateTime.toEpochMillis(resumed.updatedAt), 1782622450000);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("continues an interrupted native thread with empty input and reasoning summaries", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-restart-promptless";
        const nativeThreadId = "native-restart-promptless";
        const nativeTurnId = "turn-restart-promptless";
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId,
          prompt: "unused",
        }).slice(0, 5);
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            {
              type: "expect_outbound",
              label: "resume",
              frame: {
                id: 3,
                method: "thread/resume",
                params: {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "resume",
              frame: { id: 3, result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
            },
            {
              type: "expect_outbound",
              label: "continue",
              frame: {
                id: 4,
                method: "turn/start",
                params: {
                  threadId: nativeThreadId,
                  input: [],
                  cwd: "/workspace",
                  model: "gpt-5.4",
                  approvalPolicy: "never",
                  approvalsReviewer: "user",
                  sandboxPolicy: { type: "dangerFullAccess" },
                  summary: "detailed",
                },
              },
            },
            {
              type: "emit_inbound",
              label: "continue",
              frame: {
                id: 4,
                result: { turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }) },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const resumed = yield* harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        });
        yield* harness.runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: resumed,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-restart-promptless"),
            text: "Continue where you left off.",
          }),
          restartContinuationOfRunId: RunId.make("run-before-restart"),
        });
        assert.equal(resumed.nativeThreadRef?.nativeId, nativeThreadId);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("resolves retryable app-server errors on resumed provider activity", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-provider-api-retry";
        const nativeThreadId = `native-${scenario}-thread`;
        const nativeTurnId = `native-${scenario}-turn`;
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId,
              prompt: "Open github.com.",
            }),
            {
              type: "emit_inbound",
              label: "error/retry",
              frame: {
                method: "error",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  willRetry: true,
                  error: {
                    message: "Reconnecting... 2/5",
                    additionalDetails: "The response stream disconnected.",
                    codexErrorInfo: {
                      responseStreamDisconnected: { httpStatusCode: 529 },
                    },
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              label: "item/started/after-retry",
              frame: {
                method: "item/started",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  startedAtMs: 1782622445000,
                  item: {
                    type: "commandExecution",
                    id: "command-after-provider-retry",
                    command: "pwd",
                    cwd: "/workspace",
                    processId: "42",
                    source: "unifiedExecStartup",
                    status: "inProgress",
                    commandActions: [{ type: "unknown", command: "pwd" }],
                    aggregatedOutput: null,
                    exitCode: null,
                    durationMs: null,
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              label: "item/completed/after-retry",
              frame: {
                method: "item/completed",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  completedAtMs: 1782622445010,
                  item: {
                    type: "commandExecution",
                    id: "command-after-provider-retry",
                    command: "pwd",
                    cwd: "/workspace",
                    processId: "42",
                    source: "unifiedExecStartup",
                    status: "completed",
                    commandActions: [{ type: "unknown", command: "pwd" }],
                    aggregatedOutput: "/workspace\n",
                    exitCode: 0,
                    durationMs: 10,
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-provider-api-retry"),
            text: "Open github.com.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "Codex retry recovery");

        const retryItems = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.retry !== undefined
            ? [event.turnItem]
            : [],
        );
        assert.lengthOf(retryItems, 2);
        assert.equal(retryItems[0]?.status, "running");
        assert.equal(retryItems[0]?.failure.code, "responseStreamDisconnected");
        assert.deepEqual(retryItems[0]?.retry, {
          attempt: 2,
          maxAttempts: 5,
          retryDelayMs: null,
        });
        assert.equal(retryItems[1]?.id, retryItems[0]?.id);
        assert.equal(retryItems[1]?.status, "completed");
        assert.equal(retryItems[1]?.title, "Provider recovered");

        const recoveredIndex = harness.events.findIndex(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "error" &&
            event.turnItem.status === "completed",
        );
        const resumedCommandIndex = harness.events.findIndex(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.input === "pwd",
        );
        const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");
        assert.isAtLeast(recoveredIndex, 0);
        assert.isAbove(resumedCommandIndex, recoveredIndex);
        assert.isAbove(terminalIndex, resumedCommandIndex);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("stamps Codex items with their own start time, not the turn's", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-item-start-times";
        const nativeThreadId = `native-${scenario}-thread`;
        const nativeTurnId = `native-${scenario}-turn`;
        const commandLifecycle = (id: string, startedAtMs: number) =>
          (["started", "completed"] as const).map((phase) => ({
            type: "emit_inbound" as const,
            label: `item/${phase}/${id}`,
            frame: {
              method: `item/${phase}`,
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                ...(phase === "started" ? { startedAtMs } : { completedAtMs: startedAtMs + 10 }),
                item: {
                  type: "commandExecution",
                  id,
                  command: "pwd",
                  cwd: "/workspace",
                  processId: "42",
                  source: "unifiedExecStartup",
                  status: phase === "started" ? "inProgress" : "completed",
                  commandActions: [{ type: "unknown", command: "pwd" }],
                  aggregatedOutput: phase === "started" ? null : "/workspace\n",
                  exitCode: phase === "started" ? null : 0,
                  durationMs: phase === "started" ? null : 10,
                },
              },
            },
          }));
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Run two commands." }),
            ...commandLifecycle("first-command", 1782622445000),
            ...commandLifecycle("second-command", 1782622505000),
            ...(["started", "completed"] as const).map((phase) => ({
              type: "emit_inbound" as const,
              label: `item/${phase}/compaction`,
              frame: {
                method: `item/${phase}`,
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  ...(phase === "started"
                    ? { startedAtMs: 1782622565000 }
                    : { completedAtMs: 1782622575000 }),
                  item: { type: "contextCompaction", id: "compaction" },
                },
              },
            })),
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-codex-item-start-times"),
            text: "Run two commands.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "Codex item start times");

        const startedAtByItem = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          (event.turnItem.type === "command_execution" || event.turnItem.type === "compaction")
            ? [[event.turnItem.nativeItemRef?.nativeId, event.turnItem.startedAt] as const]
            : [],
        );
        assert.deepEqual(
          startedAtByItem.map(([id, startedAt]) => [id, startedAt?.epochMilliseconds]),
          [
            ["first-command", 1782622445000],
            ["first-command", 1782622445000],
            ["second-command", 1782622505000],
            ["second-command", 1782622505000],
            ["compaction", 1782622565000],
            ["compaction", 1782622565000],
          ],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["completed", "interrupted"] as const)(
    "retains Codex reasoning parts when the turn is %s",
    (terminalStatus) =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = `codex-reasoning-${terminalStatus}`;
          const nativeThreadId = `native-${scenario}-thread`;
          const nativeTurnId = `native-${scenario}-turn`;
          const prompt = "Explain the check.";
          const transcript = makeCodexReplayTranscript({
            scenario,
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
              ...[
                {
                  method: "item/reasoning/summaryTextDelta",
                  params: { itemId: "thought", summaryIndex: 0, delta: "Summary " },
                },
                {
                  method: "item/reasoning/summaryTextDelta",
                  params: { itemId: "thought", summaryIndex: 0, delta: "one" },
                },
                {
                  method: "item/reasoning/summaryTextDelta",
                  params: { itemId: "thought", summaryIndex: 1, delta: "Summary two" },
                },
                {
                  method: "item/reasoning/textDelta",
                  params: { itemId: "thought", contentIndex: 0, delta: "Raw trace" },
                },
                {
                  method: "item/completed",
                  params: {
                    item: {
                      type: "commandExecution",
                      id: "after-thought",
                      command: "pwd",
                      cwd: "/workspace",
                      processId: "42",
                      source: "unifiedExecStartup",
                      status: "completed",
                      commandActions: [{ type: "unknown", command: "pwd" }],
                      aggregatedOutput: "/workspace",
                      exitCode: 0,
                      durationMs: 1,
                    },
                  },
                },
                ...(terminalStatus === "completed"
                  ? [
                      {
                        method: "item/completed",
                        params: {
                          item: {
                            type: "reasoning",
                            id: "thought",
                            summary: ["Final summary one", "Summary two"],
                            content: ["Raw trace"],
                          },
                        },
                      },
                      {
                        method: "item/completed",
                        params: {
                          item: {
                            type: "reasoning",
                            id: "completion-only",
                            summary: ["Completion without deltas"],
                            content: [],
                          },
                        },
                      },
                      {
                        method: "item/reasoning/textDelta",
                        params: {
                          itemId: "delta-only",
                          contentIndex: 0,
                          delta: "Retained when completion omits content",
                        },
                      },
                      {
                        method: "item/completed",
                        params: {
                          item: { type: "reasoning", id: "delta-only", summary: [], content: [] },
                        },
                      },
                    ]
                  : []),
              ].map((event, index) => ({
                type: "emit_inbound" as const,
                label: `reasoning-${index}`,
                frame: {
                  method: event.method,
                  params: { threadId: nativeThreadId, turnId: nativeTurnId, ...event.params },
                },
              })),
              {
                type: "emit_inbound",
                label: "turn/completed",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: nativeTurnId, status: terminalStatus }),
                  },
                },
              },
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-${scenario}`),
              text: prompt,
            }),
          );
          yield* harness.firstTerminal;
          const latest = new Map(
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "reasoning"
                ? [[event.turnItem.id, event.turnItem] as const]
                : [],
            ),
          );
          assert.deepEqual(
            [...latest.values()].map((item) => item.text),
            terminalStatus === "completed"
              ? [
                  "Final summary one",
                  "Summary two",
                  "Raw trace",
                  "Completion without deltas",
                  "Retained when completion omits content",
                ]
              : ["Summary one", "Summary two", "Raw trace"],
          );
          assert.isTrue([...latest.values()].every((item) => item.status === terminalStatus));
          assert.isTrue([...latest.values()].every((item) => item.streaming === false));
          assert.isTrue(
            [...latest.values()].every(
              (item) => item.runId !== null && item.providerTurnId !== null,
            ),
          );
          assert.equal(new Set([...latest.values()].map((item) => item.ordinal)).size, latest.size);
          const command = harness.events.find(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
          );
          assert.isDefined(command);
          if (command?.type === "turn_item.updated") {
            assert.isTrue(
              [...latest.values()]
                .slice(0, 3)
                .every((item) => item.ordinal < command.turnItem.ordinal),
            );
          }
          assert.deepEqual(assistantMessages(harness.events), []);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  const finalAnswerTranscript = (
    scenario: string,
    answers: ReadonlyArray<{
      readonly id: string;
      readonly text: string;
      readonly phase?: "commentary" | "partial_answer" | "final_answer" | null;
      readonly omitPhase?: boolean;
      readonly deltas?: readonly string[];
      readonly completionDelayMs?: number;
    }>,
  ) => {
    const nativeThreadId = `native-${scenario}-thread`;
    const nativeTurnId = `native-${scenario}-turn`;
    const prompt = "Reply with the requested recovery marker.";
    return makeCodexReplayTranscript({
      scenario,
      entries: [
        ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
        ...answers.flatMap(
          (answer, index): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> => {
            const phase = answer.omitPhase
              ? {}
              : { phase: answer.phase === undefined ? ("final_answer" as const) : answer.phase };
            const completed: CodexReplay.CodexAppServerReplayEntry = {
              type: "emit_inbound",
              label: `item/completed/${answer.id}`,
              ...(answer.completionDelayMs === undefined
                ? {}
                : { afterMs: answer.completionDelayMs }),
              frame: {
                method: "item/completed",
                params: {
                  item: {
                    type: "agentMessage",
                    id: answer.id,
                    text: answer.text,
                    ...phase,
                    memoryCitation: null,
                  },
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  completedAtMs: 1782622441000 + index,
                },
              },
            };
            if (!answer.deltas) {
              return [completed];
            }
            return [
              {
                type: "emit_inbound",
                label: `item/started/${answer.id}`,
                frame: {
                  method: "item/started",
                  params: {
                    item: {
                      type: "agentMessage",
                      id: answer.id,
                      text: "",
                      ...phase,
                      memoryCitation: null,
                    },
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    startedAtMs: 1782622440500 + index,
                  },
                },
              },
              ...answer.deltas.map((delta, part): CodexReplay.CodexAppServerReplayEntry => ({
                type: "emit_inbound",
                label: `item/agentMessage/delta/${answer.id}/${part}`,
                ...(part === 0 ? {} : { afterMs: 75 }),
                frame: {
                  method: "item/agentMessage/delta",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    itemId: answer.id,
                    delta,
                  },
                },
              })),
              completed,
            ];
          },
        ),
        {
          type: "emit_inbound",
          label: "turn/completed",
          frame: {
            method: "turn/completed",
            params: {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
            },
          },
        },
      ],
    });
  };

  it.effect("suppresses a trailing empty final answer after a non-empty final answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-redundant-empty-final", [
          { id: "answer-non-empty", text: "CODEX_RECOVERY_OK" },
          { id: "answer-empty", text: "" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-redundant-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["CODEX_RECOVERY_OK"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("streams text on the turn item and sends the message once, when it completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-streamed-message-once", [
          {
            id: "answer",
            text: "CODEX_RECOVERY_OK",
            deltas: ["CODEX_", "RECOVERY_OK"],
            completionDelayMs: 75,
          },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-streamed-message-once"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("50 millis");
        yield* awaitUntil(
          () => assistantTurnItems(harness.events).length === 1,
          "streamed turn item",
        );
        assert.deepEqual(
          assistantTurnItems(harness.events).map(({ text, streaming }) => ({ text, streaming })),
          [{ text: "CODEX_", streaming: true }],
        );
        assert.deepEqual(assistantMessages(harness.events), []);

        yield* TestClock.adjust("75 millis");
        yield* awaitUntil(
          () => assistantTurnItems(harness.events).length === 2,
          "second text update",
        );
        assert.equal(assistantTurnItems(harness.events).at(-1)?.text, "CODEX_RECOVERY_OK");

        yield* TestClock.adjust("25 millis");
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "node.updated" && event.node.kind === "assistant_message"
              ? [event.node.status]
              : [],
          ),
          ["running", "completed"],
        );
        assert.deepEqual(
          assistantMessages(harness.events).map(({ message }) => ({
            text: message.text,
            streaming: message.streaming,
          })),
          [{ text: "CODEX_RECOVERY_OK", streaming: false }],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("suppresses a later streamed duplicate final answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-streamed-duplicate-final", [
          { id: "answer-original", text: "CODEX_RECOVERY_OK" },
          {
            id: "answer-duplicate",
            text: "CODEX_RECOVERY_OK",
            deltas: ["CODEX_RECOVERY_OK"],
            completionDelayMs: 100,
          },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-streamed-duplicate-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => assistantMessages(harness.events).length === 1, "original answer");
        yield* Effect.yieldNow;
        yield* TestClock.adjust("50 millis");
        yield* Effect.yieldNow;

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["CODEX_RECOVERY_OK"],
        );

        yield* TestClock.adjust("50 millis");
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["CODEX_RECOVERY_OK"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("buffers an overlapping later final stream until duplicate detection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-overlapping-duplicate-final";
        const nativeThreadId = `native-${scenario}-thread`;
        const nativeTurnId = `native-${scenario}-turn`;
        const answerItem = (id: string, text: string) => ({
          type: "agentMessage" as const,
          id,
          text,
          phase: "final_answer" as const,
          memoryCitation: null,
        });
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId,
              prompt: "Reply with the requested recovery marker.",
            }),
            ...["answer-overlap-original", "answer-overlap-duplicate"].flatMap(
              (itemId, index): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> => [
                {
                  type: "emit_inbound",
                  label: `item/started/${itemId}`,
                  frame: {
                    method: "item/started",
                    params: {
                      item: answerItem(itemId, ""),
                      threadId: nativeThreadId,
                      turnId: nativeTurnId,
                      startedAtMs: 1782622440500 + index,
                    },
                  },
                },
                {
                  type: "emit_inbound",
                  label: `item/agentMessage/delta/${itemId}`,
                  frame: {
                    method: "item/agentMessage/delta",
                    params: {
                      threadId: nativeThreadId,
                      turnId: nativeTurnId,
                      itemId,
                      delta: "CODEX_RECOVERY_OK",
                    },
                  },
                },
              ],
            ),
            {
              type: "emit_inbound",
              label: "item/completed/answer-overlap-original",
              afterMs: 100,
              frame: {
                method: "item/completed",
                params: {
                  item: answerItem("answer-overlap-original", "CODEX_RECOVERY_OK"),
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  completedAtMs: 1782622441000,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "item/completed/answer-overlap-duplicate",
              frame: {
                method: "item/completed",
                params: {
                  item: answerItem("answer-overlap-duplicate", "CODEX_RECOVERY_OK"),
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  completedAtMs: 1782622441001,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-overlapping-duplicate-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("50 millis");
        yield* Effect.yieldNow;

        assert.equal(new Set(assistantTurnItems(harness.events).map((item) => item.id)).size, 1);

        yield* TestClock.adjust("50 millis");
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        assert.equal(
          new Set(assistantMessages(harness.events).map((event) => event.message.id)).size,
          1,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("preserves a sole empty final answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-sole-empty-final", [
          { id: "answer-empty", text: "" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-sole-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          [""],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("suppresses a second empty final answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-duplicate-empty-final", [
          { id: "answer-empty-original", text: "" },
          { id: "answer-empty-duplicate", text: "" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-duplicate-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          [""],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    { phase: null, expected: undefined },
    { phase: "commentary" as const, expected: "commentary" },
    { phase: "partial_answer" as const, expected: "final" },
    { phase: "final_answer" as const, expected: "final" },
  ])("preserves Codex phase $phase as $expected", ({ phase, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript(`codex-phase-${phase}`, [
          { id: "phase-item", text: "I'll review the branch.", phase },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-phase-${phase}`),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        const items = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          !event.turnItem.streaming
            ? [event.turnItem]
            : [],
        );
        assert.isNotEmpty(items);
        assert.equal(items.at(-1)?.responseKind, expected);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("preserves an empty final answer when only commentary preceded it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-commentary-then-empty-final", [
          { id: "answer-commentary", text: "Working on it.", phase: "commentary" },
          { id: "answer-empty", text: "" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-commentary-then-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["Working on it.", ""],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("suppresses an empty final answer after a non-empty unknown-phase answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-unknown-non-empty-then-empty-final", [
          { id: "answer-non-empty", text: "CODEX_RECOVERY_OK", phase: null },
          { id: "answer-empty", text: "" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-unknown-non-empty-then-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["CODEX_RECOVERY_OK"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("suppresses a trailing empty answer with an omitted phase", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-final-then-empty-unknown", [
          { id: "answer-non-empty", text: "CODEX_RECOVERY_OK" },
          { id: "answer-empty", text: "", omitPhase: true },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-final-then-empty-unknown"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["CODEX_RECOVERY_OK"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("keeps a later non-empty final answer after an initial empty final answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transcript = finalAnswerTranscript("codex-empty-then-non-empty-final", [
          { id: "answer-empty", text: "" },
          { id: "answer-non-empty", text: "CODEX_RECOVERY_OK" },
        ]);
        const harness = yield* makeCodexReplayHarness(transcript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-empty-then-non-empty-final"),
            text: "Reply with the requested recovery marker.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");

        assert.deepEqual(
          assistantMessages(harness.events).map((event) => event.message.text),
          ["", "CODEX_RECOVERY_OK"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const BG_SCENARIO = "codex-bg-exec-wake";
  const BG_NATIVE_THREAD = "native-codex-bg-thread";
  const BG_NATIVE_TURN = "native-codex-bg-turn";
  const BG_COMMAND_ITEM = "call-codex-bg-command";
  const BG_COMMAND = "sleep 20 && echo CODEX_BG_WAKE_DONE";
  const BG_PROMPT = "Start the sleep in the background and reply STARTED.";

  const backgroundCommandItem = (status: "inProgress" | "completed"): Record<string, unknown> => ({
    type: "commandExecution",
    id: BG_COMMAND_ITEM,
    command: BG_COMMAND,
    cwd: "/workspace",
    processId: "4242",
    source: "unifiedExecStartup",
    status,
    commandActions: [{ type: "unknown", command: BG_COMMAND }],
    aggregatedOutput: status === "completed" ? "CODEX_BG_WAKE_DONE\n" : null,
    exitCode: status === "completed" ? 0 : null,
    durationMs: status === "completed" ? 25_000 : null,
  });

  const backgroundExecTranscript = makeCodexReplayTranscript({
    scenario: BG_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: BG_NATIVE_THREAD,
        nativeTurnId: BG_NATIVE_TURN,
        prompt: BG_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/command",
        frame: {
          method: "item/started",
          params: {
            item: backgroundCommandItem("inProgress"),
            threadId: BG_NATIVE_THREAD,
            turnId: BG_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/root-answer",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "root-answer-bg",
              text: "STARTED",
              phase: "final_answer",
              memoryCitation: null,
            },
            threadId: BG_NATIVE_THREAD,
            turnId: BG_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: BG_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: BG_NATIVE_TURN, status: "completed" }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/command-late",
        afterMs: 30_000,
        frame: {
          method: "item/completed",
          params: {
            item: backgroundCommandItem("completed"),
            threadId: BG_NATIVE_THREAD,
            turnId: BG_NATIVE_TURN,
            completedAtMs: 1782622465500,
          },
        },
      },
    ],
  });

  const commandOutputDelta = (
    delta: string,
    afterMs = 0,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    afterMs,
    frame: {
      method: "item/commandExecution/outputDelta",
      params: {
        threadId: BG_NATIVE_THREAD,
        turnId: BG_NATIVE_TURN,
        itemId: BG_COMMAND_ITEM,
        delta,
      },
    },
  });

  const backgroundRoster = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    nativeThreadId?: string,
  ) =>
    events
      .flatMap((event) =>
        event.type === "provider_thread.updated" &&
        (nativeThreadId === undefined ||
          event.providerThread.nativeThreadRef?.nativeId === nativeThreadId)
          ? [event.providerThread.pendingBackgroundTasks ?? []]
          : [],
      )
      .at(-1) ?? [];

  const recordBackgroundLists =
    (
      calls: number[],
      terminals?: () => ReadonlyArray<{ itemId: string; processId: string; command: string }>,
    ) =>
    (
      client: CodexClient.CodexAppServerClient["Service"],
    ): CodexClient.CodexAppServerClient["Service"] => ({
      ...client,
      raw: {
        ...client.raw,
        request: (method, params) =>
          method !== "thread/backgroundTerminals/list"
            ? client.raw.request(method, params)
            : DateTime.now.pipe(
                Effect.tap((now) =>
                  Effect.sync(() => {
                    calls.push(DateTime.toEpochMillis(now));
                  }),
                ),
                Effect.andThen(
                  terminals === undefined
                    ? client.raw.request(method, params)
                    : Effect.sync(() => ({ data: terminals(), nextCursor: null })),
                ),
              ),
      },
    });

  it.effect(
    "removes an exited terminal immediately on item completion and stops polling the idle thread",
    () =>
      Effect.gen(function* () {
        const calls: number[] = [];
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-terminal-exit-notification",
          entries: backgroundExecTranscript.entries.map((entry) =>
            entry.type === "emit_inbound" && entry.label === "item/completed/command-late"
              ? { ...entry, afterMs: 1_000 }
              : entry,
          ),
        });
        const harness = yield* makeCodexReplayHarness(
          transcript,
          undefined,
          undefined,
          undefined,
          recordBackgroundLists(calls),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("exit-notification"),
            text: BG_PROMPT,
          }),
        );
        yield* harness.firstTerminal;
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 1,
          "live terminal roster",
        );
        const discoveryCalls = calls.length;
        yield* TestClock.adjust("1 second");
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 0,
          "exit notification roster clear",
        );
        assert.lengthOf(calls, discoveryCalls);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(calls, discoveryCalls);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("never lists background terminals for a thread that stays idle", () =>
    Effect.gen(function* () {
      const calls: number[] = [];
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-idle-terminal-roster",
        entries: codexReplayPreamble({
          nativeThreadId: "idle",
          nativeTurnId: "unused",
          prompt: "unused",
        }).slice(0, 5),
      });
      const harness = yield* makeCodexReplayHarness(
        transcript,
        undefined,
        undefined,
        undefined,
        recordBackgroundLists(calls),
      );
      yield* TestClock.adjust("1 hour");
      assert.deepEqual(calls, []);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("backs off unchanged terminal rosters to 30 seconds and resets on a command exit", () =>
    Effect.gen(function* () {
      const calls: number[] = [];
      const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
      let terminals = [
        { itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND },
        { itemId: "sibling", processId: "4243", command: "npm run dev" },
      ];
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-terminal-backoff",
        entries: backgroundExecTranscript.entries.map((entry) =>
          entry.type === "emit_inbound" && entry.label === "item/completed/command-late"
            ? { ...entry, afterMs: 91_000 }
            : entry,
        ),
      });
      const harness = yield* makeCodexReplayHarness(
        transcript,
        undefined,
        undefined,
        undefined,
        recordBackgroundLists(calls, () => terminals),
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("terminal-backoff"),
          text: BG_PROMPT,
        }),
      );
      yield* harness.firstTerminal;
      yield* awaitUntil(
        () => backgroundRoster(harness.events).length === 2,
        "live terminal roster",
      );
      const discoveryCalls = calls.length;
      for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
        yield* TestClock.adjust(delay);
      assert.deepEqual(
        calls.slice(discoveryCalls).map((time) => time - startedAt),
        [2_000, 6_000, 14_000, 30_000, 60_000, 90_000],
      );
      terminals = terminals.slice(1);
      yield* TestClock.adjust("1 second");
      yield* awaitUntil(
        () => backgroundRoster(harness.events).length === 1,
        "exited terminal removal",
      );
      assert.equal(calls.at(-1)! - startedAt, 91_000);
      yield* TestClock.adjust("1999 millis");
      assert.equal(calls.at(-1)! - startedAt, 91_000);
      yield* TestClock.adjust("1 millis");
      assert.equal(calls.at(-1)! - startedAt, 93_000);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect.each(["clean", "terminate"] as const)(
    "updates the roster immediately after a native %s response",
    (operation) =>
      Effect.gen(function* () {
        const calls: number[] = [];
        let terminals = [
          { itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND },
          { itemId: "sibling", processId: "4243", command: "npm run dev" },
        ];
        const transcript = makeCodexReplayTranscript({
          scenario: `codex-native-terminal-${operation}`,
          entries: [
            ...backgroundExecTranscript.entries.slice(0, -1),
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: `thread/backgroundTerminals/${operation}`,
                params: {
                  threadId: BG_NATIVE_THREAD,
                  ...(operation === "terminate" ? { processId: "4242" } : {}),
                },
              },
            },
            {
              type: "emit_inbound",
              frame: { id: 4, result: operation === "clean" ? {} : { terminated: true } },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(
          transcript,
          undefined,
          undefined,
          undefined,
          recordBackgroundLists(calls, () => terminals),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`native-${operation}`),
            text: BG_PROMPT,
          }),
        );
        yield* harness.firstTerminal;
        yield* TestClock.adjust(0);
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 2,
          "live terminal roster",
        );
        const discoveryCalls = calls.length;
        terminals = operation === "clean" ? [] : terminals.slice(1);
        if (operation === "clean")
          yield* harness.runtime.codexNative!.request("thread/backgroundTerminals/clean", {
            threadId: BG_NATIVE_THREAD,
          });
        else
          yield* harness.runtime.codexNative!.request("thread/backgroundTerminals/terminate", {
            threadId: BG_NATIVE_THREAD,
            processId: "4242",
          });
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === terminals.length,
          "native response roster update",
        );
        assert.deepEqual(
          backgroundRoster(harness.events).map((task) => task.taskId),
          terminals.map((terminal) => terminal.itemId),
        );
        assert.lengthOf(calls, discoveryCalls);
        if (operation !== "clean") return;
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(calls, discoveryCalls);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "reconciles paginated Codex terminals and removes exited work without an item notification",
    () =>
      Effect.gen(function* () {
        const longCommand = " printf 'exact  spacing'\n" + "x".repeat(2_100);
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-terminal-roster",
          entries: [
            ...backgroundExecTranscript.entries.slice(0, -1),
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/backgroundTerminals/list",
                params: { threadId: BG_NATIVE_THREAD, limit: 100 },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 4,
                result: {
                  data: [{ itemId: BG_COMMAND_ITEM, processId: "4242", command: longCommand }],
                  nextCursor: "page-2",
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 5,
                method: "thread/backgroundTerminals/list",
                params: { threadId: BG_NATIVE_THREAD, limit: 100, cursor: "page-2" },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 5,
                result: {
                  data: [
                    { itemId: BG_COMMAND_ITEM, processId: "4242", command: longCommand },
                    { itemId: "unobserved", processId: "4243", command: "npm run dev" },
                  ],
                  nextCursor: null,
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 6,
                method: "thread/backgroundTerminals/list",
                params: { threadId: BG_NATIVE_THREAD, limit: 100 },
              },
            },
            { type: "emit_inbound", frame: { id: 6, result: { data: [], nextCursor: null } } },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("roster"),
            text: BG_PROMPT,
          }),
        );
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 2,
          "paginated background roster",
        );
        const tasks = backgroundRoster(harness.events);
        assert.deepEqual(
          tasks.map((task) => task.taskId),
          [BG_COMMAND_ITEM, "unobserved"],
        );
        assert.equal(tasks[0]?.command, longCommand.slice(0, 2_000));
        assert.isUndefined(tasks[0]?.description);
        assert.equal(
          tasks[0]?.turnItemId,
          `turn-item:provider:codex:native-item:${BG_COMMAND_ITEM}`,
        );
        assert.equal(DateTime.formatIso(tasks[0]!.startedAt!), "2026-06-28T04:54:00.500Z");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        yield* TestClock.adjust("2 seconds");
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 0,
          "empty background roster",
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "completed",
            ),
          "exited command projection",
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  const stoppedTerminalList = (
    id: number,
    threadId: string,
    data: ReadonlyArray<{ itemId: string; processId: string; command: string }> = [],
  ): CodexReplay.CodexAppServerReplayTranscript["entries"] => [
    {
      type: "expect_outbound",
      label: "reconcile-stopped-terminals",
      frame: { id, method: "thread/backgroundTerminals/list", params: { threadId, limit: 100 } },
    },
    {
      type: "emit_inbound",
      label: "reconcile-stopped-terminals",
      frame: { id, result: { data, nextCursor: null } },
    },
  ];

  it.effect(
    "replaces persisted Codex rosters on resume and stops terminals without retained turn contexts",
    () =>
      Effect.gen(function* () {
        const nativeThreadId = "codex-resumed-terminals";
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-resumed-terminals",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId: "unused",
              prompt: "unused",
            }).slice(0, 5),
            {
              type: "expect_outbound",
              frame: {
                id: 3,
                method: "thread/resume",
                params: {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              frame: { id: 3, result: { thread: { id: nativeThreadId, updatedAt: 1782622440 } } },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/backgroundTerminals/list",
                params: { threadId: nativeThreadId, limit: 100 },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 4,
                result: {
                  data: [{ itemId: "survivor", processId: "42", command: "sleep 60" }],
                  nextCursor: null,
                },
              },
            },
            ...stoppedTerminalList(5, nativeThreadId, [
              { itemId: "survivor", processId: "42", command: "sleep 60" },
            ]),
            {
              type: "expect_outbound",
              frame: {
                id: 6,
                method: "thread/backgroundTerminals/terminate",
                params: { threadId: nativeThreadId, processId: "42" },
              },
            },
            { type: "emit_inbound", frame: { id: 6, result: { terminated: true } } },
            ...stoppedTerminalList(7, nativeThreadId),
            {
              type: "expect_outbound",
              frame: {
                id: 8,
                method: "thread/resume",
                params: {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              frame: { id: 8, result: { thread: { id: nativeThreadId, updatedAt: 1782622441 } } },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 9,
                method: "thread/backgroundTerminals/list",
                params: { threadId: nativeThreadId, limit: 100 },
              },
            },
            { type: "emit_inbound", frame: { id: 9, result: { data: [], nextCursor: null } } },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const stale = {
          ...harness.providerThread,
          pendingBackgroundTasks: [
            { taskId: "stale-process", kind: "command" as const, command: "old" },
          ],
        };
        const resumed = yield* harness.runtime.resumeThread({ providerThread: stale });
        assert.deepEqual(
          resumed.pendingBackgroundTasks?.map((task) => task.taskId),
          ["survivor"],
        );
        yield* harness.runtime.interruptTurn({
          providerThread: resumed,
          providerTurnId: ProviderTurnId.make("not-retained"),
          requestRuntimeRestart: true,
        });
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        const reopened = yield* harness.runtime.resumeThread({ providerThread: resumed });
        assert.deepEqual(reopened.pendingBackgroundTasks, []);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each([
    { name: "a malformed reply", reply: { result: {} } },
    {
      name: "an unsupported method",
      reply: { error: { code: -32601, message: "Unknown method" } },
    },
  ])("keeps a resumed conversation when its background terminals answer with $name", ({ reply }) =>
    Effect.gen(function* () {
      const nativeThreadId = "codex-resume-roster-unreadable";
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-resume-roster-unreadable",
        entries: [
          ...codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused",
            prompt: "unused",
          }).slice(0, 5),
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/resume",
              params: {
                threadId: nativeThreadId,
                excludeTurns: true,
                config: CodexAdapterV2.CODEX_THREAD_CONFIG,
              },
            },
          },
          {
            type: "emit_inbound",
            frame: { id: 3, result: { thread: { id: nativeThreadId, updatedAt: 1782622441 } } },
          },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "thread/backgroundTerminals/list",
              params: { threadId: nativeThreadId, limit: 100 },
            },
          },
          { type: "emit_inbound", frame: { id: 4, ...reply } },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const resumed = yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
      });
      assert.equal(resumed.nativeThreadRef?.nativeId, nativeThreadId);
      assert.deepEqual(resumed.pendingBackgroundTasks, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("clears the Codex roster before reporting an app-server process exit", () =>
    Effect.gen(function* () {
      const processExit = yield* Deferred.make<
        never,
        CodexError.CodexAppServerProcessExitedError
      >();
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-output-process-exit",
          entries: backgroundExecTranscript.entries.flatMap((entry) =>
            entry.type === "emit_inbound" && entry.label === "turn/completed"
              ? [commandOutputDelta("before process exit\n"), entry]
              : [entry],
          ),
        }),
        undefined,
        undefined,
        undefined,
        (client) => ({
          ...client,
          raw: { ...client.raw, termination: Deferred.await(processExit) },
        }),
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("process-exit"),
          text: BG_PROMPT,
        }),
      );
      yield* awaitUntil(
        () => backgroundRoster(harness.events).length === 1,
        "live command before process exit",
      );
      assert.equal(
        (yield* harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: BG_COMMAND_ITEM,
        }))?.text,
        "before process exit\n",
      );
      yield* Deferred.fail(
        processExit,
        new CodexError.CodexAppServerProcessExitedError({ code: 1 }),
      );
      yield* awaitUntil(
        () => backgroundRoster(harness.events).length === 0,
        "cleared process roster",
      );
      assert.isTrue(yield* harness.runtime.nativeSessionRetired!);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
      assert.isNull(
        yield* harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: BG_COMMAND_ITEM,
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "reads deltas after Turn settlement without projecting them and drops output on exit",
    () =>
      Effect.gen(function* () {
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-live-output",
          entries: [
            ...backgroundExecTranscript.entries
              .slice(0, -1)
              .flatMap((entry) =>
                entry.type === "emit_inbound" && entry.label === "turn/completed"
                  ? [commandOutputDelta("before\n"), entry]
                  : [entry],
              ),
            commandOutputDelta("after\n", 500),
            {
              ...backgroundExecTranscript.entries.at(-1)!,
              afterMs: 1_000,
            } as CodexReplay.CodexAppServerReplayEntry,
            commandOutputDelta("late after exit\n", 500),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("live-output"),
            text: BG_PROMPT,
          }),
        );
        yield* harness.firstTerminal;
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 1,
          "live output roster",
        );
        yield* TestClock.adjust(0);
        const item = harness.events
          .flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
              ? [event.turnItem]
              : [],
          )
          .at(-1)!;
        assert.isUndefined(item.output);
        const read = () =>
          harness.runtime.readTaskOutput!({
            providerThread: harness.providerThread,
            taskId: BG_COMMAND_ITEM,
          });
        assert.deepEqual(yield* read(), { text: "before\n", truncated: false, totalBytes: 7 });
        const eventCount = harness.events.length;
        yield* TestClock.adjust(500);
        assert.deepEqual(yield* read(), {
          text: "before\nafter\n",
          truncated: false,
          totalBytes: 13,
        });
        assert.lengthOf(harness.events, eventCount);
        assert.deepEqual(
          yield* harness.runtime.readTaskOutput!({
            providerThread: harness.providerThread,
            taskId: BG_COMMAND_ITEM,
            turnItem: { ...item, output: "older aggregate" },
          }),
          { text: "before\nafter\n", truncated: false, totalBytes: 13 },
        );
        assert.isNull(
          yield* harness.runtime.readTaskOutput!({
            providerThread: {
              ...harness.providerThread,
              id: ProviderThreadId.make("foreign-output-owner"),
            },
            taskId: BG_COMMAND_ITEM,
          }),
        );
        yield* TestClock.adjust(1_000);
        yield* awaitUntil(
          () => backgroundRoster(harness.events).length === 0,
          "exited command roster",
        );
        assert.isNull(yield* read());
        const completed = harness.events
          .flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "completed"
              ? [event.turnItem]
              : [],
          )
          .at(-1)!;
        assert.deepEqual(
          yield* harness.runtime.readTaskOutput!({
            providerThread: harness.providerThread,
            taskId: BG_COMMAND_ITEM,
            turnItem: completed,
          }),
          { text: "CODEX_BG_WAKE_DONE\n", truncated: false, totalBytes: 19 },
        );
        yield* TestClock.adjust(500);
        assert.isNull(yield* read());
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("bounds a running terminal's streamed output tail across large Unicode deltas", () =>
    Effect.gen(function* () {
      const first = "😀".repeat(10_000) + "中".repeat(10_000);
      const second = "\nnewest output\n";
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-live-output-bound",
        entries: [
          ...backgroundExecTranscript.entries.slice(0, -1),
          commandOutputDelta(first, 500),
          commandOutputDelta(second, 500),
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("live-output-bound"),
          text: BG_PROMPT,
        }),
      );
      yield* harness.firstTerminal;
      yield* awaitUntil(() => backgroundRoster(harness.events).length === 1, "live output roster");
      yield* TestClock.adjust(500);
      const read = () =>
        harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: BG_COMMAND_ITEM,
        });
      const initial = yield* read();
      assert.isNotNull(initial);
      assert.isAtMost(Buffer.byteLength(initial!.text), 8 * 1024);
      assert.isTrue(first.endsWith(initial!.text));
      assert.equal(initial!.totalBytes, Buffer.byteLength(first));
      yield* TestClock.adjust(500);
      const result = yield* read();
      assert.isNotNull(result);
      assert.isAtMost(Buffer.byteLength(result!.text), 8 * 1024);
      assert.isTrue((first + second).endsWith(result!.text));
      assert.isFalse(result!.text.includes("�"));
      assert.equal(result!.totalBytes, Buffer.byteLength(first + second));
      assert.isTrue(result!.truncated);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect("returns a UTF-8 bounded Codex output tail from only the named projected command", () =>
    Effect.gen(function* () {
      const harness = yield* makeCodexReplayHarness(backgroundExecTranscript);
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("output-tail"),
          text: BG_PROMPT,
        }),
      );
      yield* harness.firstTerminal;
      const item = harness.events
        .flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
            ? [event.turnItem]
            : [],
        )
        .at(-1)!;
      const output = "old output\n" + "中".repeat(4_000) + "\nready\n";
      const result = yield* harness.runtime.readTaskOutput!({
        providerThread: harness.providerThread,
        taskId: BG_COMMAND_ITEM,
        turnItem: { ...item, output },
      });
      assert.isNotNull(result);
      assert.isAtMost(Buffer.byteLength(result!.text), 8 * 1024);
      assert.isTrue(output.endsWith(result!.text));
      assert.isFalse(result!.text.includes("�"));
      assert.equal(result!.totalBytes, Buffer.byteLength(output));
      assert.isTrue(result!.truncated);
      assert.deepEqual(
        yield* harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: BG_COMMAND_ITEM,
          turnItem: { ...item, output: "" },
        }),
        { text: "", truncated: false, totalBytes: 0 },
      );
      assert.isNull(
        yield* harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: BG_COMMAND_ITEM,
        }),
      );
      assert.isNull(
        yield* harness.runtime.readTaskOutput!({
          providerThread: harness.providerThread,
          taskId: "sibling",
          turnItem: { ...item, output },
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "projects a post-settle background command completion and requests a continuation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeCodexReplayHarness(backgroundExecTranscript);
          yield* harness.runtime.codexNative!.voice(BG_NATIVE_THREAD, true);
          const now = yield* DateTime.now;

          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-codex-bg-wake"),
              text: BG_PROMPT,
            }),
          );
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
          assert.equal(harness.terminalEvents()[0]?.status, "completed");
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
          assert.isTrue(
            yield* harness.runtime.hasPendingBackgroundWorkForThread!(harness.providerThread),
          );
          assert.lengthOf(harness.continuationRequests, 0);
          const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");

          yield* TestClock.adjust("30 seconds");
          yield* awaitUntil(
            () => harness.continuationRequests.length === 1,
            "continuation request",
          );
          const request = harness.continuationRequests[0];
          assert.equal(request?.threadId, harness.threadId);
          assert.equal(request?.providerThreadId, harness.providerThread.id);
          assert.equal(request?.driver, CodexAdapterV2.CODEX_DRIVER_KIND);
          assert.deepEqual(request?.notification, {
            source: { kind: "command" },
            outcome: "completed",
            summary: `Command "${BG_COMMAND}" finished (exit 0)`,
            detail: BG_COMMAND,
          });
          assert.equal(
            request?.detail,
            `Background command completed (exit 0): ${BG_COMMAND}\n\n` +
              "Output tail:\nCODEX_BG_WAKE_DONE",
          );

          const lateCommandUpdateIndex = () =>
            harness.events.findIndex(
              (event, index) =>
                index > terminalIndex &&
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "completed" &&
                event.turnItem.output === "CODEX_BG_WAKE_DONE\n" &&
                event.turnItem.exitCode === 0,
            );
          yield* awaitUntil(
            () => lateCommandUpdateIndex() > terminalIndex,
            "post-settle command projection",
          );
          assert.lengthOf(harness.terminalEvents(), 1);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  // "thread_unloaded": the thread was settled, so Nodex unsubscribed and Codex
  // unloaded it (killing its terminals) before Stop arrived.
  const backgroundStopCases = [true, false, "still_running", "thread_unloaded"] as const;
  const makeBackgroundStopTranscript = (terminated: (typeof backgroundStopCases)[number]) => {
    const stillRunning = terminated === "still_running";
    return makeCodexReplayTranscript({
      scenario: `codex-bg-stop-${terminated}`,
      entries: [
        ...backgroundExecTranscript.entries.slice(0, -1),
        ...stoppedTerminalList(4, BG_NATIVE_THREAD, [
          { itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND },
        ]),
        {
          type: "expect_outbound",
          label: "terminate-background-command",
          frame: {
            id: 5,
            method: "thread/backgroundTerminals/terminate",
            params: { threadId: BG_NATIVE_THREAD, processId: "4242" },
          },
        },
        {
          type: "emit_inbound",
          label: "terminate-background-command",
          frame:
            terminated === "thread_unloaded"
              ? {
                  id: 5,
                  error: { code: -32600, message: `thread not found: ${BG_NATIVE_THREAD}` },
                }
              : { id: 5, result: { terminated: terminated === true } },
        },
        ...(terminated === false || stillRunning
          ? [
              {
                type: "expect_outbound" as const,
                frame: {
                  id: 6,
                  method: "thread/backgroundTerminals/list",
                  params: { threadId: BG_NATIVE_THREAD },
                },
              },
              {
                type: "emit_inbound" as const,
                frame: {
                  id: 6,
                  result: {
                    data: stillRunning
                      ? [{ itemId: "background-command", processId: "4242", command: "sleep 60" }]
                      : [],
                    nextCursor: null,
                  },
                },
              },
            ]
          : []),
        ...(stillRunning
          ? [
              {
                type: "expect_outbound" as const,
                frame: {
                  id: 7,
                  method: "thread/backgroundTerminals/terminate",
                  params: { threadId: BG_NATIVE_THREAD, processId: "4242" },
                },
              },
              {
                type: "emit_inbound" as const,
                frame: { id: 7, result: { terminated: false } },
              },
              {
                type: "expect_outbound" as const,
                frame: {
                  id: 8,
                  method: "thread/backgroundTerminals/list",
                  params: { threadId: BG_NATIVE_THREAD },
                },
              },
              {
                type: "emit_inbound" as const,
                frame: {
                  id: 8,
                  result: {
                    data: [
                      { itemId: "background-command", processId: "4242", command: "sleep 60" },
                    ],
                    nextCursor: null,
                  },
                },
              },
              {
                type: "expect_outbound" as const,
                frame: {
                  id: 9,
                  method: "thread/backgroundTerminals/terminate",
                  params: { threadId: BG_NATIVE_THREAD, processId: "4242" },
                },
              },
              {
                type: "emit_inbound" as const,
                frame: { id: 9, result: { terminated: true } },
              },
            ]
          : []),
        ...stoppedTerminalList(stillRunning ? 10 : terminated === false ? 7 : 6, BG_NATIVE_THREAD),
        backgroundExecTranscript.entries.at(-1)!,
      ],
    });
  };

  it.effect("a rejected continuation loses only that thread's observation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const failure = new ProviderContinuationRequests.ProviderContinuationQueueFull({
          maxItems: 1,
          maxBytes: 1,
        });
        const harness = yield* makeCodexReplayHarness(
          backgroundExecTranscript,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          failure,
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-codex-bg-overload"),
            text: BG_PROMPT,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        yield* TestClock.adjust("30 seconds");
        yield* awaitUntil(() => harness.observationLosses.length === 1, "thread observation loss");
        const lost = harness.observationLosses[0]!;
        assert.equal(lost.type, "observation_loss");
        if (lost.type !== "observation_loss") return;
        assert.equal(lost.threadId, harness.threadId);
        assert.equal(lost.cause._tag, "ProviderAdapterEventStreamError");
        if (lost.cause._tag === "ProviderAdapterEventStreamError")
          assert.strictEqual(lost.cause.cause, failure);
        assert.isFalse(yield* harness.runtime.nativeSessionRetired!);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(backgroundStopCases)(
    "stops a command after root completion when termination returns %s",
    (terminated) => {
      const stillRunning = terminated === "still_running";
      const transcript = makeBackgroundStopTranscript(terminated);
      return Effect.scoped(
        Effect.gen(function* () {
          const stopped = yield* Deferred.make<void>();
          const harness = yield* makeCodexReplayHarness(transcript, (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "interrupted"
              ? Deferred.succeed(stopped, undefined)
              : Effect.void,
          );
          const now = yield* DateTime.now;
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-codex-bg-stop"),
              text: BG_PROMPT,
            }),
          );
          yield* harness.firstTerminal;
          yield* awaitUntil(() => backgroundRoster(harness.events).length === 1, "live roster");
          const terminal = harness.terminalEvents()[0]!;
          assert.equal(terminal.status, "completed");
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
          assert.isFalse(
            yield* harness.runtime.hasPendingBackgroundWorkForThread!({
              ...harness.providerThread,
              id: ProviderThreadId.make("unrelated-provider-thread"),
            }),
          );
          if (stillRunning) {
            const failed = yield* harness.runtime
              .interruptTurn({
                providerThread: harness.providerThread,
                providerTurnId: terminal.providerTurnId,
                requestRuntimeRestart: true,
              })
              .pipe(Effect.exit);
            assert.equal(failed._tag, "Failure");
            assert.isTrue(yield* harness.hasPendingBackgroundWork);
          }
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: stillRunning
              ? ProviderTurnId.make("later-completed-turn")
              : terminal.providerTurnId,
            requestRuntimeRestart: true,
          });
          yield* Deferred.await(stopped);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
          assert.lengthOf(harness.terminalEvents(), 1);
          assert.equal(harness.terminalEvents()[0]?.status, "completed");
          assert.lengthOf(harness.continuationRequests, 0);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      );
    },
  );
  /** A committed repository the replayed thread runs in, with the transcript pointed at it. */
  const backgroundStopWorkspace = (transcript: CodexReplay.CodexAppServerReplayTranscript) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-bg-stop-workspace-" });
      const localTranscript = yield* decodeReplayTranscriptJson(
        (yield* encodeReplayTranscriptJson(transcript)).replaceAll(
          yield* encodeStringJson("/workspace"),
          yield* encodeStringJson(cwd),
        ),
      );
      const replayDriver = yield* CodexReplay.makeReplayDriver(localTranscript);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      for (const args of [
        ["init", "--quiet"],
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "--quiet",
          "-m",
          "Initial commit",
        ],
      ])
        assert.equal(Number(yield* spawner.exitCode(ChildProcess.make("git", args, { cwd }))), 0);
      return { cwd, localTranscript, replayDriver };
    });

  it.effect.each(["run.interrupt", "thread.stop", "background.stop"] as const)(
    "%s ends a completed Codex run's background command through orchestration",
    (stopType) => {
      const original = makeBackgroundStopTranscript(true);
      const transcript =
        stopType !== "background.stop"
          ? original
          : makeCodexReplayTranscript({
              scenario: "codex-targeted-background-stop",
              entries: original.entries.flatMap((entry) => {
                if (!("frame" in entry)) return [entry];
                if (
                  "label" in entry &&
                  entry.label === "reconcile-stopped-terminals" &&
                  Predicate.isObject(entry.frame) &&
                  entry.frame.id === 6
                )
                  return [];
                if (
                  entry.type === "expect_outbound" &&
                  Predicate.isObject(entry.frame) &&
                  entry.frame.method === "thread/backgroundTerminals/terminate" &&
                  entry.frame.id === 5
                )
                  return [
                    {
                      type: "expect_outbound" as const,
                      frame: {
                        id: 5,
                        method: "thread/backgroundTerminals/list",
                        params: { threadId: BG_NATIVE_THREAD },
                      },
                    },
                    {
                      type: "emit_inbound" as const,
                      frame: {
                        id: 5,
                        result: {
                          data: [
                            { itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND },
                          ],
                          nextCursor: null,
                        },
                      },
                    },
                    withReplayRequestId(entry, 6),
                  ];
                return [
                  Predicate.isObject(entry.frame) &&
                  typeof entry.frame.id === "number" &&
                  entry.frame.id >= 5
                    ? withReplayRequestId(entry, entry.frame.id + 1)
                    : entry,
                ];
              }),
            });
      return Effect.scoped(
        Effect.gen(function* () {
          const { cwd, localTranscript, replayDriver } = yield* backgroundStopWorkspace(transcript);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const threadId = ThreadId.make("thread:background-stop");
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("create-background-stop"),
              threadId,
              projectId: ProjectId.make("project:background-stop"),
              title: "Background stop",
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
              createdBy: "user",
              creationSource: "web",
            });
            const waiting = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) => event.type === "run.updated" && event.payload.status === "waiting",
              ),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("start-background-stop"),
              threadId,
              messageId: MessageId.make("message:background-stop"),
              text: BG_PROMPT,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            assert.isNull((yield* Ref.get(replayDriver.state)).failure);
            yield* Fiber.join(waiting);
            yield* worker.drain();
            const projection = yield* orchestrator.getThreadProjection(threadId);
            const run = projection.runs.at(-1)!;
            assert.equal(run.status, "completed");
            assert.equal(
              (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks?.length,
              1,
            );
            const stopped = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) =>
                  event.type === "turn-item.updated" &&
                  event.payload.type === "command_execution" &&
                  event.payload.status === "interrupted",
              ),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );
            const rosterCleared = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) =>
                  event.type === "provider-thread.updated" &&
                  event.payload.pendingBackgroundTasks?.length === 0,
              ),
              Stream.runHead,
              Effect.forkChild({ startImmediately: true }),
            );
            yield* orchestrator.dispatch({
              type: stopType,
              commandId: CommandId.make("stop-background-command"),
              threadId,
              ...(stopType === "run.interrupt" ? { runId: run.id } : {}),
              ...(stopType === "background.stop" ? { taskIds: [BG_COMMAND_ITEM] } : {}),
            } as Parameters<typeof orchestrator.dispatch>[0]);
            yield* worker.drain();
            yield* Fiber.join(stopped);
            yield* Fiber.join(rosterCleared);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "completed",
            );
            assert.deepEqual(
              (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
              [],
            );
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                { name: "codex-background-stop", runtimePolicyOverride: { cwd } },
                CodexAdapterV2Testkit.layer({
                  transcript: localTranscript,
                  driver: replayDriver,
                }),
                { runEffectWorker: false },
              ),
            ),
          );
        }).pipe(Effect.provide(NodeServices.layer)),
      );
    },
  );

  // Codex reports the interrupted turn before confirming that the native
  // command ended. The session must reconcile the roster after that report.
  it.effect("a stopped reply's command no longer runs in the background", () => {
    const transcript = makeCodexReplayTranscript({
      scenario: "codex-stopped-reply-command",
      entries: [
        ...backgroundExecTranscript.entries.slice(
          0,
          1 +
            backgroundExecTranscript.entries.findIndex(
              (entry) => entry.type === "emit_inbound" && entry.label === "item/started/command",
            ),
        ),
        {
          type: "expect_outbound",
          label: "list-running-command",
          frame: {
            id: 4,
            method: "thread/backgroundTerminals/list",
            params: { threadId: BG_NATIVE_THREAD, limit: 100 },
          },
        },
        {
          type: "emit_inbound",
          label: "list-running-command",
          frame: {
            id: 4,
            result: {
              data: [{ itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND }],
              nextCursor: null,
            },
          },
        },
        {
          type: "expect_outbound",
          label: "turn/interrupt",
          frame: {
            id: 5,
            method: "turn/interrupt",
            params: { threadId: BG_NATIVE_THREAD, turnId: BG_NATIVE_TURN },
          },
        },
        { type: "emit_inbound", label: "turn/interrupt", frame: { id: 5, result: {} } },
        {
          type: "emit_inbound",
          label: "turn/completed",
          frame: {
            method: "turn/completed",
            params: {
              threadId: BG_NATIVE_THREAD,
              turn: makeCodexReplayTurn({ id: BG_NATIVE_TURN, status: "interrupted" }),
            },
          },
        },
        {
          type: "expect_outbound",
          label: "terminate-stopped-command",
          frame: {
            id: 6,
            method: "thread/backgroundTerminals/terminate",
            params: { threadId: BG_NATIVE_THREAD, processId: "4242" },
          },
        },
        {
          type: "emit_inbound",
          label: "terminate-stopped-command",
          frame: { id: 6, result: { terminated: true } },
        },
        ...stoppedTerminalList(7, BG_NATIVE_THREAD),
      ],
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { cwd, localTranscript, replayDriver } = yield* backgroundStopWorkspace(transcript);
        const database = yield* Layer.build(SqlitePersistence.layerMemory);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = ThreadId.make("thread:stopped-reply-command");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-stopped-reply-command"),
            threadId,
            projectId: ProjectId.make("project:stopped-reply-command"),
            title: "Stopped reply command",
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const listed = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "provider-thread.updated" &&
                event.payload.pendingBackgroundTasks?.length === 1,
            ),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-stopped-reply-command"),
            threadId,
            messageId: MessageId.make("message:stopped-reply-command"),
            text: BG_PROMPT,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* worker.drain();
          yield* Fiber.join(listed);
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          assert.equal(run.status, "running");
          assert.equal(
            (yield* readRootActivity({ rootThreadIds: [threadId] })).items[0]?.status,
            "running",
          );
          const interrupted = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) => event.type === "run.updated" && event.payload.status === "interrupted",
            ),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop-stopped-reply-command"),
            threadId,
            runId: run.id,
          });
          yield* worker.drain();
          yield* Fiber.join(interrupted);
          yield* worker.drain();
          assert.isNull((yield* Ref.get(replayDriver.state)).failure);

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(projection.providerSessions[0]?.status, "ready");
          const command = projection.turnItems.find((item) => item.type === "command_execution");
          assert.equal(command?.status, "interrupted");
          assert.deepEqual(
            (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
            [],
          );
          // Session activity, which the desktop, the team desktop and the phone all read, is idle.
          assert.deepEqual((yield* readRootActivity({ rootThreadIds: [threadId] })).items, []);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "codex-stopped-reply-command", runtimePolicyOverride: { cwd } },
              CodexAdapterV2Testkit.layer({ transcript: localTranscript, driver: replayDriver }),
              { runEffectWorker: false, databaseLayer: Layer.succeedContext(database) },
            ),
          ),
          Effect.provideContext(database),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });

  // The app-server exits after the root turn, before the command's own
  // item/completed (Codex always sends one, so only a lost notification or a
  // gone process leaves it running). Nothing tracks the command any more, yet
  // the thread still shows it, and Stop is the only way to clear it.
  it.effect("Stop ends a background command no Codex process tracks any more", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-bg-stale-workspace-" });
        const staleTranscript = makeCodexReplayTranscript({
          scenario: "codex-bg-stop-untracked",
          entries: [
            ...backgroundExecTranscript.entries.slice(0, -1),
            { type: "runtime_exit", status: "success" },
          ],
        });
        const localTranscript = yield* decodeReplayTranscriptJson(
          (yield* encodeReplayTranscriptJson(staleTranscript)).replaceAll(
            yield* encodeStringJson("/workspace"),
            yield* encodeStringJson(cwd),
          ),
        );
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        for (const args of [
          ["init", "--quiet"],
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "--quiet",
            "-m",
            "Initial commit",
          ],
        ]) {
          assert.equal(Number(yield* spawner.exitCode(ChildProcess.make("git", args, { cwd }))), 0);
        }
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = ThreadId.make("thread:background-stop-untracked");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-background-stop-untracked"),
            threadId,
            projectId: ProjectId.make("project:background-stop-untracked"),
            title: "Background stop untracked",
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const settled = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                (event.payload.status === "waiting" || event.payload.status === "completed"),
            ),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-background-stop-untracked"),
            threadId,
            messageId: MessageId.make("message:background-stop-untracked"),
            text: BG_PROMPT,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* worker.drain();
          yield* Fiber.join(settled);
          yield* worker.drain();
          const before = yield* orchestrator.getThreadShell(threadId);
          assert.deepEqual(
            before?.pendingBackgroundTasks?.map((task) => task.kind),
            ["command"],
            "the thread still shows the command the gone process never finished",
          );
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop-background-untracked"),
            threadId,
            runId: run.id,
            holdQueue: true,
          });
          yield* worker.drain();
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            projection.turnItems.flatMap((item) =>
              item.type === "command_execution" ? [item.status] : [],
            ),
            ["interrupted"],
          );
          assert.equal(projection.runs.at(-1)?.status, "completed");
          assert.deepEqual(
            (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
            [],
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "codex-background-stop-untracked", runtimePolicyOverride: { cwd } },
              CodexAdapterV2Testkit.layer({ transcript: localTranscript }),
              { runEffectWorker: false },
            ),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  const PRE_SETTLE_SCENARIO = "codex-bg-exec-pre-settle";
  const PRE_SETTLE_NATIVE_THREAD = "native-codex-pre-settle-thread";
  const PRE_SETTLE_NATIVE_TURN = "native-codex-pre-settle-turn";

  const preSettleTranscript = makeCodexReplayTranscript({
    scenario: PRE_SETTLE_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: PRE_SETTLE_NATIVE_THREAD,
        nativeTurnId: PRE_SETTLE_NATIVE_TURN,
        prompt: BG_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/command",
        frame: {
          method: "item/started",
          params: {
            item: backgroundCommandItem("inProgress"),
            threadId: PRE_SETTLE_NATIVE_THREAD,
            turnId: PRE_SETTLE_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/command-pre-settle",
        frame: {
          method: "item/completed",
          params: {
            item: backgroundCommandItem("completed"),
            threadId: PRE_SETTLE_NATIVE_THREAD,
            turnId: PRE_SETTLE_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/root-answer",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "root-answer-pre-settle",
              text: "DONE",
              phase: "final_answer",
              memoryCitation: null,
            },
            threadId: PRE_SETTLE_NATIVE_THREAD,
            turnId: PRE_SETTLE_NATIVE_TURN,
            completedAtMs: 1782622441500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: PRE_SETTLE_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: PRE_SETTLE_NATIVE_TURN, status: "completed" }),
          },
        },
      },
    ],
  });

  it.effect("does not request a continuation for a command that completes before settle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(preSettleTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-bg-pre-settle"),
            text: BG_PROMPT,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "completed" &&
                event.turnItem.exitCode === 0,
            ),
          "pre-settle command projection",
        );

        yield* TestClock.adjust("30 seconds");
        for (let attempt = 0; attempt < 100; attempt++) {
          yield* Effect.yieldNow;
        }
        assert.lengthOf(harness.continuationRequests, 0);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.terminalEvents(), 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const INTERRUPT_SCENARIO = "codex-interrupt-mid-command";
  const INTERRUPT_NATIVE_THREAD = "native-codex-interrupt-thread";
  const INTERRUPT_NATIVE_TURN = "native-codex-interrupt-turn";
  const INTERRUPT_COMMAND_ITEM = "exec-codex-interrupt-command";
  const INTERRUPT_COMMAND_ITEM_TWO = "exec-codex-interrupt-command-two";
  const INTERRUPT_CHILD_COMMAND_ITEM = "exec-codex-interrupt-child-command";
  const INTERRUPT_CHILD_TIMEOUT_BOUNDARY_ITEM = "exec-codex-interrupt-child-timeout-boundary";
  const INTERRUPT_CHILD_NATIVE_THREAD = "native-codex-interrupt-child-thread";
  const INTERRUPT_CHILD_NATIVE_TURN = "native-codex-interrupt-child-turn";
  const INTERRUPT_LATE_CHILD_NATIVE_TURN = "native-codex-interrupt-late-child-turn";
  const INTERRUPT_LATE_CHILD_2_NATIVE_TURN = "native-codex-interrupt-late-child-2-turn";
  const INTERRUPT_TIMEOUT_BOUNDARY_ITEM = "exec-codex-interrupt-timeout-boundary";
  const INTERRUPT_TIMEOUT_LATE_ITEM = "exec-codex-interrupt-timeout-late";
  const INTERRUPT_COMMAND = "bash -c 'sleep 30; echo SHOULD_NOT_FINISH_CMD_INTERRUPT_FIXTURE'";
  const INTERRUPT_COMMAND_TWO = "bash -c 'sleep 20; echo SECOND_COMMAND'";
  const INTERRUPT_PROMPT = "Run a long foreground command and wait until interrupted.";

  const interruptCommandItem = (status: "inProgress" | "completed"): Record<string, unknown> => ({
    type: "commandExecution",
    id: INTERRUPT_COMMAND_ITEM,
    command: INTERRUPT_COMMAND,
    cwd: "/workspace",
    processId: "57680",
    source: "unifiedExecStartup",
    status,
    commandActions: [{ type: "unknown", command: INTERRUPT_COMMAND }],
    aggregatedOutput: status === "completed" ? "SHOULD_NOT_FINISH_CMD_INTERRUPT_FIXTURE\n" : null,
    exitCode: status === "completed" ? 0 : null,
    durationMs: status === "completed" ? 30_000 : null,
  });

  const interruptMidCommandTranscript = makeCodexReplayTranscript({
    scenario: INTERRUPT_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: INTERRUPT_NATIVE_THREAD,
        nativeTurnId: INTERRUPT_NATIVE_TURN,
        prompt: INTERRUPT_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/command",
        frame: {
          method: "item/started",
          params: {
            item: interruptCommandItem("inProgress"),
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt",
        frame: {
          id: 4,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt",
        frame: { id: 4, result: {} },
      },
      {
        type: "emit_inbound",
        label: "item/started/command-two-after-interrupt-response",
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_COMMAND_ITEM_TWO,
              command: INTERRUPT_COMMAND_TWO,
              processId: "57681",
              commandActions: [{ type: "unknown", command: INTERRUPT_COMMAND_TWO }],
            },
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622440600,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_NATIVE_TURN,
              status: "interrupted",
            }),
          },
        },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/one",
        frame: {
          id: 5,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_NATIVE_THREAD, processId: "57680" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/one",
        frame: { id: 5, result: { terminated: false } },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/list/after-false",
        frame: {
          id: 6,
          method: "thread/backgroundTerminals/list",
          params: { threadId: INTERRUPT_NATIVE_THREAD },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/list/after-false",
        frame: { id: 6, result: { data: [], nextCursor: null } },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/two",
        frame: {
          id: 7,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_NATIVE_THREAD, processId: "57681" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/two",
        frame: { id: 7, result: { terminated: true } },
      },
      {
        type: "emit_inbound",
        label: "item/completed/command-late",
        afterMs: 30_000,
        frame: {
          method: "item/completed",
          params: {
            item: interruptCommandItem("completed"),
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            completedAtMs: 1782622465500,
          },
        },
      },
    ],
  });

  it.effect("contains commands that start before and after the interrupt response", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptMidCommandTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-mid-command"),
            text: INTERRUPT_PROMPT,
          }),
        );

        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "running",
            ),
          "running command item",
        );

        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated",
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId,
        });

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");

        const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");
        assert.isAtLeast(terminalIndex, 0);

        let lastCommandBeforeTerminal:
          | Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn_item.updated" }>
          | undefined;
        for (let index = 0; index < terminalIndex; index++) {
          const event = harness.events[index];
          if (event?.type === "turn_item.updated" && event.turnItem.type === "command_execution") {
            lastCommandBeforeTerminal = event;
          }
        }
        assert.isDefined(lastCommandBeforeTerminal);
        assert.equal(lastCommandBeforeTerminal.turnItem.status, "interrupted");
        assert.isNotNull(lastCommandBeforeTerminal.turnItem.completedAt);

        const interruptedCommandsBeforeTerminal = harness.events
          .slice(0, terminalIndex)
          .flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "interrupted"
              ? [event.turnItem.input]
              : [],
          )
          .sort();
        assert.deepEqual(
          interruptedCommandsBeforeTerminal,
          [INTERRUPT_COMMAND, INTERRUPT_COMMAND_TWO].sort(),
        );

        const interruptedCommandIndex = harness.events.findIndex(
          (event, index) =>
            index < terminalIndex &&
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "interrupted",
        );
        assert.isAbove(
          terminalIndex,
          interruptedCommandIndex,
          "command terminalization must precede turn.terminal",
        );

        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.continuationRequests, 0);

        // Late provider item/completed after interrupt must not revive the card
        // or request a background-command wake continuation.
        yield* TestClock.adjust("30 seconds");
        for (let attempt = 0; attempt < 100; attempt++) {
          yield* Effect.yieldNow;
        }
        assert.lengthOf(harness.continuationRequests, 0);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.terminalEvents(), 1);

        const postTerminalCommandUpdates = harness.events.filter(
          (event, index) =>
            index > terminalIndex &&
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution",
        );
        assert.lengthOf(
          postTerminalCommandUpdates,
          0,
          "late item/completed after interrupt must not project",
        );

        const commandUpdates = harness.events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "turn_item.updated" }
          > => event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
        );
        assert.isAtLeast(commandUpdates.length, 2, "start + interrupt terminalization");
        assert.equal(commandUpdates[commandUpdates.length - 1]?.turnItem.status, "interrupted");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const interruptSubagentCommandTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-subagent-command",
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: INTERRUPT_NATIVE_THREAD,
        nativeTurnId: INTERRUPT_NATIVE_TURN,
        prompt: INTERRUPT_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/completed/subAgentActivity-started",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "subAgentActivity",
              id: "call-codex-interrupt-subagent",
              kind: "started",
              agentThreadId: INTERRUPT_CHILD_NATIVE_THREAD,
              agentPath: "/root/stop_hold",
            },
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/started/child",
        frame: {
          method: "turn/started",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_CHILD_NATIVE_TURN,
              status: "inProgress",
            }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/started/child-command",
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_CHILD_COMMAND_ITEM,
              processId: "57682",
            },
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_CHILD_NATIVE_TURN,
            startedAtMs: 1782622441500,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt/root",
        frame: {
          id: 4,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt/root",
        frame: { id: 4, result: {} },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt/child",
        frame: {
          id: 5,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_CHILD_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt/child",
        frame: { id: 5, result: {} },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/child",
        frame: {
          id: 6,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_CHILD_NATIVE_THREAD, processId: "57682" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/child",
        frame: { id: 6, result: { terminated: true } },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/root",
        frame: {
          method: "turn/completed",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: INTERRUPT_NATIVE_TURN, status: "interrupted" }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/child-completed-race",
        frame: {
          method: "turn/completed",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_CHILD_NATIVE_TURN,
              status: "completed",
            }),
          },
        },
      },
      { type: "runtime_exit", status: "success" },
    ],
  });

  const assertChildProviderTerminalBeforeRoot = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    rootThreadId: ThreadId,
  ) => {
    const terminalIndex = events.findIndex((event) => event.type === "turn.terminal");
    const childProviderTurnIndex = events.findIndex(
      (event) =>
        event.type === "provider_turn.updated" &&
        event.threadId !== rootThreadId &&
        event.providerTurn.status === "interrupted",
    );
    const childProviderThreadIndex = events.findIndex(
      (event) =>
        event.type === "provider_thread.updated" &&
        event.providerThread.appThreadId !== rootThreadId &&
        event.providerThread.status === "idle",
    );
    assert.isAtLeast(childProviderTurnIndex, 0, "child provider turn must terminalize");
    assert.isAtLeast(childProviderThreadIndex, 0, "child provider thread must become idle");
    assert.isAbove(
      terminalIndex,
      childProviderTurnIndex,
      "child provider turn must terminalize before the root run",
    );
    assert.isAbove(
      terminalIndex,
      childProviderThreadIndex,
      "child provider thread must become idle before the root run",
    );
  };

  /** The same exchange, with the root turn's status read once before Stop. */
  const interruptAfterRejoinTranscript = (() => {
    const { entries } = interruptSubagentCommandTranscript;
    const frameId = (entry: (typeof entries)[number]) =>
      "frame" in entry && Predicate.isObject(entry.frame) && "id" in entry.frame
        ? Number(entry.frame.id)
        : 0;
    const stop = entries.findIndex((entry) => frameId(entry) === 4);
    return makeCodexReplayTranscript({
      scenario: "codex-interrupt-after-rejoin",
      entries: [
        ...entries.slice(0, stop),
        ...readTurnEntries({
          id: 4,
          threadId: INTERRUPT_NATIVE_THREAD,
          turn: makeCodexReplayTurn({ id: INTERRUPT_NATIVE_TURN, status: "inProgress" }),
          withItems: false,
        }),
        ...entries
          .slice(stop)
          .map((entry) =>
            frameId(entry) > 0 && "frame" in entry
              ? { ...entry, frame: { ...(entry.frame as object), id: frameId(entry) + 1 } }
              : entry,
          ),
      ] as Array<CodexReplay.CodexAppServerReplayEntry>,
    });
  })();

  it.effect.each([false, true])(
    "contains descendant commands and keeps Stop authoritative, after a rejoin=%s",
    (rejoined) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeCodexReplayHarness(
            rejoined ? interruptAfterRejoinTranscript : interruptSubagentCommandTranscript,
          );
          const now = yield* DateTime.now;
          const first = makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-subagent-command"),
            text: INTERRUPT_PROMPT,
          });

          yield* harness.runtime.startTurn(first);
          yield* awaitUntil(
            () =>
              harness.events.some(
                (event) =>
                  event.type === "turn_item.updated" &&
                  event.turnItem.type === "command_execution" &&
                  event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                  event.turnItem.status === "running",
              ),
            "running child command item",
          );
          const providerTurnId = harness.events.find(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "provider_turn.updated" }
            > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
          )?.providerTurn.id;
          assert.isDefined(providerTurnId);

          // The next attempt owns the turn together with the subagents it started before.
          const attemptId = rejoined ? RunAttemptId.make("attempt-rejoined") : first.attemptId;
          if (rejoined)
            yield* harness.runtime.startTurn({
              ...first,
              attemptId,
              rootNodeId: NodeId.make("node-rejoined"),
              continuation: "empty",
            });
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId,
            expectedRunAttemptId: attemptId,
          });

          yield* awaitUntil(
            () => harness.terminalEvents().length === 1,
            "interrupted root terminal",
          );
          assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
          const childCommandUpdates = harness.events.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "turn_item.updated" }
            > =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM,
          );
          assert.equal(childCommandUpdates.at(-1)?.turnItem.status, "interrupted");
          assert.equal(harness.subagentUpdates().at(-1)?.subagent.status, "interrupted");
          assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  const childInterruptResponseIndex = interruptSubagentCommandTranscript.entries.findIndex(
    (entry) => entry.type === "emit_inbound" && entry.label === "turn/interrupt/child",
  );
  const rootInterruptResponseIndex = interruptSubagentCommandTranscript.entries.findIndex(
    (entry) => entry.type === "emit_inbound" && entry.label === "turn/interrupt/root",
  );
  const interruptSubagentRefusalTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-subagent-refused",
    entries: [
      ...interruptSubagentCommandTranscript.entries.slice(0, rootInterruptResponseIndex + 1),
      {
        type: "emit_inbound",
        label: "turn/completed/root-before-child-interrupt-refusal",
        frame: {
          method: "turn/completed",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: INTERRUPT_NATIVE_TURN, status: "interrupted" }),
          },
        },
      },
      ...interruptSubagentCommandTranscript.entries.slice(
        rootInterruptResponseIndex + 1,
        childInterruptResponseIndex,
      ),
      {
        type: "emit_inbound",
        label: "turn/interrupt/child",
        frame: {
          id: 5,
          error: { code: -32_000, message: "child interrupt request failed" },
        },
      },
      // Codex can refuse an interrupt just as the child finishes. Its command still needs Stop.
      ...interruptSubagentCommandTranscript.entries
        .slice(childInterruptResponseIndex + 1)
        .filter((entry) => entry.type === "runtime_exit" || entry.label !== "turn/completed/root"),
    ],
  });

  it.effect("closes the child before the root when Codex refuses its interrupt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptSubagentRefusalTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-subagent-refused"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                event.turnItem.status === "running",
            ),
          "running child command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId,
        });
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted root terminal");
        assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const childTerminationResponseIndex = interruptSubagentCommandTranscript.entries.findIndex(
    (entry) =>
      entry.type === "emit_inbound" && entry.label === "thread/backgroundTerminals/terminate/child",
  );
  const interruptSubagentTimeoutTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-subagent-timeout",
    entries: [
      ...interruptSubagentCommandTranscript.entries.slice(0, childTerminationResponseIndex + 1),
      {
        type: "emit_inbound",
        label: "item/started/child-timeout-boundary",
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_CHILD_TIMEOUT_BOUNDARY_ITEM,
              processId: null,
            },
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_CHILD_NATIVE_TURN,
            startedAtMs: 1782622441600,
          },
        },
      },
    ],
  });

  it.effect("terminalizes timed-out descendants before the root", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptSubagentTimeoutTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-subagent-timeout"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                event.turnItem.status === "running",
            ),
          "running child command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        const interruptFiber = yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_TIMEOUT_BOUNDARY_ITEM &&
                event.turnItem.status === "running",
            ),
          "child timeout boundary item",
        );
        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(interruptFiber);

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted root terminal");
        assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const rootCompletionIndex = interruptSubagentCommandTranscript.entries.findIndex(
    (entry) => entry.type === "emit_inbound" && entry.label === "turn/completed/root",
  );
  const interruptLateSubagentTurnTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-late-subagent-turn",
    entries: [
      ...interruptSubagentCommandTranscript.entries.slice(0, rootCompletionIndex),
      {
        type: "emit_inbound",
        label: "turn/started/late-child",
        frame: {
          method: "turn/started",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_LATE_CHILD_NATIVE_TURN,
              status: "inProgress",
            }),
          },
        },
      },
      ...interruptSubagentCommandTranscript.entries.slice(rootCompletionIndex, -1),
      {
        type: "expect_outbound",
        label: "turn/interrupt/late-child",
        frame: {
          id: 7,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_LATE_CHILD_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt/late-child",
        frame: { id: 7, result: {} },
      },
      { type: "runtime_exit", status: "success" },
    ],
  });

  it.effect("interrupts descendants that start after the initial Stop snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptLateSubagentTurnTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-late-subagent-turn"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                event.turnItem.status === "running",
            ),
          "running child command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        const interruptFiber = yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.nativeTurnRef?.nativeId === INTERRUPT_LATE_CHILD_NATIVE_TURN,
            ),
          "late child provider turn",
        );
        yield* Fiber.join(interruptFiber);

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted root terminal");
        const lateChildUpdates = harness.events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.nativeTurnRef?.nativeId === INTERRUPT_LATE_CHILD_NATIVE_TURN,
        );
        assert.equal(lateChildUpdates.at(-1)?.providerTurn.status, "interrupted");
        assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const interruptRescanLateSubagentTurnTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-rescan-late-subagent-turn",
    entries: [
      ...interruptSubagentCommandTranscript.entries.slice(0, childTerminationResponseIndex + 1),
      {
        type: "emit_inbound",
        label: "turn/started/late-child-1",
        frame: {
          method: "turn/started",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_LATE_CHILD_NATIVE_TURN,
              status: "inProgress",
            }),
          },
        },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt/late-child-1",
        frame: {
          id: 7,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_LATE_CHILD_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/started/late-child-2",
        frame: {
          method: "turn/started",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_LATE_CHILD_2_NATIVE_TURN,
              status: "inProgress",
            }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt/late-child-1",
        frame: { id: 7, result: {} },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt/late-child-2",
        frame: {
          id: 8,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_CHILD_NATIVE_THREAD,
            turnId: INTERRUPT_LATE_CHILD_2_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt/late-child-2",
        frame: { id: 8, result: {} },
      },
      { type: "runtime_exit", status: "success" },
    ],
  });

  it.effect("interrupts descendants discovered only by the final interrupt rescan", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptRescanLateSubagentTurnTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-rescan-late-subagent-turn"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                event.turnItem.status === "running",
            ),
          "running child command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        const interruptFiber = yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.nativeTurnRef?.nativeId === INTERRUPT_LATE_CHILD_NATIVE_TURN,
            ),
          "late child 1 provider turn",
        );
        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(interruptFiber);

        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted root terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");

        const rootTerminalIndex = harness.events.findIndex(
          (event) => event.type === "turn.terminal",
        );
        const lateChild1InterruptedIndex = harness.events.findIndex(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.nativeTurnRef?.nativeId === INTERRUPT_LATE_CHILD_NATIVE_TURN &&
            event.providerTurn.status === "interrupted",
        );
        const lateChild2InterruptedIndex = harness.events.findIndex(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.nativeTurnRef?.nativeId === INTERRUPT_LATE_CHILD_2_NATIVE_TURN &&
            event.providerTurn.status === "interrupted",
        );
        assert.isAtLeast(
          lateChild1InterruptedIndex,
          0,
          "late child 1 must terminalize interrupted",
        );
        assert.isAtLeast(
          lateChild2InterruptedIndex,
          0,
          "late child 2 must terminalize interrupted",
        );
        assert.isAbove(
          rootTerminalIndex,
          lateChild1InterruptedIndex,
          "late child 1 must terminalize before the root run",
        );
        assert.isAbove(
          rootTerminalIndex,
          lateChild2InterruptedIndex,
          "late child 2 must terminalize before the root run",
        );
        assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const interruptTimeoutTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-timeout",
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: INTERRUPT_NATIVE_THREAD,
        nativeTurnId: INTERRUPT_NATIVE_TURN,
        prompt: INTERRUPT_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/command",
        frame: {
          method: "item/started",
          params: {
            item: interruptCommandItem("inProgress"),
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "turn/interrupt",
        frame: {
          id: 4,
          method: "turn/interrupt",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/interrupt",
        frame: { id: 4, result: {} },
      },
      {
        type: "emit_inbound",
        label: "item/started/command-two-after-interrupt-response",
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_COMMAND_ITEM_TWO,
              command: INTERRUPT_COMMAND_TWO,
              processId: "57681",
              commandActions: [{ type: "unknown", command: INTERRUPT_COMMAND_TWO }],
            },
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622440600,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/one",
        frame: {
          id: 5,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_NATIVE_THREAD, processId: "57680" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/one",
        frame: { id: 5, result: { terminated: true } },
      },
      {
        type: "emit_inbound",
        label: "item/started/command-at-timeout-boundary",
        afterMs: 9_999,
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_TIMEOUT_BOUNDARY_ITEM,
              command: "echo TIMEOUT_BOUNDARY",
              processId: null,
              commandActions: [{ type: "unknown", command: "echo TIMEOUT_BOUNDARY" }],
            },
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622450500,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/two",
        frame: {
          id: 6,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_NATIVE_THREAD, processId: "57681" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/two",
        frame: { id: 6, result: { terminated: true } },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/late",
        afterMs: 20_000,
        frame: {
          method: "turn/completed",
          params: {
            threadId: INTERRUPT_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: INTERRUPT_NATIVE_TURN,
              status: "interrupted",
            }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/started/command-after-timeout",
        frame: {
          method: "item/started",
          params: {
            item: {
              ...interruptCommandItem("inProgress"),
              id: INTERRUPT_TIMEOUT_LATE_ITEM,
              command: "echo LATE_AFTER_TIMEOUT",
              processId: null,
              commandActions: [{ type: "unknown", command: "echo LATE_AFTER_TIMEOUT" }],
            },
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            startedAtMs: 1782622470500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/command-late",
        frame: {
          method: "item/completed",
          params: {
            item: interruptCommandItem("completed"),
            threadId: INTERRUPT_NATIVE_THREAD,
            turnId: INTERRUPT_NATIVE_TURN,
            completedAtMs: 1782622465500,
          },
        },
      },
      { type: "runtime_exit", status: "success" },
    ],
  });

  const objective = "Ship the feature";
  const nativeGoal = (nativeThreadId: string, status: string, tokensUsed: number) => ({
    threadId: nativeThreadId,
    objective,
    status,
    tokenBudget: null,
    tokensUsed,
    timeUsedSeconds: 3,
    createdAt: 1782622440,
    updatedAt: 1782622450,
  });

  describe("conversation Stop", () => {
    const services = Layer.mergeAll(
      IdAllocator.layer,
      McpProviderSessions.layer,
      NodeServices.layer,
    );
    const person = { requestRuntimeRestart: true };
    const retirement = { ...person, requireTerminalAcknowledgement: true } as const;
    const stops = [
      { name: "Stop", stop: person },
      { name: "retirement", stop: retirement },
    ];
    const turnId = (thread: string) => thread + "-turn";
    const completed = (
      threadId: string,
      status: "completed" | "interrupted" = "completed",
      id = turnId(threadId),
    ) =>
      notification(id, "turn/completed", { threadId, turn: makeCodexReplayTurn({ id, status }) });
    const interrupt = (id: number, threadId: string, turn = turnId(threadId)) => [
      ...request(id, "turn/interrupt", { threadId, turnId: turn }, {}),
      completed(threadId, "interrupted", turn),
    ];
    const command = (threadId: string, turn = turnId(threadId)) =>
      notification(BG_COMMAND_ITEM, "item/started", {
        threadId,
        turnId: turn,
        item: backgroundCommandItem("inProgress"),
        startedAtMs: 1782622441000,
      });
    const terminate = (id: number, threadId: string, processId = "4242") =>
      request(
        id,
        "thread/backgroundTerminals/terminate",
        { threadId, processId },
        { terminated: true },
      );
    const start = Effect.fnUntraced(function* (
      scenario: string,
      entries: CodexReplay.CodexAppServerReplayTranscript["entries"],
    ) {
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({ scenario, entries }),
      );
      const { events, providerThread, runtime, threadId } = harness;
      const now = yield* DateTime.now;
      const reply = (ordinal: number) =>
        runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-" + ordinal),
            text: "spawn",
          }),
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
        });
      yield* reply(1);
      const turns = (id: string) =>
        events.flatMap((event) =>
          event.type === "provider_turn.updated" &&
          event.providerTurn.nativeTurnRef?.nativeId === id
            ? [event.providerTurn]
            : [],
        );
      const target = (nativeThreadId: string, nativeTurnId = turnId(nativeThreadId)) => {
        const thread = events.findLast(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.nativeThreadRef?.nativeId === nativeThreadId,
        );
        const current =
          thread?.type === "provider_thread.updated" ? thread.providerThread : providerThread;
        assert.equal(current.nativeThreadRef?.nativeId, nativeThreadId);
        return { providerThread: current, providerTurnId: turns(nativeTurnId).at(-1)!.id };
      };
      const commandStatus = () =>
        events
          .flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === BG_COMMAND_ITEM
              ? [event.turnItem.status]
              : [],
          )
          .at(-1);
      const assertStopped = (thread: string) => {
        assert.deepEqual(
          turns(turnId(thread)).map((turn) => turn.status),
          ["running", "interrupted"],
        );
        const { providerThread } = target(thread);
        assert.equal(
          harness
            .subagentUpdates()
            .findLast((event) => event.subagent.providerThreadId === providerThread.id)?.subagent
            .status,
          "interrupted",
        );
      };
      return {
        ...harness,
        reply,
        turns,
        target,
        commandStatus,
        assertStopped,
        pending: (thread = providerThread) => runtime.hasPendingBackgroundWorkForThread!(thread),
      };
    });

    it.effect.each(stops)(
      "$name ends a command left behind by a finished subagent only in its own chat",
      ({ name, stop }) =>
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          entries.push(command(child), completed(child), completed(root), ...terminate(4, child));
          const chat = yield* start("left-command-" + name, entries);
          yield* chat.firstTerminal;
          yield* awaitUntil(
            () =>
              backgroundRoster(chat.events, child).some((task) => task.taskId === BG_COMMAND_ITEM),
            "child roster",
          );
          const unrelated = {
            ...chat.providerThread,
            id: ProviderThreadId.make("unrelated"),
            nativeThreadRef: { ...chat.providerThread.nativeThreadRef!, nativeId: "other-chat" },
          };
          assert.isFalse(yield* chat.pending(unrelated));
          yield* chat.runtime.interruptTurn({
            providerThread: unrelated,
            providerTurnId: ProviderTurnId.make("other-turn"),
            ...person,
          });
          assert.isTrue(yield* chat.pending());
          assert.equal(chat.commandStatus(), "running");
          yield* chat.runtime.interruptTurn({ ...chat.target(root), ...stop });
          yield* awaitUntil(() => chat.commandStatus() === "interrupted", "stopped child command");
          assert.isFalse(yield* chat.pending());
          assert.equal(chat.subagentUpdates().at(-1)?.subagent.status, "completed");
          assert.deepEqual(
            chat.terminalEvents().map((event) => event.status),
            ["completed"],
          );
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect.each(stops)(
      "$name reaches working descendants after their parent reply ends",
      ({ name, stop }) =>
        Effect.gen(function* () {
          const { root, child, grandchild, entries } = nativeRequestOwnershipPreamble(true, true);
          entries.push(
            command(grandchild),
            completed(root),
            ...interrupt(4, child),
            ...interrupt(5, grandchild),
            ...terminate(6, grandchild),
          );
          const chat = yield* start("working-descendants-" + name, entries);
          yield* chat.firstTerminal;
          assert.isTrue(yield* chat.pending());
          yield* chat.runtime.interruptTurn({ ...chat.target(root), ...stop });
          yield* awaitUntil(() => chat.commandStatus() === "interrupted", "grandchild command");
          chat.assertStopped(child);
          chat.assertStopped(grandchild);
          assert.isFalse(yield* chat.pending());
          assert.deepEqual(
            chat.terminalEvents().map((event) => event.status),
            ["completed"],
          );
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect("stops a subagent's own conversation without stopping the parent reply", () =>
      Effect.gen(function* () {
        const { root, child, grandchild, entries } = nativeRequestOwnershipPreamble(true, true);
        entries.push(...interrupt(4, child), ...interrupt(5, grandchild), ...interrupt(6, root));
        const chat = yield* start("stop-child-conversation", entries);
        yield* awaitUntil(() => chat.turns(turnId(grandchild)).length > 0, "nested turn");
        const parent = chat.target(child);
        yield* chat.runtime.interruptTurn({ ...parent, ...person });
        yield* awaitUntil(() => chat.turns(turnId(child)).length === 2, "child interrupted");
        assert.isFalse(yield* chat.pending());
        chat.assertStopped(child);
        chat.assertStopped(grandchild);
        const nested = chat.target(grandchild);
        const row = chat.events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.providerThreadId === nested.providerThread.id,
        );
        assert.equal(
          row?.type === "turn_item.updated" && row.turnItem.threadId,
          parent.providerThread.appThreadId,
        );
        assert.equal(
          row?.type === "turn_item.updated" && row.turnItem.providerTurnId,
          parent.providerTurnId,
        );
        assert.deepEqual(
          chat.turns(turnId(root)).map((turn) => turn.status),
          ["running"],
        );
        yield* chat.runtime.interruptTurn({ ...chat.target(root), ...person });
        yield* chat.firstTerminal;
        assert.equal(chat.terminalEvents()[0]?.status, "interrupted");
      }).pipe(Effect.scoped, Effect.provide(services)),
    );

    const next = "second-reply";
    const worker = "second-worker";
    const nextReply = (root: string) => [
      completed(root),
      ...codexReplayPreamble({ nativeThreadId: root, nativeTurnId: next, prompt: "spawn" })
        .slice(-3)
        .map((entry) =>
          entry.type !== "runtime_exit" && entry.label === "turn/start"
            ? withReplayRequestId(entry, 4)
            : entry,
        ),
      ...spawnWorker(root, worker, "spawn-next", next),
    ];

    it.effect.each(["running", "completed"] as const)(
      "a late Stop spares the newer %s reply, its worker and its command",
      (status) =>
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          const live = [{ itemId: BG_COMMAND_ITEM, processId: "4242", command: BG_COMMAND }];
          entries.push(
            ...nextReply(root),
            command(root, next),
            ...(status === "completed" ? [completed(root, "completed", next)] : []),
            ...stoppedTerminalList(5, root, live),
            ...interrupt(6, child),
            ...stoppedTerminalList(7, root, live),
          );
          const chat = yield* start("late-stop-" + status, entries);
          yield* chat.firstTerminal;
          assert.isTrue(yield* chat.pending());
          yield* chat.reply(2);
          yield* awaitUntil(
            () =>
              backgroundRoster(chat.events, root).length === 1 &&
              chat.turns(next).at(-1)?.status === status,
            "newer reply's command",
          );
          yield* chat.runtime.interruptTurn({ ...chat.target(root), ...person });
          yield* awaitUntil(() => chat.turns(turnId(child)).length === 2, "older child stopped");
          chat.assertStopped(child);
          assert.equal(chat.turns(turnId(worker)).at(-1)?.status, "running");
          assert.equal(chat.turns(next).at(-1)?.status, status);
          assert.equal(chat.commandStatus(), "running");
          assert.equal(backgroundRoster(chat.events, root)[0]?.taskId, BG_COMMAND_ITEM);
          assert.isTrue(yield* chat.pending());
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect.each(["attempt", "held goal"] as const)(
      "interrupting one %s leaves an earlier reply's worker and command alone",
      (scope) =>
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          const held = scope === "held goal";
          const goal = (status: string, tokensUsed: number) => nativeGoal(root, status, tokensUsed);
          entries.push(
            command(root),
            ...nextReply(root),
            ...(held
              ? [
                  notification("active", "thread/goal/updated", {
                    threadId: root,
                    turnId: next,
                    goal: goal("active", 10),
                  }),
                  completed(root, "completed", next),
                  notification("held", "thread/goal/updated", {
                    threadId: root,
                    turnId: null,
                    goal: goal("active", 11),
                  }),
                  ...request(
                    5,
                    "thread/goal/set",
                    { threadId: root, status: "paused" },
                    { goal: goal("paused", 11) },
                  ),
                ]
              : interrupt(5, root, next)),
            ...interrupt(6, worker),
          );
          const chat = yield* start(held ? "interrupt-held-goal" : "interrupt-attempt", entries);
          yield* chat.firstTerminal;
          yield* awaitUntil(
            () => backgroundRoster(chat.events, root).length === 1,
            "first reply's command",
          );
          yield* chat.reply(2);
          yield* awaitUntil(
            () =>
              held
                ? chat.events.some(
                    (event) =>
                      event.type === "provider_thread.updated" &&
                      event.providerThread.goal?.tokensUsed === 11,
                  )
                : chat.turns(turnId(worker)).length > 0,
            "second reply's work",
          );
          yield* chat.runtime.interruptTurn({
            ...chat.target(root, next),
            ...(held ? {} : { ...person, expectedRunAttemptId: RunAttemptId.make("attempt-2") }),
          });
          yield* awaitUntil(
            () => chat.terminalEvents().length === 2 && chat.turns(turnId(worker)).length === 2,
            "second reply interrupted",
          );
          chat.assertStopped(worker);
          assert.equal(chat.terminalEvents()[1]?.status, "interrupted");
          assert.equal(chat.turns(turnId(child)).at(-1)?.status, "running");
          assert.equal(chat.commandStatus(), "running");
          assert.isTrue(yield* chat.pending());
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect(
      "reads another chat while the late child of a stopped reply awaits its interrupt response",
      () =>
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          const other = "other-chat";
          const otherTurn = turnId(other);
          const late = "late-child";
          const preamble = codexReplayPreamble({
            nativeThreadId: other,
            nativeTurnId: otherTurn,
            prompt: "hello",
          });
          entries.push(
            completed(child),
            ...preamble.slice(3, 5).map((entry) => withReplayRequestId(entry, 4)),
            ...preamble.slice(5, 7).map((entry) => withReplayRequestId(entry, 5)),
            preamble[7]!,
            ...interrupt(6, root),
            notification(late, "turn/started", {
              threadId: child,
              turn: {
                ...makeCodexReplayTurn({ id: late, status: "inProgress" }),
                rootTurnId: turnId(root),
              },
            }),
            request(7, "turn/interrupt", { threadId: child, turnId: late }, {})[0]!,
            completed(other),
            { type: "emit_inbound", afterMs: 5_000, frame: { id: 7, result: {} } },
            completed(child, "interrupted", late),
          );
          const chat = yield* start("stop-late-child", entries);
          const threadId = ThreadId.make(other);
          const providerThread = yield* chat.runtime.ensureThread({
            threadId,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          });
          yield* chat.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId,
              providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("other-attempt"),
              text: "hello",
            }),
          );
          yield* awaitUntil(() => chat.turns(otherTurn).length === 1, "other chat started");
          const stop = yield* chat.runtime
            .interruptTurn({ ...chat.target(root), ...person })
            .pipe(Effect.forkScoped);
          // The other chat must finish with the clock frozen. Release even a blocked reader on failure.
          yield* awaitUntil(
            () => chat.turns(otherTurn).at(-1)?.status === "completed",
            "other chat's terminal before the interrupt reply",
          ).pipe(Effect.ensuring(TestClock.adjust("10 seconds")));
          yield* Fiber.join(stop);
          assert.isEmpty(chat.turns(late));
          assert.isFalse(yield* chat.pending());
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect("interrupts the child while the parent's interrupt is unanswered", () =>
      Effect.gen(function* () {
        const { root, child, entries } = nativeRequestOwnershipPreamble(false);
        entries.push(
          request(4, "turn/interrupt", { threadId: root, turnId: turnId(root) }, {})[0]!,
          ...interrupt(5, child),
          completed(root, "interrupted"),
        );
        const chat = yield* start("stop-unanswered-parent", entries);
        yield* awaitUntil(() => chat.turns(turnId(child)).length === 1, "child active");
        const stop = yield* chat.runtime
          .interruptTurn({ ...chat.target(root), ...person })
          .pipe(Effect.forkScoped);
        yield* awaitUntil(
          () => chat.turns(turnId(child)).length === 2,
          "child interrupted before the parent answers",
        );
        chat.assertStopped(child);
        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(stop);
        assert.equal(chat.terminalEvents()[0]?.status, "interrupted");
      }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect("Stops that overlap end with the turn they wait for", () =>
      Effect.gen(function* () {
        const { root, child, entries } = nativeRequestOwnershipPreamble(false);
        entries.push(
          completed(child),
          ...request(4, "turn/interrupt", { threadId: root, turnId: turnId(root) }, {}),
          ...interrupt(5, root),
        );
        const chat = yield* start("overlapping-stops", entries);
        yield* awaitUntil(() => chat.turns(turnId(child)).length === 2, "child completed");
        const stops = yield* Effect.all(
          [person, retirement].map((stop) =>
            chat.runtime.interruptTurn({ ...chat.target(root), ...stop }),
          ),
          { concurrency: "unbounded", discard: true },
        ).pipe(Effect.forkScoped);
        yield* awaitUntil(() => stops.pollUnsafe() !== undefined, "both Stops");
        yield* Fiber.join(stops);
        assert.deepEqual(
          chat.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
      }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect.each(stops)(
      "$name bounds an unanswered goal pause before interrupting",
      ({ name, stop }) =>
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          const strict = "requireTerminalAcknowledgement" in stop;
          entries.push(
            completed(child),
            notification("active", "thread/goal/updated", {
              threadId: root,
              turnId: turnId(root),
              goal: nativeGoal(root, "active", 10),
            }),
            request(4, "thread/goal/set", { threadId: root, status: "paused" }, {})[0]!,
            ...interrupt(5, root),
          );
          const chat = yield* start("pause-timeout-" + name, entries);
          yield* awaitUntil(
            () =>
              chat.events.some(
                (event) =>
                  event.type === "provider_thread.updated" &&
                  event.providerThread.goal?.status === "active",
              ),
            "active goal",
          );
          const stopping = yield* chat.runtime
            .interruptTurn({ ...chat.target(root), ...stop })
            .pipe(Effect.exit, Effect.forkScoped);
          yield* TestClock.adjust("10 seconds");
          assert.isDefined(stopping.pollUnsafe(), "Stop is still waiting for the goal pause");
          const result = yield* Fiber.join(stopping);
          assert.equal(Exit.isFailure(result), strict);
          if (!strict) assert.equal(chat.terminalEvents()[0]?.status, "interrupted");
        }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect("retirement can retry a child whose interrupt request never answered", () =>
      Effect.gen(function* () {
        const { root, child, entries } = nativeRequestOwnershipPreamble(false);
        entries.push(
          completed(root),
          request(4, "turn/interrupt", { threadId: child, turnId: turnId(child) }, {})[0]!,
          ...interrupt(5, child),
        );
        const chat = yield* start("stop-no-response", entries);
        yield* chat.firstTerminal;
        const stop = chat.runtime.interruptTurn({ ...chat.target(root), ...retirement });
        const first = yield* stop.pipe(Effect.exit, Effect.forkScoped);
        // Ten seconds for the answer, and ten for the end that counts.
        yield* TestClock.adjust("20 seconds");
        assert.isDefined(first.pollUnsafe(), "Stop is still waiting for its RPC");
        assert.isTrue(Exit.isFailure(yield* Fiber.join(first)));
        assert.isTrue(yield* chat.pending());
        yield* stop;
        yield* awaitUntil(() => chat.turns(turnId(child)).length === 2, "child interrupted");
        chat.assertStopped(child);
        assert.isFalse(yield* chat.pending());
      }).pipe(Effect.scoped, Effect.provide(services)),
    );

    it.effect.each([
      {
        name: "Stop ends a child command known only from Codex's terminal list",
        stop: person,
        restart: false,
      },
      {
        name: "retirement stays unconfirmed when a child turn starts meanwhile, and its retry ends that",
        stop: retirement,
        restart: true,
      },
    ])("$name", ({ stop, restart }) =>
      Effect.gen(function* () {
        const { root, child, entries } = nativeRequestOwnershipPreamble(false);
        const survivor = { itemId: "another-command", processId: "73", command: "sleep 60" };
        const [confirm, empty] = stoppedTerminalList(7, child);
        const resumed = "resumed-child";
        entries.push(
          command(child),
          completed(child),
          completed(root),
          ...stoppedTerminalList(4, child, [survivor]),
          ...stoppedTerminalList(5, child, [survivor]),
          ...terminate(6, child, survivor.processId),
          confirm!,
        );
        if (restart)
          entries.push(
            notification(resumed, "turn/started", {
              threadId: child,
              turn: makeCodexReplayTurn({ id: resumed, status: "inProgress" }),
            }),
          );
        entries.push(empty!);
        if (restart)
          entries.push(...interrupt(8, child, resumed), ...stoppedTerminalList(9, child));
        const chat = yield* start(restart ? "stop-child-resumed" : "stop-child-roster", entries);
        yield* chat.firstTerminal;
        yield* awaitUntil(() => chat.commandStatus() === "completed", "first command gone");
        assert.isTrue(yield* chat.pending());
        assert.equal(backgroundRoster(chat.events, child)[0]?.taskId, survivor.itemId);
        yield* chat.runtime.interruptTurn({ ...chat.target(root), ...stop });
        assert.equal(yield* chat.pending(), restart);
        if (restart) yield* chat.runtime.interruptTurn({ ...chat.target(root), ...stop });
        assert.isFalse(yield* chat.pending());
        assert.isFalse(yield* chat.hasPendingBackgroundWork);
        assert.deepEqual(
          chat.turns(resumed).map((turn) => turn.status),
          restart ? ["running", "interrupted"] : [],
        );
      }).pipe(Effect.scoped, Effect.provide(services)),
    );
  });

  it.effect("strict retirement confirms native descendants and background terminals", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptSubagentCommandTranscript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-codex-strict-descendants"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.nativeItemRef?.nativeId === INTERRUPT_CHILD_COMMAND_ITEM &&
                event.turnItem.status === "running",
            ),
          "running native child",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated" && event.threadId === harness.threadId,
        )!.providerTurn.id;
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId,
          requestRuntimeRestart: true,
          requireTerminalAcknowledgement: true,
        });
        assert.lengthOf(harness.terminalEvents(), 1);
        assertChildProviderTerminalBeforeRoot(harness.events, harness.threadId);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect(
    "strict retirement retries its timed-out native source until its real terminal arrives",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const terminalIndex = interruptTimeoutTranscript.entries.findIndex(
            (entry) =>
              entry.type === "expect_outbound" &&
              entry.label === "thread/backgroundTerminals/terminate/two",
          );
          const transcript = makeCodexReplayTranscript({
            scenario: "strict-retirement-retry",
            entries: [
              ...interruptTimeoutTranscript.entries.slice(0, terminalIndex),
              {
                type: "expect_outbound",
                label: "turn/interrupt/retry",
                frame: {
                  id: 6,
                  method: "turn/interrupt",
                  params: { threadId: INTERRUPT_NATIVE_THREAD, turnId: INTERRUPT_NATIVE_TURN },
                },
              },
              { type: "emit_inbound", label: "turn/interrupt/retry", frame: { id: 6, result: {} } },
              ...["57680", "57681"].flatMap(
                (processId, index): CodexReplay.CodexAppServerReplayTranscript["entries"] => [
                  {
                    type: "expect_outbound",
                    label: `terminate/retry/${processId}`,
                    frame: {
                      id: 7 + index,
                      method: "thread/backgroundTerminals/terminate",
                      params: { threadId: INTERRUPT_NATIVE_THREAD, processId },
                    },
                  },
                  {
                    type: "emit_inbound",
                    label: `terminate/retry/${processId}`,
                    frame: { id: 7 + index, result: { terminated: true } },
                  },
                ],
              ),
              {
                type: "emit_inbound",
                label: "turn/completed/ack",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: INTERRUPT_NATIVE_THREAD,
                    turn: makeCodexReplayTurn({ id: INTERRUPT_NATIVE_TURN, status: "interrupted" }),
                  },
                },
              },
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-codex-strict-retirement"),
              text: INTERRUPT_PROMPT,
            }),
          );
          yield* awaitUntil(
            () => harness.events.some((event) => event.type === "provider_turn.updated"),
            "native turn",
          );
          const providerTurnId = harness.events.find(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "provider_turn.updated" }
            > => event.type === "provider_turn.updated",
          )!.providerTurn.id;
          const interrupt = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId,
              requestRuntimeRestart: true,
              requireTerminalAcknowledgement: true,
            })
            .pipe(Effect.forkScoped);
          yield* awaitUntil(
            () =>
              harness.events.filter(
                (event) =>
                  event.type === "turn_item.updated" &&
                  event.turnItem.type === "command_execution" &&
                  event.turnItem.status === "running",
              ).length >= 2,
            "native interrupt boundary",
          );
          yield* TestClock.adjust("10 seconds");
          assert.isTrue(Exit.isFailure(yield* Fiber.join(interrupt).pipe(Effect.exit)));
          assert.lengthOf(harness.terminalEvents(), 0, "A timeout is not a native terminal");
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId,
            requestRuntimeRestart: true,
            requireTerminalAcknowledgement: true,
          });
          yield* awaitUntil(() => harness.terminalEvents().length === 1, "real native terminal");
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("bounds interrupt settlement and drops late completion events", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptTimeoutTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-timeout"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.filter(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "running",
            ).length === 1,
          "running command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated",
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        const interruptFiber = yield* harness.runtime
          .interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId,
          })
          .pipe(Effect.forkScoped);
        yield* awaitUntil(
          () =>
            harness.events.filter(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "running",
            ).length === 2,
          "post-interrupt running command item",
        );

        yield* TestClock.adjust("10 seconds");
        yield* Fiber.join(interruptFiber);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "timeout terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        const terminalProviderTurnsBeforeLateEvents = harness.events.filter(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "interrupted",
        );
        assert.lengthOf(terminalProviderTurnsBeforeLateEvents, 1);

        const commandUpdatesBeforeLateEvents = harness.events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "turn_item.updated" }
          > => event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
        );
        const terminalCommands = commandUpdatesBeforeLateEvents.filter(
          (event) =>
            event.turnItem.status === "interrupted" &&
            event.turnItem.nativeItemRef?.nativeId !== INTERRUPT_TIMEOUT_BOUNDARY_ITEM,
        );
        assert.lengthOf(terminalCommands, 2);
        const boundaryUpdates = commandUpdatesBeforeLateEvents.filter(
          (event) => event.turnItem.nativeItemRef?.nativeId === INTERRUPT_TIMEOUT_BOUNDARY_ITEM,
        );
        const lastBoundaryUpdate = boundaryUpdates.at(-1);
        assert.isDefined(lastBoundaryUpdate);
        assert.equal(lastBoundaryUpdate.turnItem.status, "interrupted");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        yield* TestClock.adjust("20 seconds");
        for (let attempt = 0; attempt < 100; attempt++) {
          yield* Effect.yieldNow;
        }
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.lengthOf(
          harness.events.filter(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.status === "interrupted",
          ),
          terminalProviderTurnsBeforeLateEvents.length,
          "late completion must not duplicate provider-turn finalization",
        );
        assert.lengthOf(
          harness.events.filter(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
          ),
          commandUpdatesBeforeLateEvents.length,
          "late starts and completions must not project after timeout",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const interruptTerminationFailureTranscript = makeCodexReplayTranscript({
    scenario: "codex-interrupt-termination-failure",
    entries: [
      ...interruptMidCommandTranscript.entries
        .filter(
          (entry) => entry.type === "runtime_exit" || entry.label !== "item/completed/command-late",
        )
        .map((entry) =>
          entry.type === "emit_inbound" &&
          entry.label === "thread/backgroundTerminals/list/after-false"
            ? {
                ...entry,
                frame: {
                  id: 6,
                  result: {
                    data: [
                      { itemId: "interrupt-command-one", processId: "57680", command: "sleep 60" },
                    ],
                    nextCursor: null,
                  },
                },
              }
            : entry,
        ),
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/terminate/one-retry",
        frame: {
          id: 8,
          method: "thread/backgroundTerminals/terminate",
          params: { threadId: INTERRUPT_NATIVE_THREAD, processId: "57680" },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/terminate/one-retry",
        frame: { id: 8, result: { terminated: false } },
      },
      {
        type: "expect_outbound",
        label: "thread/backgroundTerminals/list/after-false-retry",
        frame: {
          id: 9,
          method: "thread/backgroundTerminals/list",
          params: { threadId: INTERRUPT_NATIVE_THREAD },
        },
      },
      {
        type: "emit_inbound",
        label: "thread/backgroundTerminals/list/after-false-retry",
        frame: {
          id: 9,
          result: {
            data: [{ itemId: "interrupt-command-one", processId: "57680", command: "sleep 60" }],
            nextCursor: null,
          },
        },
      },
      { type: "runtime_exit", status: "success" },
    ],
  });

  it.effect("attempts every terminal and cleans up tracking when termination fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(interruptTerminationFailureTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-interrupt-termination-failure"),
            text: INTERRUPT_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "running",
            ),
          "running command item",
        );
        const providerTurnId = harness.events.find(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "provider_turn.updated" }
          > => event.type === "provider_turn.updated",
        )?.providerTurn.id;
        assert.isDefined(providerTurnId);

        const interruptExit = yield* harness.runtime
          .interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId,
          })
          .pipe(Effect.exit);

        assert.equal(interruptExit._tag, "Failure");
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    {
      name: "usage",
      code: "usageLimitExceeded",
      notification: false,
      expectedClass: "usage_limit",
    },
    {
      name: "rate",
      code: "rateLimitExceeded",
      notification: false,
      expectedClass: "provider_error",
    },
    {
      name: "http-rate",
      code: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
      notification: true,
      expectedClass: "provider_error",
    },
    {
      name: "http-gateway",
      code: { httpConnectionFailed: { httpStatusCode: 502 } },
      notification: false,
      expectedClass: "provider_error",
    },
    {
      name: "ordinary",
      code: "contextWindowExceeded",
      notification: false,
      expectedClass: "provider_error",
    },
    {
      name: "notification",
      code: "usageLimitExceeded",
      notification: true,
      expectedClass: "usage_limit",
    },
    {
      name: "replacement",
      code: "usageLimitExceeded",
      notification: true,
      expectedClass: "provider_error",
    },
    {
      name: "known-reset",
      code: "usageLimitExceeded",
      notification: false,
      expectedClass: "usage_limit",
    },
    {
      name: "late-reset",
      code: "usageLimitExceeded",
      notification: false,
      expectedClass: "usage_limit",
    },
    {
      name: "matching-details",
      code: "usageLimitExceeded",
      notification: true,
      expectedClass: "usage_limit",
    },
    {
      name: "deferred-reset",
      code: "usageLimitExceeded",
      notification: false,
      expectedClass: "usage_limit",
    },
    { name: "retry", code: "usageLimitExceeded", notification: true, expectedClass: "usage_limit" },
  ] as const)("classifies Codex terminal failures from $name evidence", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeThreadId = `native-limit-${scenario.name}`;
        const nativeTurnId = `turn-limit-${scenario.name}`;
        const message = "Provider stopped this request.";
        const resetAt = "2033-05-19T07:20:00.000Z";
        const snapshot = {
          type: "emit_inbound" as const,
          label: "account/rateLimits/updated",
          frame: {
            method: "account/rateLimits/updated",
            params: {
              rateLimits: {
                limitId: "codex",
                primary: { usedPercent: 100, resetsAt: 2000100000, windowDurationMins: 300 },
              },
            },
          },
        };
        const transcript = makeCodexReplayTranscript({
          scenario: `codex-limit-${scenario.name}`,
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "Continue." }),
            ...(scenario.name === "known-reset" || scenario.name === "deferred-reset"
              ? [snapshot]
              : []),
            ...(scenario.name === "deferred-reset"
              ? [
                  {
                    type: "emit_inbound" as const,
                    label: "item/completed/subAgentActivity-started",
                    frame: {
                      method: "item/completed",
                      params: {
                        threadId: nativeThreadId,
                        turnId: nativeTurnId,
                        item: {
                          type: "subAgentActivity",
                          id: "limit-child-spawn",
                          kind: "started",
                          agentThreadId: "native-limit-child",
                          agentPath: "/root/limit_child",
                        },
                      },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    label: "turn/started/child",
                    frame: {
                      method: "turn/started",
                      params: {
                        threadId: "native-limit-child",
                        turn: makeCodexReplayTurn({
                          id: "limit-child-turn",
                          status: "inProgress",
                        }),
                      },
                    },
                  },
                ]
              : []),
            ...(scenario.notification
              ? [
                  {
                    type: "emit_inbound" as const,
                    label: "error",
                    frame: {
                      method: "error",
                      params: {
                        threadId: nativeThreadId,
                        turnId: nativeTurnId,
                        willRetry: scenario.name === "retry",
                        error: {
                          message,
                          codexErrorInfo: scenario.code,
                          additionalDetails:
                            scenario.name === "matching-details"
                              ? "Detailed provider allowance explanation."
                              : null,
                        },
                      },
                    },
                  },
                ]
              : []),
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: {
                    ...makeCodexReplayTurn({ id: nativeTurnId, status: "failed" }),
                    error: {
                      message: scenario.name === "replacement" ? "A different failure." : message,
                      ...(scenario.name === "http-gateway"
                        ? { additionalDetails: "Proxy connection lost: token=private-value" }
                        : {}),
                      ...(scenario.notification && scenario.name !== "matching-details"
                        ? {}
                        : { codexErrorInfo: scenario.code }),
                    },
                  },
                },
              },
            },
            ...(scenario.name === "late-reset" ? [snapshot] : []),
            ...(scenario.name === "deferred-reset"
              ? [
                  {
                    ...snapshot,
                    frame: {
                      method: "account/rateLimits/updated",
                      params: {
                        rateLimits: {
                          limitId: "codex",
                          primary: {
                            usedPercent: 100,
                            resetsAt: 2000200000,
                            windowDurationMins: 300,
                          },
                        },
                      },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    label: "turn/completed/child",
                    frame: {
                      method: "turn/completed",
                      params: {
                        threadId: "native-limit-child",
                        turn: makeCodexReplayTurn({
                          id: "limit-child-turn",
                          status: "completed",
                        }),
                      },
                    },
                  },
                ]
              : []),
          ],
        });
        const resetReceipt = yield* Deferred.make<void>();
        const harness = yield* makeCodexReplayHarness(transcript, (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.failure.resetAt === resetAt
            ? Deferred.succeed(resetReceipt, undefined)
            : Effect.void,
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            text: "Continue.",
            attemptId: RunAttemptId.make(`attempt-limit-${scenario.name}`),
          }),
        );
        yield* harness.firstTerminal;
        const terminal = harness.terminalEvents()[0];
        assert.equal(terminal?.status, "failed");
        if (terminal?.status !== "failed") return;
        assert.equal(terminal.failure.class, scenario.expectedClass);
        assert.equal(terminal.threadDisposition, "reusable");
        if (scenario.name === "known-reset" || scenario.name === "deferred-reset")
          assert.equal(terminal.failure.resetAt, resetAt);
        if (scenario.name === "matching-details") {
          assert.equal(terminal.failure.message, message);
          assert.equal(terminal.failure.diagnostic, "Detailed provider allowance explanation.");
        }
        if (scenario.name === "http-rate") assert.equal(terminal.failure.httpStatusCode, 429);
        if (scenario.name === "http-gateway") {
          assert.equal(terminal.failure.httpStatusCode, 502);
          assert.include(terminal.failure.diagnostic!, "Proxy connection lost");
          assert.notInclude(terminal.failure.diagnostic!, "private-value");
        }
        if (scenario.name === "late-reset") {
          yield* Deferred.await(resetReceipt);
          const item = harness.events.find(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "error" &&
              event.turnItem.failure.resetAt === resetAt,
          );
          assert.isDefined(item);
        }
        if (scenario.name === "retry") assert.equal(terminal.retry?.attempt, 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const FAILED_SCENARIO = "codex-failed-mid-command";
  const FAILED_NATIVE_THREAD = "native-codex-failed-thread";
  const FAILED_NATIVE_TURN = "native-codex-failed-turn";
  const FAILED_COMMAND_ITEM = "exec-codex-failed-command";
  const FAILED_COMMAND = "sleep 30";
  const FAILED_PROMPT = "Run a command that will be abandoned when the turn fails.";

  const failedMidCommandTranscript = makeCodexReplayTranscript({
    scenario: FAILED_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: FAILED_NATIVE_THREAD,
        nativeTurnId: FAILED_NATIVE_TURN,
        prompt: FAILED_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/command",
        frame: {
          method: "item/started",
          params: {
            item: {
              type: "commandExecution",
              id: FAILED_COMMAND_ITEM,
              command: FAILED_COMMAND,
              cwd: "/workspace",
              processId: "99",
              source: "unifiedExecStartup",
              status: "inProgress",
              commandActions: [{ type: "unknown", command: FAILED_COMMAND }],
              aggregatedOutput: null,
              exitCode: null,
              durationMs: null,
            },
            threadId: FAILED_NATIVE_THREAD,
            turnId: FAILED_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: FAILED_NATIVE_THREAD,
            turn: {
              ...makeCodexReplayTurn({
                id: FAILED_NATIVE_TURN,
                status: "failed",
              }),
              error: { message: "provider failed mid-command" },
            },
          },
        },
      },
    ],
  });

  it.effect("terminalizes running command items before turn.terminal on failed turns", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(failedMidCommandTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-failed-mid-command"),
            text: FAILED_PROMPT,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "failed");

        const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");
        const failedCommandIndex = harness.events.findIndex(
          (event, index) =>
            index < terminalIndex &&
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "failed",
        );
        assert.isAtLeast(failedCommandIndex, 0);
        assert.isAbove(
          terminalIndex,
          failedCommandIndex,
          "failed-turn command terminalization must precede turn.terminal",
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

  const MCP_APP_SCENARIO = "codex-mcp-app-capture";
  const MCP_APP_NATIVE_THREAD = "native-codex-mcp-app-thread";
  const MCP_APP_NATIVE_TURN = "native-codex-mcp-app-turn";
  const MCP_APP_ITEM = "mcp-weather-call";
  const MCP_APP_PROMPT = "Show the weather in Oslo.";
  const MCP_APP_RESOURCE = "ui://weather/dashboard";
  const MCP_APP_HTML = "<!doctype html><html><body><p>Weather</p><script>1</script></body></html>";
  const mcpAppToolItem = (status: "inProgress" | "completed") => ({
    type: "mcpToolCall",
    id: MCP_APP_ITEM,
    server: "weather",
    tool: "get_weather",
    status,
    arguments: { city: "Oslo" },
    mcpAppResourceUri: MCP_APP_RESOURCE,
    ...(status === "completed"
      ? { result: { content: [{ type: "text", text: "Sunny" }], structuredContent: { temp: 21 } } }
      : {}),
  });

  const mcpAppTranscript = makeCodexReplayTranscript({
    scenario: MCP_APP_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: MCP_APP_NATIVE_THREAD,
        nativeTurnId: MCP_APP_NATIVE_TURN,
        prompt: MCP_APP_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/app-tool",
        frame: {
          method: "item/started",
          params: {
            item: mcpAppToolItem("inProgress"),
            threadId: MCP_APP_NATIVE_THREAD,
            turnId: MCP_APP_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/app-tool",
        frame: {
          method: "item/completed",
          params: {
            item: mcpAppToolItem("completed"),
            threadId: MCP_APP_NATIVE_THREAD,
            turnId: MCP_APP_NATIVE_TURN,
            completedAtMs: 1782622441500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: MCP_APP_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: MCP_APP_NATIVE_TURN, status: "completed" }),
          },
        },
      },
      {
        type: "expect_outbound",
        label: "mcpServer/resource/read",
        frame: {
          id: 4,
          method: "mcpServer/resource/read",
          params: { threadId: MCP_APP_NATIVE_THREAD, server: "weather", uri: MCP_APP_RESOURCE },
        },
      },
      {
        type: "emit_inbound",
        label: "mcpServer/resource/read",
        frame: {
          id: 4,
          result: {
            contents: [
              {
                uri: MCP_APP_RESOURCE,
                mimeType: "text/html;profile=mcp-app",
                text: MCP_APP_HTML,
                _meta: { ui: { csp: { connectDomains: ["https://api.weather.test"] } } },
              },
            ],
          },
        },
      },
    ],
  });

  it.effect("captures an MCP app's resource and holds the turn open until it lands", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const appCaptured = yield* Deferred.make<OrchestrationV2TurnItem>();
        const harness = yield* makeCodexReplayHarness(mcpAppTranscript, (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed"
            ? Deferred.succeed(appCaptured, event.turnItem)
            : Effect.void,
        );
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-mcp-app"),
            text: MCP_APP_PROMPT,
          }),
        );
        const item = yield* Deferred.await(appCaptured);
        assert.equal(harness.terminalEvents()[0]?.status, "completed");

        // The completed tool row is emitted once, with the app, never as a bare row first.
        const completedRows = harness.events.filter(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.status === "completed",
        );
        assert.lengthOf(completedRows, 1);

        assert.equal(item.type, "dynamic_tool");
        const output = item.type === "dynamic_tool" ? (item.output as Record<string, unknown>) : {};
        const reference = readMcpAppReference(output[MCP_APP_OUTPUT_KEY]);
        assert.deepEqual(
          { ...reference, attachmentId: undefined },
          {
            attachmentId: undefined,
            server: "weather",
            tool: "get_weather",
            resourceUri: MCP_APP_RESOURCE,
            csp: { connectDomains: ["https://api.weather.test"] },
          },
        );
        assert.isUndefined(output.result);
        assert.deepEqual(item.type === "dynamic_tool" ? item.mcpToolCall?.result : null, {
          content: [{ type: "text", text: "Sunny" }],
          structuredContent: { temp: 21 },
        });

        const fileSystem = yield* FileSystem.FileSystem;
        const stored = yield* fileSystem.readFileString(
          (yield* Effect.promise(() =>
            resolveAttachmentPathById({
              attachmentsDir: harness.serverConfig.attachmentsDir,
              attachmentId: reference!.attachmentId,
            }),
          ))!,
        );
        // Stored with the app's declared policy ahead of its scripts.
        assert.include(stored, "connect-src https://api.weather.test");
        assert.isBelow(stored.indexOf("Content-Security-Policy"), stored.indexOf("<script>"));
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  // The turn fails while the app's resource read is still outstanding (Codex
  // never answers it), so the capture must be cancelled and its tool row
  // settled before the terminal event closes ingestion.
  const failedMcpAppTranscript = makeCodexReplayTranscript({
    scenario: "codex-mcp-app-capture-failed-turn",
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: MCP_APP_NATIVE_THREAD,
        nativeTurnId: MCP_APP_NATIVE_TURN,
        prompt: MCP_APP_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/completed/app-tool",
        frame: {
          method: "item/completed",
          params: {
            item: mcpAppToolItem("completed"),
            threadId: MCP_APP_NATIVE_THREAD,
            turnId: MCP_APP_NATIVE_TURN,
            completedAtMs: 1782622441500,
          },
        },
      },
      {
        type: "expect_outbound",
        label: "mcpServer/resource/read",
        frame: {
          id: 4,
          method: "mcpServer/resource/read",
          params: { threadId: MCP_APP_NATIVE_THREAD, server: "weather", uri: MCP_APP_RESOURCE },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: MCP_APP_NATIVE_THREAD,
            turn: {
              ...makeCodexReplayTurn({ id: MCP_APP_NATIVE_TURN, status: "failed" }),
              error: { message: "provider failed mid-capture" },
            },
          },
        },
      },
    ],
  });

  it.effect("settles a pending MCP app capture before a failed turn's terminal event", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(failedMcpAppTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-mcp-app-failed"),
            text: MCP_APP_PROMPT,
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "failed");

        const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");
        const rows = harness.events.flatMap((event, index) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed"
            ? [{ index, turnItem: event.turnItem }]
            : [],
        );
        // Settled once, as a plain tool row, ahead of the terminal event.
        assert.lengthOf(rows, 1);
        assert.isBelow(rows[0]!.index, terminalIndex);
        const output = rows[0]!.turnItem.type === "dynamic_tool" ? rows[0]!.turnItem.output : null;
        assert.isUndefined((output as Record<string, unknown> | null)?.[MCP_APP_OUTPUT_KEY]);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  const ORPHAN_WAIT_SCENARIO = "codex-orphaned-dynamic-tool";
  const ORPHAN_WAIT_NATIVE_THREAD = "native-codex-orphan-wait-thread";
  const ORPHAN_WAIT_NATIVE_TURN = "native-codex-orphan-wait-turn";
  const ORPHAN_WAIT_ITEM = "exec-4669f3bb-78c9-4af1-b44e-daa340d2c538";
  const PERSISTENT_MONITOR_ITEM = "exec-persistent-monitor";
  const COMPLETED_WAIT_ITEM = "exec-completed-wait";
  const ORPHAN_WAIT_PROMPT = "Wait on two nested tasks, then finish.";

  const orphanedDynamicToolTranscript = makeCodexReplayTranscript({
    scenario: ORPHAN_WAIT_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: ORPHAN_WAIT_NATIVE_THREAD,
        nativeTurnId: ORPHAN_WAIT_NATIVE_TURN,
        prompt: ORPHAN_WAIT_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/started/completed-wait",
        frame: {
          method: "item/started",
          params: {
            item: {
              type: "mcpToolCall",
              id: COMPLETED_WAIT_ITEM,
              server: "nodex_app",
              tool: "nodex_thread_wait",
              status: "inProgress",
              arguments: { threadId: "thread:completed-wait", timeoutMs: 30000 },
            },
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turnId: ORPHAN_WAIT_NATIVE_TURN,
            startedAtMs: 1782622440500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/completed-wait",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "mcpToolCall",
              id: COMPLETED_WAIT_ITEM,
              server: "nodex_app",
              tool: "nodex_thread_wait",
              status: "completed",
              arguments: { threadId: "thread:completed-wait", timeoutMs: 30000 },
              result: { content: [{ type: "text", text: "idle" }] },
            },
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turnId: ORPHAN_WAIT_NATIVE_TURN,
            completedAtMs: 1782622441500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/started/orphan-wait",
        frame: {
          method: "item/started",
          params: {
            item: {
              type: "mcpToolCall",
              id: ORPHAN_WAIT_ITEM,
              server: "nodex_app",
              tool: "nodex_thread_wait",
              status: "inProgress",
              arguments: {
                threadId:
                  "thread:delegated-task:command%3Amcp%3Aaafffab1-e811-458a-ae83-558e542c61ff%3Adelegate-task%3Areview-mobile-reconnect-opus-20260815",
                timeoutMs: 30000,
              },
            },
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turnId: ORPHAN_WAIT_NATIVE_TURN,
            startedAtMs: 1782622442500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/started/persistent-monitor",
        frame: {
          method: "item/started",
          params: {
            item: {
              type: "dynamicToolCall",
              id: PERSISTENT_MONITOR_ITEM,
              namespace: "grok",
              tool: "monitor",
              status: "inProgress",
              arguments: { persistent: true, command: "tail -f" },
            },
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turnId: ORPHAN_WAIT_NATIVE_TURN,
            startedAtMs: 1782622443500,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed",
        frame: {
          method: "turn/completed",
          params: {
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turn: makeCodexReplayTurn({
              id: ORPHAN_WAIT_NATIVE_TURN,
              status: "completed",
            }),
          },
        },
      },
      {
        type: "emit_inbound",
        label: "item/completed/persistent-monitor",
        afterMs: 30_000,
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "dynamicToolCall",
              id: PERSISTENT_MONITOR_ITEM,
              namespace: "grok",
              tool: "monitor",
              status: "completed",
              arguments: { persistent: true, command: "tail -f" },
              result: { content: [{ type: "text", text: "stopped" }] },
            },
            threadId: ORPHAN_WAIT_NATIVE_THREAD,
            turnId: ORPHAN_WAIT_NATIVE_TURN,
            completedAtMs: 1782622473500,
          },
        },
      },
    ],
  });

  it.effect(
    "terminalizes leftover nonpersistent dynamic tools when a completed turn never closes them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const monitorCompleted = yield* Deferred.make<void>();
          const harness = yield* makeCodexReplayHarness(orphanedDynamicToolTranscript, (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.nativeItemRef?.nativeId === PERSISTENT_MONITOR_ITEM &&
            event.turnItem.status === "completed"
              ? Deferred.succeed(monitorCompleted, undefined)
              : Effect.void,
          );
          const now = yield* DateTime.now;

          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-codex-orphan-wait"),
              text: ORPHAN_WAIT_PROMPT,
            }),
          );
          yield* harness.firstTerminal;
          assert.equal(harness.terminalEvents()[0]?.status, "completed");

          const terminalIndex = harness.events.findIndex((event) => event.type === "turn.terminal");
          const cancelledWait = harness.events.find(
            (event, index) =>
              index < terminalIndex &&
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.nativeItemRef?.nativeId === ORPHAN_WAIT_ITEM &&
              event.turnItem.status === "cancelled",
          );
          assert.isDefined(cancelledWait);
          assert.isAbove(
            terminalIndex,
            harness.events.indexOf(cancelledWait!),
            "orphaned wait terminalization must precede turn.terminal",
          );

          const completedWaitStatuses = new Set(
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.nativeItemRef?.nativeId === COMPLETED_WAIT_ITEM
                ? [event.turnItem.status]
                : [],
            ),
          );
          assert.isTrue(
            completedWaitStatuses.has("completed"),
            "the wait that received item/completed must stay completed",
          );
          assert.isFalse(
            completedWaitStatuses.has("cancelled"),
            "a completed wait must not be rewritten as cancelled",
          );

          const persistentMonitorStatuses = new Set(
            harness.events.flatMap((event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.nativeItemRef?.nativeId === PERSISTENT_MONITOR_ITEM
                ? [event.turnItem.status]
                : [],
            ),
          );
          assert.isTrue(persistentMonitorStatuses.has("running"));
          assert.isFalse(
            persistentMonitorStatuses.has("cancelled"),
            "persistent monitors must remain running after the root turn completes",
          );
          assert.isTrue(
            yield* harness.hasPendingBackgroundWork,
            "persistent dynamic tools must keep the session residency pin until they complete",
          );

          yield* TestClock.adjust("30 seconds");
          yield* Deferred.await(monitorCompleted);
          const lateMonitorUpdateIndex = harness.events.findIndex(
            (event, index) =>
              index > terminalIndex &&
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.nativeItemRef?.nativeId === PERSISTENT_MONITOR_ITEM &&
              event.turnItem.status === "completed",
          );
          assert.isAbove(
            lateMonitorUpdateIndex,
            terminalIndex,
            "persistent tool completion must follow turn.terminal",
          );
          assert.lengthOf(harness.terminalEvents(), 1);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  const RESUME_SCENARIO = "codex-resume-subagent";
  const RESUME_NATIVE_THREAD = "native-codex-resume-thread";
  const RESUME_NATIVE_TURN = "native-codex-resume-root-turn";
  const RESUME_CHILD_THREAD = "native-codex-resume-child-thread";
  const RESUME_CHILD_TURN_1 = "native-codex-resume-child-turn-1";
  const RESUME_CHILD_TURN_2 = "native-codex-resume-child-turn-2";
  const RESUME_PROMPT = "Spawn a sub-agent, nudge it, and reply NUDGED.";

  const childAgentMessage = (input: {
    readonly id: string;
    readonly text: string;
    readonly turnId: string;
    readonly completedAtMs: number;
    readonly afterMs?: number;
    readonly omitPhase?: boolean;
  }): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `item/completed/${input.id}`,
    ...(input.afterMs === undefined ? {} : { afterMs: input.afterMs }),
    frame: {
      method: "item/completed",
      params: {
        item: {
          type: "agentMessage",
          id: input.id,
          text: input.text,
          ...(input.omitPhase ? {} : { phase: "final_answer" as const }),
          memoryCitation: null,
        },
        threadId: RESUME_CHILD_THREAD,
        turnId: input.turnId,
        completedAtMs: input.completedAtMs,
      },
    },
  });

  const childTurnStarted = (
    turnId: string,
    { afterMs, rootTurnId }: { afterMs?: number; rootTurnId?: string } = {},
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/started/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/started",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: {
          ...makeCodexReplayTurn({ id: turnId, status: "inProgress" }),
          ...(rootTurnId === undefined ? {} : { rootTurnId }),
          startedAt: turnId === RESUME_CHILD_TURN_2 ? 1782622470 : 1782622440,
        },
      },
    },
  });

  const childTurnCompleted = (
    turnId: string,
    afterMs?: number,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/completed/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/completed",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: makeCodexReplayTurn({ id: turnId, status: "completed" }),
      },
    },
  });

  const resumePreamble = codexReplayPreamble({
    nativeThreadId: RESUME_NATIVE_THREAD,
    nativeTurnId: RESUME_NATIVE_TURN,
    prompt: RESUME_PROMPT,
  });
  const resumeSubagentTranscript = makeCodexReplayTranscript({
    scenario: RESUME_SCENARIO,
    entries: [
      ...resumePreamble,
      {
        type: "emit_inbound",
        label: "item/completed/subAgentActivity-started",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "subAgentActivity",
              id: "call-codex-resume-spawn",
              kind: "started",
              agentThreadId: RESUME_CHILD_THREAD,
              agentPath: "/root/resume_agent",
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_1),
      childAgentMessage({
        id: "child-first-answer",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442000,
      }),
      childAgentMessage({
        id: "child-first-answer-empty",
        text: "",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442001,
        omitPhase: true,
      }),
      childAgentMessage({
        id: "child-first-answer-duplicate",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442002,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_1, 100),
      {
        type: "emit_inbound",
        label: "item/completed/root-answer",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "root-answer-resume",
              text: "NUDGED",
              phase: "final_answer",
              memoryCitation: null,
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622443000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/root",
        frame: {
          method: "turn/completed",
          params: {
            threadId: RESUME_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: RESUME_NATIVE_TURN, status: "completed" }),
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_2, { afterMs: 30_000 }),
      childAgentMessage({
        id: "child-resume-answer",
        text: "CODEX_RESUME_DONE",
        turnId: RESUME_CHILD_TURN_2,
        completedAtMs: 1782622480000,
        afterMs: 30_000,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_2),
    ],
  });

  const resumeChildId = IdAllocator.derive.threadFromProviderThread({
    driver: CodexAdapterV2.CODEX_DRIVER_KIND,
    nativeThreadId: RESUME_CHILD_THREAD,
  });
  const followupTurn = "follow-up-root";
  const followupChildTurn = "follow-up-child";
  const followupPrompt = "Ask the same agent to check again.";
  const followupPreamble = codexReplayPreamble({
    nativeThreadId: RESUME_NATIVE_THREAD,
    nativeTurnId: followupTurn,
    prompt: followupPrompt,
  });
  const finishFollowup = (status: "completed" | "interrupted") =>
    notification("follow-up ended", "turn/completed", {
      threadId: RESUME_NATIVE_THREAD,
      turn: makeCodexReplayTurn({ id: followupTurn, status }),
    });
  const followupAnswer = childAgentMessage({
    id: "checked-again",
    text: "Checked again.",
    turnId: followupChildTurn,
    completedAtMs: 1782622500000,
  });
  type ReplayHarness = Effect.Success<ReturnType<typeof makeCodexReplayHarness>>;
  const subagentRows = (harness: ReplayHarness) =>
    harness.events.flatMap((event) =>
      event.type === "turn_item.updated" && event.turnItem.type === "subagent"
        ? [event.turnItem]
        : [],
    );
  const namedChild = () =>
    notification("thread/started/child", "thread/started", {
      thread: {
        ...codexReplayThreadResult({ nativeThreadId: RESUME_CHILD_THREAD, forkedFromId: null })
          .thread,
        sessionId: RESUME_NATIVE_THREAD,
        threadSource: "subagent",
        agentNickname: "Ada",
        agentRole: "explorer",
      },
    });
  const startReply = Effect.fnUntraced(function* (harness: ReplayHarness, ordinal: 1 | 2) {
    const input = {
      ...makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make(`attempt-${ordinal}`),
        text: ordinal === 1 ? RESUME_PROMPT : followupPrompt,
      }),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
    };
    yield* harness.runtime.startTurn(input);
    return input;
  });

  // Finish both child turns without advancing the clock past in-flight metadata reads.
  const earlierReply = {
    ...resumeSubagentTranscript,
    entries: resumeSubagentTranscript.entries.map((entry) =>
      entry.type === "emit_inbound" ? { ...entry, afterMs: 0 } : entry,
    ),
  };
  const recordFirstReply = Effect.fnUntraced(function* (harness: ReplayHarness) {
    const first = yield* startReply(harness, 1);
    yield* awaitUntil(
      () =>
        subagentRows(harness).some(
          (row) => row.status === "completed" && row.result === "CODEX_RESUME_DONE",
        ),
      "second child turn recorded",
    );

    const store = yield* ProjectionStore.ProjectionStoreV2;
    const occurredAt = yield* DateTime.now;
    yield* store.apply({
      id: EventId.make("earlier-reply"),
      threadId: first.threadId,
      type: "thread.created",
      payload: first.appThread,
      occurredAt,
    });
    for (const [index, event] of harness.events.entries()) {
      const base = { id: EventId.make(`earlier-${index}`), occurredAt, threadId: resumeChildId };
      if (event.type === "app_thread.created")
        yield* store.apply({ ...base, type: "thread.created", payload: event.appThread });
      if (
        event.type === "provider_thread.updated" &&
        event.providerThread.appThreadId === resumeChildId
      )
        yield* store.apply({
          ...base,
          type: "provider-thread.updated",
          payload: event.providerThread,
        });
      if (event.type === "provider_turn.updated" && event.threadId === resumeChildId)
        yield* store.apply({ ...base, type: "provider-turn.updated", payload: event.providerTurn });
      if (event.type === "subagent.updated")
        yield* store.apply({
          ...base,
          threadId: first.threadId,
          type: "subagent.updated",
          payload: event.subagent,
        });
      if (event.type === "turn_item.updated" && event.turnItem.type === "subagent")
        yield* store.apply({
          ...base,
          threadId: first.threadId,
          type: "turn-item.updated",
          payload: event.turnItem,
        });
    }
    return { row: subagentRows(harness)[0]!, task: harness.subagentUpdates().at(-1)!.subagent };
  });

  // Close the earlier adapter before opening a new session over the same records.
  const earlierSubagent = makeCodexReplayHarness(earlierReply).pipe(
    Effect.flatMap(recordFirstReply),
    Effect.scoped,
  );

  const replayLayers = Layer.mergeAll(
    IdAllocator.layer,
    McpProviderSessions.layer,
    NodeServices.layer,
  );
  const replayRecords = Layer.merge(replayLayers, ProjectionStore.layerMemory);

  it.effect.each(["sqlite", "memory"] as const)(
    "reads an earlier native subagent by its child chat in %s",
    (storage) =>
      Effect.gen(function* () {
        const { row, task } = yield* earlierSubagent;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        assert.isUndefined(yield* readRecordedSubagent(store, ThreadId.make("unknown")));
        assert.isUndefined(yield* readRecordedSubagent(store, task.threadId));
        const record = yield* readRecordedSubagent(store, resumeChildId);
        assert.equal(record?.task.id, task.id);
        assert.equal(record?.childThread.id, resumeChildId);
        assert.equal(record?.providerThread.id, task.providerThreadId);
        assert.equal(record?.turnItemOrdinal, row.ordinal);
        assert.equal(record?.lastTurnOrdinal, 2);
      }).pipe(
        Effect.provide(
          storage === "sqlite"
            ? ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))
            : ProjectionStore.layerMemory,
        ),
        Effect.provide(replayLayers),
      ),
  );

  const sendInput = {
    type: "collabAgentToolCall",
    id: "native-resume-input",
    tool: "sendInput",
    senderThreadId: RESUME_NATIVE_THREAD,
    receiverThreadIds: [RESUME_CHILD_THREAD],
    prompt: "Reply from the continued task",
    model: null,
    reasoningEffort: null,
    agentsStates: {},
  };

  it.effect.each(["rootTurnId", "sendInput"] as const)(
    "adopts an earlier subagent after restart through %s and waits for it on interruption",
    (source) =>
      Effect.gen(function* () {
        const { row, task } = yield* earlierSubagent;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const pending = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
        const transcript = makeCodexReplayTranscript({
          scenario: RESUME_SCENARIO,
          entries: [
            ...followupPreamble,
            // The child can start before the parent reports the interaction.
            namedChild(),
            childTurnStarted(
              followupChildTurn,
              source === "rootTurnId" ? { rootTurnId: followupTurn } : {},
            ),
            notification("interaction", "item/completed", {
              threadId: RESUME_NATIVE_THREAD,
              turnId: followupTurn,
              item:
                source === "sendInput"
                  ? { ...sendInput, status: "completed" }
                  : {
                      type: "subAgentActivity",
                      id: "follow-up",
                      kind: "interacted",
                      agentThreadId: RESUME_CHILD_THREAD,
                      agentPath: "/root/resume_agent",
                    },
            }),
            {
              type: "emit_inbound",
              frame: {
                id: "child-approval",
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: RESUME_CHILD_THREAD,
                  turnId: followupChildTurn,
                  itemId: "child-check",
                  command: "check",
                },
              },
            },
            {
              type: "expect_outbound",
              frame: { id: "child-approval", result: { decision: "accept" } },
            },
            finishFollowup("interrupted"),
            followupAnswer,
            childTurnCompleted(followupChildTurn),
          ],
        });
        const harness = yield* makeCodexReplayHarness(
          transcript,
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
              ? Deferred.succeed(pending, event.runtimeRequest)
              : Effect.void,
          undefined,
          { recordedSubagent: (id) => readRecordedSubagent(store, id) },
        );
        const reply = yield* startReply(harness, 2);
        const approval = yield* Deferred.await(pending);
        const reopened = harness.subagentUpdates()[0]?.subagent;
        assert.include(reopened, {
          id: task.id,
          title: "Ada",
          runId: reply.runId,
          parentNodeId: reply.rootNodeId,
          status: "running",
          result: null,
          completedAt: null,
        });
        const approvalNode = harness.events.flatMap((event) =>
          event.type === "node.updated" && event.node.id === approval.nodeId ? [event.node] : [],
        )[0];
        assert.include(approvalNode, {
          threadId: reply.threadId,
          runId: reply.runId,
          parentNodeId: task.id,
        });
        assert.equal(approval.kind, "command");
        yield* harness.runtime.respondToRuntimeRequest({
          requestId: approval.id,
          decision: "accept",
        });
        yield* harness.firstTerminal;
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        const completed = harness.subagentUpdates().at(-1)!;
        assert.isBelow(
          harness.events.indexOf(completed),
          harness.events.indexOf(harness.terminalEvents()[0]!),
        );
        assert.include(completed.subagent, {
          id: task.id,
          runId: reply.runId,
          status: "completed",
          result: "Checked again.",
        });
        const updatedRow = subagentRows(harness).at(-1);
        assert.include(updatedRow, {
          id: row.id,
          ordinal: row.ordinal,
          runId: reply.runId,
          subagentId: task.id,
        });
        const turn = harness.events
          .flatMap((event) =>
            event.type === "provider_turn.updated" && event.threadId === resumeChildId
              ? [event.providerTurn]
              : [],
          )
          .at(-1);
        if (!turn) return yield* Effect.die("Missing child provider turn");
        assert.equal(turn.providerThreadId, task.providerThreadId);
        assert.include(turn, { ordinal: 3, status: "completed" });
        assert.include(assistantTurnItems(harness.events).at(-1), {
          threadId: resumeChildId,
          providerTurnId: turn.id,
          text: "Checked again.",
        });
      }).pipe(Effect.scoped, Effect.provide(replayRecords)),
  );

  it.effect("leaves child turns unowned without both a known source and a record", () =>
    Effect.gen(function* () {
      yield* earlierSubagent;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const transcript = makeCodexReplayTranscript({
        scenario: RESUME_SCENARIO,
        entries: [
          ...followupPreamble,
          childTurnStarted(followupChildTurn, { rootTurnId: RESUME_NATIVE_TURN }),
          followupAnswer,
          childTurnCompleted(followupChildTurn),
          notification("unknown child", "turn/started", {
            threadId: "unrecorded-child",
            turn: {
              ...makeCodexReplayTurn({ id: "unrecorded-turn", status: "inProgress" }),
              rootTurnId: followupTurn,
            },
          }),
          finishFollowup("completed"),
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript, undefined, undefined, {
        recordedSubagent: (id) => readRecordedSubagent(store, id),
      });
      yield* startReply(harness, 2);
      yield* harness.firstTerminal;
      assert.isEmpty(harness.subagentUpdates());
      assert.isEmpty(assistantTurnItems(harness.events));
      assert.isFalse(
        yield* harness.runtime.hasPendingBackgroundWorkForThread!(harness.providerThread),
      );
    }).pipe(Effect.scoped, Effect.provide(replayRecords)),
  );

  it.effect("ignores a recorded subagent of another chat even with a known source", () =>
    Effect.gen(function* () {
      yield* earlierSubagent;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = "other-chat";
      const transcript = makeCodexReplayTranscript({
        scenario: "other-chat",
        entries: [
          ...codexReplayPreamble({
            nativeThreadId: threadId,
            nativeTurnId: followupTurn,
            prompt: followupPrompt,
          }),
          childTurnStarted(followupChildTurn, { rootTurnId: followupTurn }),
          notification("wrong chat", "item/completed", {
            threadId,
            turnId: followupTurn,
            item: { ...sendInput, senderThreadId: threadId, status: "completed" },
          }),
          followupAnswer,
          childTurnCompleted(followupChildTurn),
          notification("finished", "turn/completed", {
            threadId,
            turn: makeCodexReplayTurn({ id: followupTurn, status: "completed" }),
          }),
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript, undefined, undefined, {
        recordedSubagent: (id) => readRecordedSubagent(store, id),
      });
      yield* startReply(harness, 2);
      yield* harness.firstTerminal;
      assert.isEmpty(harness.subagentUpdates());
      assert.isEmpty(subagentRows(harness));
      assert.isEmpty(assistantTurnItems(harness.events));
    }).pipe(Effect.scoped, Effect.provide(replayRecords)),
  );

  it.effect("drops a completed unowned turn before a later sendInput adopts its child", () =>
    Effect.gen(function* () {
      yield* earlierSubagent;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const transcript = makeCodexReplayTranscript({
        scenario: RESUME_SCENARIO,
        entries: [
          ...followupPreamble,
          childTurnStarted("never-owned"),
          childTurnCompleted("never-owned"),
          notification("send", "item/completed", {
            threadId: RESUME_NATIVE_THREAD,
            turnId: followupTurn,
            item: { ...sendInput, status: "completed" },
          }),
          childTurnStarted(followupChildTurn),
          followupAnswer,
          childTurnCompleted(followupChildTurn),
          finishFollowup("completed"),
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript, undefined, undefined, {
        recordedSubagent: (id) => readRecordedSubagent(store, id),
      });
      yield* startReply(harness, 2);
      yield* harness.firstTerminal;
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "provider_turn.updated" &&
          event.threadId === resumeChildId &&
          event.providerTurn.status === "running"
            ? [[event.providerTurn.nativeTurnRef?.nativeId, event.providerTurn.ordinal]]
            : [],
        ),
        [[followupChildTurn, 3]],
      );
      assert.isFalse(
        yield* harness.runtime.hasPendingBackgroundWorkForThread!(harness.providerThread),
      );
    }).pipe(Effect.scoped, Effect.provide(replayRecords)),
  );

  it.effect(
    "keeps a nested subagent with its parent when Codex names the root and reports an earlier completion",
    () =>
      Effect.gen(function* () {
        const { root, child, grandchild, entries } = nativeRequestOwnershipPreamble(true);
        const finish = (threadId: string, id = `${threadId}-turn`) =>
          notification("finished", "turn/completed", {
            threadId,
            turn: makeCodexReplayTurn({ id, status: "completed" }),
          });
        const again = (threadId: string) => `${threadId}-again`;
        const restart = (threadId: string) =>
          notification("follow-up", "turn/started", {
            threadId,
            turn: {
              ...makeCodexReplayTurn({ id: again(threadId), status: "inProgress" }),
              rootTurnId: `${root}-turn`,
            },
          });
        const driver = CodexAdapterV2.CODEX_DRIVER_KIND;
        const parentId = IdAllocator.derive.threadFromProviderThread({
          driver,
          nativeThreadId: child,
        });
        const parentTurnId = IdAllocator.derive.providerTurn({
          driver,
          nativeTurnId: again(child),
        });
        const nestedId = IdAllocator.derive.threadFromProviderThread({
          driver,
          nativeThreadId: grandchild,
        });
        const previousResult = "Earlier answer";
        // The immediate parent now has a different turn from both the original spawn and the root.
        entries.push(
          finish(grandchild),
          finish(child),
          restart(child),
          restart(grandchild),
          notification("previous result", "item/completed", {
            threadId: child,
            turnId: again(child),
            item: {
              ...sendInput,
              senderThreadId: child,
              receiverThreadIds: [grandchild],
              tool: "wait",
              status: "completed",
              agentsStates: { [grandchild]: { status: "completed", message: previousResult } },
            },
          }),
          notification("previous completion", "item/completed", {
            threadId: child,
            turnId: again(child),
            item: {
              type: "subAgentActivity",
              id: "old-completion",
              kind: "completed",
              agentThreadId: grandchild,
              agentPath: "/root/worker/nested",
            },
          }),
          finish(grandchild, again(grandchild)),
          finish(child, again(child)),
          finish(root),
        );
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: "nested-child", entries }),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("nested"),
            text: "spawn",
          }),
        );
        yield* harness.firstTerminal;
        const rows = subagentRows(harness).filter((row) => row.childThreadId === nestedId);
        assert.include(rows.at(-1), {
          threadId: parentId,
          providerTurnId: parentTurnId,
          runId: null,
          status: "completed",
        });
        const ended = harness.events.findIndex(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.threadId === nestedId &&
            event.providerTurn.ordinal === 2 &&
            event.providerTurn.status === "completed",
        );
        assert.isAtLeast(ended, 0);
        // Progress can join the initial running update, even before the turn-start event.
        const beforeCompletion = harness.events
          .slice(0, ended)
          .findLast(
            (event) =>
              event.type === "subagent.updated" && event.subagent.childThreadId === nestedId,
          );
        if (beforeCompletion?.type !== "subagent.updated")
          return yield* Effect.die("Missing nested task");
        assert.include(beforeCompletion.subagent, { status: "running", result: previousResult });
      }).pipe(Effect.scoped, Effect.provide(replayLayers)),
  );

  it.effect.each(["unsubscribed", "refused", "timed out"] as const)(
    "forgets a chat before unsubscribe and reads its subagent back after reload (child %s)",
    (outcome) =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const transcript = makeCodexReplayTranscript({
          scenario: RESUME_SCENARIO,
          entries: [
            ...earlierReply.entries,
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/unsubscribe",
                params: { threadId: RESUME_NATIVE_THREAD },
              },
            },
            // The old reply must already be gone, and late names must not survive the unload.
            childTurnStarted("after-unload", { rootTurnId: RESUME_NATIVE_TURN }),
            namedChild(),
            { type: "emit_inbound", frame: { id: 4, result: { status: "unsubscribed" } } },
            ...(outcome === "timed out"
              ? []
              : [
                  {
                    type: "expect_outbound" as const,
                    frame: {
                      id: 5,
                      method: "thread/unsubscribe",
                      params: { threadId: RESUME_CHILD_THREAD },
                    },
                  },
                  {
                    type: "emit_inbound" as const,
                    frame:
                      outcome === "refused"
                        ? { id: 5, error: { code: -32600, message: "child refused" } }
                        : { id: 5, result: { status: outcome } },
                  },
                ]),
            ...followupPreamble
              .slice(-3)
              .map((entry) => withReplayRequestId(entry, outcome === "timed out" ? 5 : 6)),
            finishFollowup("completed"),
            // Codex can name the source after the new reply itself has ended.
            childTurnStarted(followupChildTurn, { rootTurnId: followupTurn }),
            followupAnswer,
            childTurnCompleted(followupChildTurn),
          ],
        });
        const readingModel = yield* Deferred.make<void>();
        const unsubscribing: string[] = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          undefined,
          (method, params) => {
            if (
              method !== "thread/unsubscribe" ||
              !Predicate.isObject(params) ||
              typeof params.threadId !== "string"
            )
              return Effect.void;
            const { threadId } = params;
            return Effect.gen(function* () {
              unsubscribing.push(threadId);
              // Hold both requests so neither serial order could reach the other thread.
              if (threadId === RESUME_NATIVE_THREAD) return yield* Effect.sleep("250 millis");
              yield* outcome === "timed out" ? Effect.never : Effect.sleep("1 second");
            });
          },
          {
            recordedSubagent: (id) => readRecordedSubagent(store, id),
            readMetadata: (threadId) =>
              Deferred.succeed(readingModel, undefined).pipe(
                Effect.andThen(Effect.sleep("2 seconds")),
                Effect.as({
                  thread: { id: threadId },
                  model: "old-model",
                  reasoningEffort: "low",
                  serviceTier: "fast",
                }),
              ),
          },
        );
        const { task } = yield* recordFirstReply(harness);
        yield* Deferred.await(readingModel);
        const pending = harness.runtime.hasPendingBackgroundWorkForThread!(harness.providerThread);
        const unloaded = yield* Deferred.make<void>();
        const unload = yield* harness.runtime.unloadThread!({
          providerThread: harness.providerThread,
        }).pipe(
          Effect.tap(() => Deferred.succeed(unloaded, undefined)),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("100 millis");
        assert.sameMembers(unsubscribing, [RESUME_NATIVE_THREAD, RESUME_CHILD_THREAD]);
        yield* TestClock.adjust("400 millis");
        assert.isFalse(yield* Deferred.isDone(unloaded));
        yield* TestClock.adjust(outcome === "timed out" ? "4500 millis" : "500 millis");
        assert.isTrue(yield* Deferred.isDone(unloaded));
        yield* Fiber.join(unload);
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "provider_turn.updated" &&
              event.providerTurn.nativeTurnRef?.nativeId === "after-unload",
          ),
        );
        assert.isFalse(yield* pending);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        // A late answer from the old subscription must not override the newer record.
        yield* store.apply({
          id: EventId.make("updated-title"),
          threadId: task.threadId,
          type: "subagent.updated",
          payload: {
            ...task,
            title: "Reviewer",
            model: "new-model",
            modelSelection: {
              instanceId: task.providerInstanceId,
              model: "new-model",
              options: [{ id: "serviceTier", value: "default" }],
            },
          },
          occurredAt: yield* DateTime.now,
        });
        yield* TestClock.adjust("1 second");
        const reply = yield* startReply(harness, 2);
        yield* awaitUntil(
          () =>
            harness
              .subagentUpdates()
              .some(
                ({ subagent }) =>
                  subagent.status === "completed" && subagent.result === "Checked again.",
              ),
          "child answer after reload",
        );
        const reopened = harness
          .subagentUpdates()
          .filter((event) => event.subagent.runId === reply.runId);
        assert.include(reopened[0]?.subagent, {
          id: task.id,
          title: "Reviewer",
          model: "new-model",
          status: "running",
        });
        assert.lengthOf(harness.terminalEvents(), 2);
        assert.isBelow(
          harness.events.indexOf(harness.terminalEvents()[1]!),
          harness.events.indexOf(reopened[0]!),
        );
        assert.isFalse(yield* pending);
      }).pipe(Effect.scoped, Effect.provide(replayRecords)),
  );

  it.effect("names a spawned agent by the nickname Codex gives it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const named = yield* Deferred.make<void>();
        const entries = [...resumeSubagentTranscript.entries];
        const spawn = entries.findIndex(
          (entry) =>
            entry.type === "emit_inbound" &&
            entry.label === "item/completed/subAgentActivity-started",
        );
        entries.splice(spawn + 1, 0, namedChild());
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: RESUME_SCENARIO, entries }),
          (event) =>
            event.type === "subagent.updated" && event.subagent.title === "Ada"
              ? Deferred.succeed(named, undefined)
              : Effect.void,
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-child-nickname"),
            text: RESUME_PROMPT,
          }),
        );
        yield* Deferred.await(named);
        yield* TestClock.adjust("100 millis");
        yield* harness.firstTerminal;
        assert.equal(harness.subagentUpdates().at(-1)?.subagent.title, "Ada");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    { destination: "fast-only", tier: "priority" },
    { destination: "standard-only", tier: "default" },
  ])(
    "sets the thread tier to $tier when a root turn switches to $destination",
    ({ destination, tier }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const nativeThreadId = "speed-switch";
          const terminals = yield* Queue.unbounded<void>();
          const entries = codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused",
            prompt: "unused",
          }).slice(0, -3);
          const selections = [
            { model: "gpt-6.2-sol", serviceTier: "ultrafast" },
            { model: destination, serviceTier: tier },
          ];
          for (const [index, { model, serviceTier }] of selections.entries()) {
            const turnId = `speed-turn-${index}`;
            const turn = makeCodexReplayTurn({ id: turnId, status: "inProgress" });
            entries.push(
              {
                type: "expect_outbound",
                frame: {
                  id: 3 + index,
                  method: "turn/start",
                  params: {
                    threadId: nativeThreadId,
                    input: [{ type: "text", text: "Go" }],
                    cwd: "/workspace",
                    model,
                    serviceTier,
                    approvalPolicy: "never",
                    approvalsReviewer: "user",
                    sandboxPolicy: { type: "dangerFullAccess" },
                    summary: "detailed",
                  },
                },
              },
              { type: "emit_inbound", frame: { id: 3 + index, result: { turn } } },
              {
                type: "emit_inbound",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: turnId, status: "completed" }),
                  },
                },
              },
            );
          }
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: `speed-switch-${destination}`, entries }),
            (event) =>
              event.type === "turn.terminal" ? Queue.offer(terminals, undefined) : Effect.void,
          );
          for (const [index, { model, serviceTier }] of selections.entries()) {
            yield* harness.runtime.startTurn({
              ...makeCodexTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make(`speed-attempt-${index}`),
                text: "Go",
              }),
              modelSelection: {
                ...CODEX_TEST_MODEL_SELECTION,
                model,
                options: [{ id: "serviceTier", value: serviceTier }],
              },
              runOrdinal: index + 1,
              providerTurnOrdinal: index + 1,
            });
            yield* Queue.take(terminals);
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each([
    { source: "activity", tier: "fast" },
    { source: "activity", tier: "priority" },
    { source: "activity", tier: "ultrafast" },
    { source: "activity", tier: null },
    { source: "spawn", tier: "fast" },
    { source: "spawn", tier: null },
  ])("reads the full $source child selection with tier $tier", ({ source, tier }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const selectionReported = yield* Deferred.make<void>();
        const model = "gpt-6-sol";
        const expectedOptions = [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: tier ?? "default" },
        ];
        const metadataRequests: Array<string> = [];
        const transcript = {
          ...resumeSubagentTranscript,
          entries: resumeSubagentTranscript.entries.map((entry) =>
            source === "spawn" &&
            entry.type === "emit_inbound" &&
            entry.label === "item/completed/subAgentActivity-started"
              ? {
                  type: "emit_inbound" as const,
                  frame: {
                    method: "item/completed",
                    params: {
                      item: {
                        type: "collabAgentToolCall",
                        id: "call-codex-resume-spawn",
                        tool: "spawnAgent",
                        status: "completed",
                        senderThreadId: RESUME_NATIVE_THREAD,
                        receiverThreadIds: [RESUME_CHILD_THREAD],
                        prompt: "Review the design",
                        model: "gpt-6-astra",
                        reasoningEffort: "medium",
                        agentsStates: {},
                      },
                      threadId: RESUME_NATIVE_THREAD,
                      turnId: RESUME_NATIVE_TURN,
                      completedAtMs: 1782622441000,
                    },
                  },
                }
              : entry,
          ),
        };
        const harness = yield* makeCodexReplayHarness(
          transcript,
          (event) =>
            event.type === "subagent.updated" && event.subagent.modelSelection?.model === model
              ? Deferred.succeed(selectionReported, undefined)
              : Effect.void,
          undefined,
          {
            readMetadata: (threadId, method) => {
              metadataRequests.push(method);
              assert.equal(threadId, RESUME_CHILD_THREAD);
              return Effect.succeed({
                thread: { id: threadId },
                model,
                reasoningEffort: "high",
                serviceTier: tier,
              });
            },
          },
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-child-model"),
            text: RESUME_PROMPT,
          }),
        );
        yield* Deferred.await(selectionReported);
        yield* TestClock.adjust("100 millis");
        yield* harness.firstTerminal;
        assert.deepEqual(harness.subagentUpdates().at(-1)?.subagent.modelSelection, {
          instanceId: CODEX_TEST_MODEL_SELECTION.instanceId,
          model,
          options: expectedOptions,
        });
        assert.deepEqual(metadataRequests, ["thread/resume"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(["failed", "malformed", "wrong child", "blank model", "missing tier"] as const)(
    "keeps child history available after a %s selection lookup",
    (readResult) =>
      Effect.scoped(
        Effect.gen(function* () {
          const metadataRead = yield* Deferred.make<void>();
          const metadataRequests: Array<string> = [];
          const harness = yield* makeCodexReplayHarness(
            {
              ...resumeSubagentTranscript,
              entries: [
                ...codexReplayPreamble({
                  nativeThreadId: RESUME_NATIVE_THREAD,
                  nativeTurnId: RESUME_NATIVE_TURN,
                  prompt: RESUME_PROMPT,
                  effort: "high",
                  serviceTier: "fast",
                }),
                ...resumeSubagentTranscript.entries.slice(resumePreamble.length),
              ],
            },
            undefined,
            undefined,
            {
              readMetadata: (threadId, method) => {
                assert.equal(threadId, RESUME_CHILD_THREAD);
                metadataRequests.push(method);
                const response = {
                  thread: { id: readResult === "wrong child" ? "other-child" : threadId },
                  model: readResult === "blank model" ? " \t " : "gpt-6-sol",
                  reasoningEffort: "high",
                  ...(readResult === "missing tier" ? {} : { serviceTier: "fast" }),
                };
                const read =
                  readResult === "failed"
                    ? Effect.fail(
                        new CodexError.CodexAppServerRequestError({
                          code: -32000,
                          errorMessage: "Child metadata unavailable",
                          method,
                        }),
                      )
                    : Effect.succeed(readResult === "malformed" ? {} : response);
                return Deferred.succeed(metadataRead, undefined).pipe(Effect.andThen(read));
              },
            },
          );
          const turnInput = makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-child-model-fallback"),
            text: RESUME_PROMPT,
          });
          const parentSelection = {
            ...CODEX_TEST_MODEL_SELECTION,
            options: [
              { id: "reasoningEffort", value: "high" },
              { id: "serviceTier", value: "fast" },
            ],
          };
          yield* harness.runtime.startTurn({
            ...turnInput,
            modelSelection: parentSelection,
            appThread: { ...turnInput.appThread, modelSelection: parentSelection },
          });
          yield* Deferred.await(metadataRead);
          yield* TestClock.adjust("100 millis");
          yield* harness.firstTerminal;
          assert.equal(harness.subagentUpdates().at(-1)?.subagent.result, "CODEX_FIRST_DONE");
          assert.isUndefined(harness.subagentUpdates().at(-1)?.subagent.modelSelection);
          assert.deepEqual(
            harness.events.flatMap((event) =>
              event.type === "app_thread.created" ? [event.appThread.modelSelection] : [],
            ),
            [CODEX_TEST_MODEL_SELECTION],
          );
          assert.deepEqual(metadataRequests, ["thread/resume"]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect.each([
    { method: "thread/settings/updated", hasInitialSettings: true },
    { method: "model/rerouted", hasInitialSettings: true },
    { method: "model/rerouted", hasInitialSettings: false },
  ] as const)(
    "keeps $method child metadata when an older lookup finishes later (known tier: $hasInitialSettings)",
    ({ method, hasInitialSettings }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const releaseMetadata = yield* Deferred.make<void>();
          const observed = yield* Deferred.make<void>();
          const model = "gpt-5.6-sol";
          let metadataRequests = 0;
          const notification: CodexReplay.CodexAppServerReplayEntry = {
            type: "emit_inbound",
            frame: {
              method,
              params:
                method === "model/rerouted"
                  ? {
                      threadId: RESUME_CHILD_THREAD,
                      turnId: RESUME_CHILD_TURN_1,
                      fromModel: "gpt-6-astra",
                      toModel: model,
                      reason: "highRiskCyberActivity",
                    }
                  : {
                      threadId: RESUME_CHILD_THREAD,
                      threadSettings: {
                        model,
                        effort: "low",
                        serviceTier: "ultrafast",
                        modelProvider: "openai",
                        cwd: "/workspace",
                        approvalPolicy: "never",
                        approvalsReviewer: "auto_review",
                        collaborationMode: { mode: "default", settings: { model } },
                        sandboxPolicy: { type: "dangerFullAccess" },
                      },
                    },
            },
          };
          const initialSettings: CodexReplay.CodexAppServerReplayEntry = {
            type: "emit_inbound",
            frame: {
              method: "thread/settings/updated",
              params: {
                threadId: RESUME_CHILD_THREAD,
                threadSettings: {
                  model: "gpt-6-astra",
                  effort: "low",
                  serviceTier: "ultrafast",
                  modelProvider: "openai",
                  cwd: "/workspace",
                  approvalPolicy: "never",
                  approvalsReviewer: "auto_review",
                  collaborationMode: { mode: "default", settings: { model: "gpt-6-astra" } },
                  sandboxPolicy: { type: "dangerFullAccess" },
                },
              },
            },
          };
          const harness = yield* makeCodexReplayHarness(
            {
              ...resumeSubagentTranscript,
              entries: resumeSubagentTranscript.entries.flatMap((entry) =>
                entry.type === "emit_inbound" && entry.label === "turn/completed/root"
                  ? [entry, ...(hasInitialSettings ? [initialSettings] : []), notification]
                  : [entry],
              ),
            },
            (event) =>
              event.type === "subagent.updated" && event.subagent.model === model
                ? Deferred.succeed(observed, undefined)
                : Effect.void,
            undefined,
            {
              readMetadata: (threadId) => {
                metadataRequests++;
                if (metadataRequests > 1)
                  return Effect.succeed({
                    thread: { id: threadId },
                    model,
                    reasoningEffort: "low",
                    serviceTier: "ultrafast",
                  });
                return Deferred.await(releaseMetadata).pipe(
                  Effect.as({
                    thread: { id: threadId },
                    model: "gpt-6-astra",
                    reasoningEffort: "high",
                    serviceTier: "priority",
                  }),
                );
              },
            },
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-child-model-update"),
              text: RESUME_PROMPT,
            }),
          );
          yield* TestClock.adjust("100 millis");
          yield* Deferred.await(observed);
          assert.equal(harness.subagentUpdates().at(-1)?.subagent.status, "completed");
          yield* Deferred.succeed(releaseMetadata, undefined);
          yield* TestClock.adjust("30 seconds");
          assert.equal(harness.subagentUpdates().at(-1)?.subagent.model, model);
          assert.deepEqual(harness.subagentUpdates().at(-1)?.subagent.modelSelection?.options, [
            { id: "reasoningEffort", value: "low" },
            { id: "serviceTier", value: "ultrafast" },
          ]);
          assert.equal(metadataRequests, hasInitialSettings ? 1 : 2);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect("preserves a subagent result across a trailing empty final and resume", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(resumeSubagentTranscript);
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-codex-resume"),
            text: RESUME_PROMPT,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.subagentUpdates().some((event) => event.subagent.result === "CODEX_FIRST_DONE"),
          "first subagent result",
        );
        assert.lengthOf(
          harness.subagentUpdates().filter((event) => event.subagent.result === "CODEX_FIRST_DONE"),
          1,
        );
        yield* TestClock.adjust("100 millis");
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "root turn terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");
        const settledUpdates = harness.subagentUpdates();
        const firstCompletion = settledUpdates[settledUpdates.length - 1];
        assert.equal(firstCompletion?.subagent.status, "completed");
        assert.equal(firstCompletion?.subagent.result, "CODEX_FIRST_DONE");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        const settledUpdateCount = settledUpdates.length;

        yield* TestClock.adjust("30 seconds");
        yield* awaitUntil(
          () => harness.subagentUpdates().length > settledUpdateCount,
          "subagent re-open",
        );
        const reopened = harness.subagentUpdates()[settledUpdateCount];
        assert.equal(reopened?.subagent.status, "running");
        assert.equal(DateTime.toEpochMillis(reopened!.subagent.startedAt!), 1782622470000);
        assert.isNull(reopened!.subagent.completedAt);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* TestClock.adjust("30 seconds");
        yield* awaitUntil(() => {
          const updates = harness.subagentUpdates();
          const latest = updates[updates.length - 1];
          return (
            latest !== undefined &&
            latest.subagent.status === "completed" &&
            latest.subagent.result === "CODEX_RESUME_DONE"
          );
        }, "resumed subagent completion");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.lengthOf(harness.continuationRequests, 0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each(
    (["permission", "information"] as const).flatMap((kind) =>
      (["approval-required", "auto", "full-access"] as const).map((runtimeMode) => ({
        kind,
        runtimeMode,
      })),
    ),
  )(
    "allows Nodex MCP $kind requests in $runtimeMode while preserving genuine questions",
    ({ kind, runtimeMode }) =>
      Effect.gen(function* () {
        const nativeThreadId = `mcp-${kind}-thread`;
        const nativeTurnId = `mcp-${kind}-turn`;
        const prompt = "Use the connected app";
        let runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
        const requests: string[] = [];
        const config = yield* makeReplayServerConfig(`mcp-${kind}-${runtimeMode}`).pipe(
          Effect.orDie,
        );
        const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }).map(
          (entry) => {
            if (
              entry.type !== "expect_outbound" ||
              !Predicate.isObject(entry.frame) ||
              entry.frame.method !== "turn/start" ||
              !Predicate.isObject(entry.frame.params)
            )
              return entry;
            return {
              ...entry,
              frame: {
                ...entry.frame,
                params: {
                  ...entry.frame.params,
                  approvalPolicy: runtimeMode === "full-access" ? "never" : "on-request",
                  approvalsReviewer: runtimeMode === "auto" ? "auto_review" : "user",
                  sandboxPolicy:
                    runtimeMode === "full-access"
                      ? { type: "dangerFullAccess" }
                      : {
                          type: "workspaceWrite",
                          writableRoots: ["/workspace", config.attachmentsDir],
                          networkAccess: false,
                        },
                },
              },
            };
          },
        );
        const transcript = makeCodexReplayTranscript({
          scenario: `mcp-${kind}`,
          entries: [
            ...preamble,
            {
              type: "emit_inbound",
              frame: {
                id: "native-form",
                method: "mcpServer/elicitation/request",
                params: {
                  serverName: "nodex_app",
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  mode: "form",
                  message: "Choose a destination",
                  ...(kind === "permission"
                    ? { _meta: { codex_approval_kind: "mcp_tool_call" } }
                    : {}),
                  requestedSchema: {
                    type: "object",
                    properties: { destination: { type: "string", enum: ["Oslo", "Paris"] } },
                    required: ["destination"],
                  },
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: "native-form",
                result: {
                  action: "accept",
                  content: kind === "permission" ? {} : { destination: "Oslo" },
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(
          transcript,
          (event) => {
            if (
              event.type !== "runtime_request.updated" ||
              event.runtimeRequest.status !== "pending"
            )
              return Effect.void;
            requests.push(event.runtimeRequest.kind);
            return runtime!
              .respondToRuntimeRequest({
                requestId: event.runtimeRequest.id,
                answers: { destination: "Oslo" },
              })
              .pipe(Effect.orDie);
          },
          undefined,
          undefined,
          undefined,
          config,
        );
        runtime = harness.runtime;
        yield* runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`mcp-${kind}-attempt`),
            text: prompt,
          }),
          runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, runtimeMode },
        });
        yield* harness.firstTerminal;
        assert.deepEqual(requests, kind === "permission" ? [] : ["user_input"]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect.each(["original", "resumed", "native-input"] as const)(
    "captures native MCP calls on the %s child Run across a new foreground Run",
    (ownership) =>
      Effect.gen(function* () {
        const secondTurn = "native-mcp-next-turn";
        const secondPrompt = "Continue in the foreground";
        const callId = "native-reused-call";
        const captured: Array<{
          identity: ExecutionHost.HostTurnIdentity;
          nativeCallId: string;
          nativeThreadId?: string;
          nativeTurnId?: string;
        }> = [];
        const released: string[] = [];
        const mcpItem = (
          threadId: string,
          turnId: string,
          status: "inProgress" | "completed",
        ): CodexReplay.CodexAppServerReplayEntry => ({
          type: "emit_inbound",
          frame: {
            method: status === "inProgress" ? "item/started" : "item/completed",
            params: {
              threadId,
              turnId,
              item: {
                type: "mcpToolCall",
                id: callId,
                server: "nodex_app",
                tool: "read_page",
                arguments: { pageId: "page-other-project" },
                status,
              },
              ...(status === "inProgress"
                ? { startedAtMs: 1782622442000 }
                : { completedAtMs: 1782622444000 }),
            },
          },
        });
        const entries = [...resumeSubagentTranscript.entries];
        const suffixIndex = entries.findIndex(
          (entry) =>
            entry.type === "emit_inbound" && entry.label === `turn/started/${RESUME_CHILD_TURN_2}`,
        );
        entries.splice(suffixIndex);
        const rootCompleteIndex = entries.findIndex(
          (entry) => entry.type === "emit_inbound" && entry.label === "turn/completed/root",
        );
        entries.splice(
          rootCompleteIndex,
          0,
          mcpItem(RESUME_NATIVE_THREAD, RESUME_NATIVE_TURN, "inProgress"),
        );
        entries.push(
          ...codexReplayPreamble({
            nativeThreadId: RESUME_NATIVE_THREAD,
            nativeTurnId: secondTurn,
            prompt: secondPrompt,
          })
            .slice(-3)
            .map((entry) => withReplayRequestId(entry, 4)),
        );
        if (ownership === "native-input") {
          entries.push(
            {
              type: "emit_inbound",
              frame: {
                method: "item/started",
                params: {
                  threadId: RESUME_NATIVE_THREAD,
                  turnId: secondTurn,
                  startedAtMs: 1782622442000,
                  item: { ...sendInput, status: "inProgress" },
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "item/completed",
                params: {
                  threadId: RESUME_NATIVE_THREAD,
                  turnId: secondTurn,
                  completedAtMs: 1782622442001,
                  item: { ...sendInput, status: "completed" },
                },
              },
            },
          );
        }
        entries.push({
          type: "emit_inbound",
          afterMs: 30_000,
          frame: {
            method: "turn/started",
            params: {
              threadId: RESUME_CHILD_THREAD,
              turn: {
                ...makeCodexReplayTurn({ id: RESUME_CHILD_TURN_2, status: "inProgress" }),
                ...(ownership === "native-input"
                  ? {}
                  : {
                      rootTurnId: ownership === "original" ? RESUME_NATIVE_TURN : secondTurn,
                    }),
              },
            },
          },
        });
        entries.push(
          mcpItem(RESUME_CHILD_THREAD, RESUME_CHILD_TURN_2, "inProgress"),
          mcpItem(RESUME_NATIVE_THREAD, secondTurn, "inProgress"),
          mcpItem(RESUME_NATIVE_THREAD, RESUME_NATIVE_TURN, "completed"),
          mcpItem(RESUME_CHILD_THREAD, RESUME_CHILD_TURN_2, "completed"),
          childTurnCompleted(RESUME_CHILD_TURN_2),
          {
            type: "emit_inbound",
            frame: {
              method: "turn/completed",
              params: {
                threadId: RESUME_NATIVE_THREAD,
                turn: makeCodexReplayTurn({ id: secondTurn, status: "failed" }),
              },
            },
          },
        );
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: `native-mcp-${ownership}`, entries }),
        ).pipe(
          Effect.provideService(ExecutionHost.ExecutionHost, {
            prepareTurn: () => Effect.succeed({}),
            captureNativeToolCall: (input) =>
              Effect.sync(() => {
                captured.push(input);
                return `${input.nativeThreadId}:${input.nativeTurnId}:${input.nativeCallId}`;
              }),
            releaseNativeToolCall: (token) =>
              Effect.sync(() => {
                released.push(token);
              }),
          }),
        );
        const makeInput = (attempt: string, text: string, ordinal: number) => {
          const input = makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: DateTime.makeUnsafe("2026-10-14T00:00:00Z"),
            attemptId: RunAttemptId.make(attempt),
            text,
          });
          const identity: ExecutionHost.HostTurnIdentity = {
            projectId: input.appThread.projectId,
            threadId: input.threadId,
            runId: input.runId,
            attemptId: input.attemptId,
            providerInstanceId: input.modelSelection.instanceId,
            providerSessionId: ProviderSessionId.make(`provider-session-native-mcp-${ownership}`),
            providerThreadId: input.providerThread.id,
            nativeGeneration: 1,
            nativeThreadRef: input.providerThread.nativeThreadRef,
            cwd: input.runtimePolicy.cwd,
          };
          return {
            ...input,
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            hostExecutionIdentity: identity,
          };
        };
        const first = makeInput("mcp-first", RESUME_PROMPT, 1);
        const second = makeInput("mcp-second", secondPrompt, 2);
        yield* harness.runtime.startTurn(first);
        yield* TestClock.adjust("100 millis");
        yield* harness.firstTerminal;
        yield* harness.runtime.startTurn(second);
        yield* TestClock.adjust("30 seconds");
        yield* awaitUntil(
          () => captured.length === 3 && released.length === 3,
          "native MCP call capture and release",
        );
        assert.deepEqual(
          captured.map((entry) => ({
            run: entry.identity.runId,
            thread: entry.nativeThreadId,
            turn: entry.nativeTurnId,
            call: entry.nativeCallId,
          })),
          [
            {
              run: first.runId,
              thread: RESUME_NATIVE_THREAD,
              turn: RESUME_NATIVE_TURN,
              call: callId,
            },
            {
              run: ownership === "original" ? first.runId : second.runId,
              thread: RESUME_CHILD_THREAD,
              turn: RESUME_CHILD_TURN_2,
              call: callId,
            },
            { run: second.runId, thread: RESUME_NATIVE_THREAD, turn: secondTurn, call: callId },
          ],
        );
        assert.sameMembers(
          released,
          captured.map(
            (entry) => `${entry.nativeThreadId}:${entry.nativeTurnId}:${entry.nativeCallId}`,
          ),
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("rejects duplicate child starts across parent runs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const firstDone = yield* Deferred.make<void>();
        const resumed = yield* Deferred.make<void>();
        const secondTurn = "native-parent-resume-turn";
        const secondPrompt = "Resume the child.";
        const entries = [...resumeSubagentTranscript.entries];
        const resumeIndex = entries.findIndex(
          (e) => e.type === "emit_inbound" && e.label === `turn/started/${RESUME_CHILD_TURN_2}`,
        );
        const suffix = entries.splice(resumeIndex);
        for (const entry of codexReplayPreamble({
          nativeThreadId: RESUME_NATIVE_THREAD,
          nativeTurnId: secondTurn,
          prompt: secondPrompt,
        }).slice(-3)) {
          entries.push(
            entry.type === "expect_outbound" || entry.type === "emit_inbound"
              ? {
                  ...entry,
                  frame:
                    Predicate.isObject(entry.frame) && "id" in entry.frame
                      ? { ...entry.frame, id: 4 }
                      : entry.frame,
                }
              : entry,
          );
        }
        entries.push(childTurnStarted(RESUME_CHILD_TURN_1));
        entries.push(
          ...suffix.map((entry) =>
            entry.type === "emit_inbound" &&
            entry.label === `turn/started/${RESUME_CHILD_TURN_2}` &&
            Predicate.isObject(entry.frame)
              ? {
                  ...entry,
                  frame: {
                    ...entry.frame,
                    params: {
                      threadId: RESUME_CHILD_THREAD,
                      turn: {
                        ...makeCodexReplayTurn({ id: RESUME_CHILD_TURN_2, status: "inProgress" }),
                        startedAt: 1782622470,
                        rootTurnId: secondTurn,
                      },
                    },
                  },
                }
              : entry,
          ),
        );
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "codex-cross-run-resume",
            entries,
          }),
          (event) =>
            event.type === "turn.terminal"
              ? Deferred.succeed(firstDone, undefined)
              : event.type === "subagent.updated" && event.subagent.runId === "run-cross-run-second"
                ? Deferred.succeed(resumed, undefined)
                : Effect.void,
        );
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("cross-run-first"),
            text: RESUME_PROMPT,
          }),
        );
        yield* TestClock.adjust("100 millis");
        yield* Deferred.await(firstDone);
        yield* harness.runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("cross-run-second"),
            text: secondPrompt,
          }),
          runOrdinal: 2,
          providerTurnOrdinal: 2,
        });
        yield* TestClock.adjust("30 seconds");
        yield* Deferred.await(resumed);
        const row = harness
          .subagentUpdates()
          .find((e) => e.subagent.runId === "run-cross-run-second")?.subagent;
        assert.equal(row?.status, "running");
        assert.equal(row?.parentNodeId, "node-cross-run-second");
        assert.isNull(row?.completedAt);
        assert.isNotNull(row?.startedAt);
        assert.equal(DateTime.toEpochMillis(row!.startedAt!), 1782622470000);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect.each([
    ["pendingInit", "pending"],
    ["running", "running"],
    ["interrupted", "interrupted"],
    ["shutdown", "cancelled"],
    ["notFound", "failed"],
    ["errored", "failed"],
    ["completed", "completed"],
    ["activity-completed", "completed"],
    ["late-activity-completed", "completed"],
    ["stale-running", "completed"],
    ["duplicate-completed", "completed"],
  ] as const)(
    "normalizes subagent %s without losing its lifecycle",
    ([nativeStatus, expectedStatus]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const marker = yield* Deferred.make<void>();
          const firstCompletion = yield* Deferred.make<void>();
          const stateEntry = (
            status: string,
            id: string,
          ): Extract<CodexReplay.CodexAppServerReplayEntry, { type: "emit_inbound" }> => ({
            type: "emit_inbound",
            label: id,
            frame: {
              method: "item/completed",
              params: {
                threadId: RESUME_NATIVE_THREAD,
                turnId: RESUME_NATIVE_TURN,
                item: {
                  type: "collabAgentToolCall",
                  id,
                  tool: "listAgents",
                  status: "completed",
                  senderThreadId: RESUME_NATIVE_THREAD,
                  receiverThreadIds: [RESUME_CHILD_THREAD],
                  agentsStates: { [RESUME_CHILD_THREAD]: { status, message: null } },
                },
              },
            },
          });
          const entries: Array<CodexReplay.CodexAppServerReplayEntry> = [
            ...codexReplayPreamble({
              nativeThreadId: RESUME_NATIVE_THREAD,
              nativeTurnId: RESUME_NATIVE_TURN,
              prompt: RESUME_PROMPT,
            }),
            resumeSubagentTranscript.entries.find(
              (e) =>
                e.type === "emit_inbound" && e.label === "item/completed/subAgentActivity-started",
            )!,
          ];
          if (nativeStatus === "late-activity-completed") {
            entries.push(
              resumeSubagentTranscript.entries.find(
                (e) => e.type === "emit_inbound" && e.label === "turn/completed/root",
              )!,
            );
          }
          if (nativeStatus === "activity-completed" || nativeStatus === "late-activity-completed") {
            entries.push({
              type: "emit_inbound",
              label: "activity-done",
              frame: {
                method: "item/completed",
                params: {
                  threadId: RESUME_NATIVE_THREAD,
                  turnId: RESUME_NATIVE_TURN,
                  item: {
                    type: "subAgentActivity",
                    id: "activity-done",
                    kind: "completed",
                    agentThreadId: RESUME_CHILD_THREAD,
                    agentPath: "/root/resume_agent",
                  },
                },
              },
            });
          } else if (nativeStatus === "stale-running" || nativeStatus === "duplicate-completed") {
            entries.push(stateEntry("completed", "child-completed"), {
              ...stateEntry(
                nativeStatus === "stale-running" ? "running" : "completed",
                "trailing-snapshot",
              ),
              afterMs: 100,
            });
          } else {
            entries.push(stateEntry(nativeStatus, "status-update"));
          }
          // A known child's turn provides a receipt even after the parent context is released.
          if (nativeStatus === "late-activity-completed") {
            entries.push({
              type: "emit_inbound",
              label: "late-marker",
              frame: {
                method: "turn/started",
                params: {
                  threadId: RESUME_CHILD_THREAD,
                  turn: makeCodexReplayTurn({ id: RESUME_CHILD_TURN_1, status: "inProgress" }),
                },
              },
            });
          } else {
            entries.push({
              type: "emit_inbound",
              label: "marker",
              frame: {
                method: "item/completed",
                params: {
                  threadId: RESUME_NATIVE_THREAD,
                  turnId: RESUME_NATIVE_TURN,
                  item: {
                    type: "agentMessage",
                    id: "marker",
                    text: "LIFECYCLE_MARKER",
                    phase: "final_answer",
                    memoryCitation: null,
                  },
                },
              },
            });
          }
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: `subagent-${nativeStatus}`, entries }),
            (event) =>
              (event.type === "message.updated" && event.message.text === "LIFECYCLE_MARKER") ||
              (nativeStatus === "late-activity-completed" &&
                event.type === "provider_turn.updated" &&
                event.providerTurn.nativeTurnRef?.nativeId === RESUME_CHILD_TURN_1)
                ? Deferred.succeed(marker, undefined)
                : event.type === "subagent.updated" && event.subagent.status === "completed"
                  ? Deferred.succeed(firstCompletion, undefined)
                  : Effect.void,
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`subagent-${nativeStatus}`),
              text: RESUME_PROMPT,
            }),
          );
          if (nativeStatus === "stale-running" || nativeStatus === "duplicate-completed") {
            yield* Deferred.await(firstCompletion);
            yield* TestClock.adjust("100 millis");
          }
          yield* Deferred.await(marker);
          const latest = harness.subagentUpdates().at(-1)!.subagent;
          assert.equal(latest.status, expectedStatus);
          if (nativeStatus === "duplicate-completed") {
            const first = harness.subagentUpdates().find((e) => e.subagent.status === "completed")!;
            assert.equal(
              DateTime.toEpochMillis(latest.completedAt!),
              DateTime.toEpochMillis(first.subagent.completedAt!),
            );
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
      ),
  );

  const codexReplayThreadResult = (input: {
    readonly nativeThreadId: string;
    readonly forkedFromId: string | null;
  }) => ({
    thread: {
      id: input.nativeThreadId,
      sessionId: input.nativeThreadId,
      forkedFromId: input.forkedFromId,
      preview: "",
      ephemeral: false,
      modelProvider: "openai",
      createdAt: 1782622440,
      updatedAt: 1782622440,
      status: { type: "idle" },
      path: `/tmp/${input.nativeThreadId}.jsonl`,
      cwd: "/workspace",
      cliVersion: "0.144.0",
      source: "vscode",
      threadSource: null,
      agentNickname: null,
      agentRole: null,
      gitInfo: null,
      name: null,
      turns: [],
    },
    model: "gpt-5.4",
    modelProvider: "openai",
    serviceTier: null,
    cwd: "/workspace",
    instructionSources: [],
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
    reasoningEffort: "medium",
  });

  const errorCauseChainText = (error: unknown): string =>
    error instanceof Error ? `${error.message} ${errorCauseChainText(error.cause)}` : String(error);

  const codexReplaySourceTurn = (input: {
    readonly id: string;
    readonly ordinal: number;
    readonly nativeId: string | null;
    readonly providerThreadId: ProviderThreadId;
    readonly now: DateTime.Utc;
  }): OrchestrationV2ProviderTurn => ({
    id: ProviderTurnId.make(input.id),
    providerThreadId: input.providerThreadId,
    nodeId: NodeId.make(`node-${input.id}`),
    runAttemptId: RunAttemptId.make(`run-attempt-${input.id}`),
    nativeTurnRef:
      input.nativeId === null
        ? { driver: CodexAdapterV2.CODEX_DRIVER_KIND, nativeId: null, strength: "none" }
        : {
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeId: input.nativeId,
            strength: "strong",
          },
    ordinal: input.ordinal,
    status: "completed",
    startedAt: input.now,
    completedAt: input.now,
  });

  it.effect("fails honestly when rolling back a legacy Codex thread", () =>
    Effect.gen(function* () {
      const nativeThreadId = "legacy-rollback-thread";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId: "legacy-rollback-turn",
        prompt: "unused",
      });
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-legacy-rollback",
        entries: [
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            label: "thread/read",
            frame: {
              id: 3,
              method: "thread/read",
              params: { threadId: nativeThreadId, includeTurns: false },
            },
          },
          {
            type: "emit_inbound",
            label: "thread/read",
            frame: {
              id: 3,
              result: { thread: { id: nativeThreadId, historyMode: "legacy" } },
            },
          },
        ],
      });
      const outbound: Array<string> = [];
      const harness = yield* makeCodexReplayHarness(
        transcript,
        () => Effect.void,
        (method) =>
          Effect.sync(() => {
            outbound.push(method);
          }),
      );
      const now = yield* DateTime.now;
      const firstTurn = codexReplaySourceTurn({
        id: "provider-turn-first",
        ordinal: 1,
        nativeId: "native-turn-first",
        providerThreadId: harness.providerThread.id,
        now,
      });
      const secondTurn = codexReplaySourceTurn({
        id: "provider-turn-second",
        ordinal: 2,
        nativeId: "native-turn-second",
        providerThreadId: harness.providerThread.id,
        now,
      });

      const error = yield* Effect.flip(
        harness.runtime.rollbackThread({
          providerThread: harness.providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint-legacy-rollback"),
            appRunOrdinal: 1,
            providerTurn: firstTurn,
          },
          providerThreadTurns: [firstTurn, secondTurn],
        }),
      );

      assert.instanceOf(error, ProviderAdapter.ProviderAdapterRollbackThreadError);
      assert.include(
        errorCauseChainText(error),
        "legacy",
        "legacy rollback must surface an honest unsupported-history failure",
      );
      assert.notInclude(
        outbound,
        "thread/rollback",
        "thread/rollback must not be sent to a legacy Codex thread",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  it.effect(
    "falls back to fork-local thread/revert on paginated history when the source turn lacks a native reference",
    () =>
      Effect.gen(function* () {
        const nativeThreadId = "fallback-source-thread";
        const forkThreadId = "fallback-fork-thread";
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "fallback-source-turn",
          prompt: "unused",
        });
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-fork-paginated-fallback",
          entries: [
            ...preamble.slice(0, 5),
            {
              type: "expect_outbound",
              label: "thread/fork",
              frame: {
                id: 3,
                method: "thread/fork",
                params: {
                  excludeTurns: true,
                  threadId: nativeThreadId,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/fork",
              frame: {
                id: 3,
                result: codexReplayThreadResult({
                  nativeThreadId: forkThreadId,
                  forkedFromId: nativeThreadId,
                }),
              },
            },
            {
              type: "expect_outbound",
              label: "thread/read",
              frame: {
                id: 4,
                method: "thread/read",
                params: { threadId: forkThreadId, includeTurns: false },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/read",
              frame: {
                id: 4,
                result: { thread: { id: forkThreadId, historyMode: "paginated" } },
              },
            },
            {
              type: "expect_outbound",
              label: "thread/turns/list",
              frame: {
                id: 5,
                method: "thread/turns/list",
                params: {
                  threadId: forkThreadId,
                  cursor: null,
                  limit: 1,
                  sortDirection: "desc",
                  itemsView: "summary",
                },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/turns/list",
              frame: {
                id: 5,
                result: {
                  data: [{ id: "native-turn-second", items: [], status: "completed", error: null }],
                  nextCursor: null,
                },
              },
            },
            {
              type: "expect_outbound",
              label: "thread/revert",
              frame: {
                id: 6,
                method: "thread/revert",
                params: { threadId: forkThreadId, beforeTurnId: "native-turn-second" },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/revert",
              frame: {
                id: 6,
                result: codexReplayThreadResult({
                  nativeThreadId: forkThreadId,
                  forkedFromId: null,
                }),
              },
            },
          ],
        });
        const outbound: Array<string> = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              outbound.push(method);
            }),
        );
        const now = yield* DateTime.now;
        const firstTurn = codexReplaySourceTurn({
          id: "provider-turn-first",
          ordinal: 1,
          nativeId: null,
          providerThreadId: harness.providerThread.id,
          now,
        });
        const secondTurn = codexReplaySourceTurn({
          id: "provider-turn-second",
          ordinal: 2,
          nativeId: "native-turn-second",
          providerThreadId: harness.providerThread.id,
          now,
        });

        const forkedProviderThread = yield* harness.runtime.forkThread({
          sourceProviderThread: harness.providerThread,
          sourceProviderTurns: [firstTurn, secondTurn],
          providerTurnId: firstTurn.id,
          targetThreadId: ThreadId.make("thread-fork-paginated-fallback-target"),
        });

        assert.equal(forkedProviderThread.nativeThreadRef?.nativeId, forkThreadId);
        assert.notEqual(forkedProviderThread.id, harness.providerThread.id);
        assert.equal(forkedProviderThread.forkedFrom?.providerTurnId, firstTurn.id);
        assert.deepEqual(outbound.slice(-2), ["thread/turns/list", "thread/revert"]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "fails honestly when a legacy fork cannot honor a source turn without a native reference",
    () =>
      Effect.gen(function* () {
        const nativeThreadId = "legacy-fallback-source-thread";
        const forkThreadId = "legacy-fallback-fork-thread";
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "legacy-fallback-source-turn",
          prompt: "unused",
        });
        const transcript = makeCodexReplayTranscript({
          scenario: "codex-fork-legacy-fallback",
          entries: [
            ...preamble.slice(0, 5),
            {
              type: "expect_outbound",
              label: "thread/fork",
              frame: {
                id: 3,
                method: "thread/fork",
                params: {
                  excludeTurns: true,
                  threadId: nativeThreadId,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/fork",
              frame: {
                id: 3,
                result: codexReplayThreadResult({
                  nativeThreadId: forkThreadId,
                  forkedFromId: nativeThreadId,
                }),
              },
            },
            {
              type: "expect_outbound",
              label: "thread/read",
              frame: {
                id: 4,
                method: "thread/read",
                params: { threadId: forkThreadId, includeTurns: false },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/read",
              frame: {
                id: 4,
                result: { thread: { id: forkThreadId, historyMode: "legacy" } },
              },
            },
          ],
        });
        const outbound: Array<string> = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              outbound.push(method);
            }),
        );
        const now = yield* DateTime.now;
        const firstTurn = codexReplaySourceTurn({
          id: "provider-turn-first",
          ordinal: 1,
          nativeId: null,
          providerThreadId: harness.providerThread.id,
          now,
        });
        const secondTurn = codexReplaySourceTurn({
          id: "provider-turn-second",
          ordinal: 2,
          nativeId: "native-turn-second",
          providerThreadId: harness.providerThread.id,
          now,
        });

        const error = yield* Effect.flip(
          harness.runtime.forkThread({
            sourceProviderThread: harness.providerThread,
            sourceProviderTurns: [firstTurn, secondTurn],
            providerTurnId: firstTurn.id,
            targetThreadId: ThreadId.make("thread-fork-legacy-fallback-target"),
          }),
        );

        assert.instanceOf(error, ProviderAdapter.ProviderAdapterForkThreadError);
        assert.include(
          errorCauseChainText(error),
          "legacy",
          "the missing-native-reference fallback must name the legacy limitation",
        );
        assert.notInclude(
          outbound,
          "thread/rollback",
          "thread/rollback must not be sent to a legacy Codex fork",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "keeps a side fork persistent and separates inherited history from its first request",
    () =>
      Effect.gen(function* () {
        const sourceId = "side-source";
        const childId = "side-child";
        const prompt = "Explain the captured context";
        const preamble = codexReplayPreamble({
          nativeThreadId: sourceId,
          nativeTurnId: "unused",
          prompt,
        });
        const childTurn = codexReplayPreamble({
          nativeThreadId: childId,
          nativeTurnId: "side-turn",
          prompt,
        });
        const transcript = makeCodexReplayTranscript({
          scenario: "side-chat-fork",
          entries: [
            ...preamble.slice(0, 5),
            {
              type: "expect_outbound",
              frame: {
                id: 3,
                method: "thread/fork",
                params: {
                  threadId: sourceId,
                  lastTurnId: "captured-turn",
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                  excludeTurns: true,
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 3,
                result: codexReplayThreadResult({
                  nativeThreadId: childId,
                  forkedFromId: sourceId,
                }),
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/inject_items",
                params: {
                  threadId: childId,
                  items: [
                    {
                      type: "message",
                      role: "user",
                      content: [{ type: "input_text", text: SIDE_CHAT_BOUNDARY_TEXT }],
                    },
                  ],
                },
              },
            },
            { type: "emit_inbound", frame: { id: 4, result: {} } },
            ...childTurn.slice(5, 7).map((entry) => withReplayRequestId(entry, 5)),
            ...childTurn.slice(7),
          ],
        });
        const requests: Array<{ method: string; params: unknown }> = [];
        const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
          Effect.sync(() => {
            requests.push({ method, params });
          }),
        );
        const now = yield* DateTime.now;
        const sourceTurn = codexReplaySourceTurn({
          id: "captured-provider-turn",
          ordinal: 1,
          nativeId: "captured-turn",
          providerThreadId: harness.providerThread.id,
          now,
        });
        const child = yield* harness.runtime.forkThread({
          sourceProviderThread: harness.providerThread,
          sourceProviderTurns: [sourceTurn],
          providerTurnId: sourceTurn.id,
          targetThreadId: ThreadId.make("side-chat-child"),
        });
        assert.equal(child.nativeThreadRef?.nativeId, childId);
        assert.equal(requests.filter(({ method }) => method === "turn/start").length, 0);
        const input = makeCodexTestTurnInput({
          threadId: child.appThreadId!,
          providerThread: child,
          now,
          attemptId: RunAttemptId.make("side-first"),
          text: prompt,
        });
        yield* harness.runtime.startTurn({
          ...input,
          appThread: {
            ...input.appThread,
            sideChat: { sourceThreadId: harness.threadId, sourceRunId: null, nativeFork: true },
          },
        });
        assert.deepEqual(
          requests.slice(-2).map(({ method }) => method),
          ["thread/inject_items", "turn/start"],
        );
        assert.equal(harness.providerThread.nativeThreadRef?.nativeId, sourceId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect(
    "answers an observer that missed output with all of a reply, its subagents included",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root, child, entries } = nativeRequestOwnershipPreamble(false);
          const rootTurnId = `${root}-turn`;
          const childTurnId = `${child}-turn`;
          const startedAtMs = 1782622441000;
          const endedAtMs = 1782622445000;
          const command = (id: string, status: "inProgress" | "completed") => ({
            type: "commandExecution",
            id,
            command: `run ${id}`,
            cwd: "/workspace",
            processId: null,
            source: "agent",
            status,
            commandActions: [],
            aggregatedOutput: null,
            exitCode: null,
            durationMs: null,
            startedAtMs,
            completedAtMs: status === "completed" ? endedAtMs : null,
          });
          const message = (id: string, text: string, completedAtMs: number | null) => ({
            type: "agentMessage",
            id,
            text,
            phase: "final_answer",
            memoryCitation: null,
            startedAtMs,
            completedAtMs,
          });
          const listTurn = (
            id: number,
            threadId: string,
            turnId: string,
            items: ReadonlyArray<unknown>,
          ): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> =>
            [
              { params: { limit: 50, itemsView: "notLoaded" }, items: [] },
              { params: { limit: 1, itemsView: "full" }, items },
            ].flatMap(({ params, items }, index) => [
              {
                type: "expect_outbound" as const,
                frame: {
                  id: id + index,
                  method: "thread/turns/list",
                  params: { threadId, sortDirection: "desc", ...params },
                },
              },
              {
                type: "emit_inbound" as const,
                frame: {
                  id: id + index,
                  result: {
                    data: [{ ...makeCodexReplayTurn({ id: turnId, status: "inProgress" }), items }],
                    nextCursor: null,
                    backwardsCursor: null,
                  },
                },
              },
            ]);
          const started = (id: string) => ({
            type: "emit_inbound" as const,
            frame: {
              method: "item/started",
              params: {
                threadId: root,
                turnId: rootTurnId,
                item: command(id, "inProgress"),
                startedAtMs,
              },
            },
          });
          entries.push(
            started("finished"),
            {
              type: "emit_inbound",
              frame: {
                method: "item/completed",
                params: {
                  threadId: root,
                  turnId: rootTurnId,
                  item: command("finished", "completed"),
                  completedAtMs: endedAtMs,
                },
              },
            },
            started("still-running"),
            {
              type: "emit_inbound",
              frame: {
                id: "unseen-request",
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: child,
                  turnId: childTurnId,
                  itemId: "child-command",
                  command: "curl example.com",
                },
              },
            },
            ...listTurn(4, root, rootTurnId, [
              command("finished", "completed"),
              message("half-written", "Half of the ans", null),
            ]),
            // Codex writes a turn down some time after it starts.
            {
              type: "expect_outbound",
              frame: {
                id: 6,
                method: "thread/turns/list",
                params: {
                  threadId: child,
                  sortDirection: "desc",
                  limit: 50,
                  itemsView: "notLoaded",
                },
              },
            },
            {
              type: "emit_inbound",
              frame: { id: 6, result: { data: [], nextCursor: null, backwardsCursor: null } },
            },
            ...listTurn(7, child, childTurnId, [message("child-answer", "Found it.", endedAtMs)]),
            {
              type: "expect_outbound",
              frame: { id: "unseen-request", result: { decision: "accept" } },
            },
          );
          for (const threadId of [child, root])
            entries.push({
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId,
                  turn: makeCodexReplayTurn({ id: `${threadId}-turn`, status: "completed" }),
                },
              },
            });
          const pending = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({ scenario: "missed-output", entries }),
            (event) =>
              event.type === "runtime_request.updated"
                ? Deferred.succeed(pending, event.runtimeRequest)
                : Effect.void,
          );
          const attemptId = RunAttemptId.make("missed-output-attempt");
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId,
              text: "spawn",
            }),
          );
          const request = yield* Deferred.await(pending);

          const answer = yield* harness.runtime.reconcileTurnByAttempt!({
            providerThread: harness.providerThread,
            attemptId,
            outputMissed: true,
          });
          const describe = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
            events.flatMap((event) => {
              if (event.type === "app_thread.created") return ["subagent chat"];
              if (event.type === "runtime_request.updated")
                return [`request ${event.runtimeRequest.status} ${event.runtimeRequest.id}`];
              if (event.type !== "turn_item.updated") return [];
              const { turnItem } = event;
              if (turnItem.type === "approval_request") return ["approval"];
              if (turnItem.type !== "command_execution" && turnItem.type !== "assistant_message")
                return [];
              const text = turnItem.type === "command_execution" ? turnItem.input : turnItem.text;
              if (turnItem.completedAt === null) return [`${text}: running`];
              const [start, end] = [turnItem.startedAt!, turnItem.completedAt].map(
                DateTime.toEpochMillis,
              );
              return [`${text}: ${start}-${end}`];
            });
          assert.equal(answer.status, "active");
          assert.deepEqual(describe(answer.events), [
            "subagent chat",
            `request pending ${request.id}`,
            `run finished: ${startedAtMs}-${endedAtMs}`,
            "run still-running: running",
            "approval",
          ]);
          assert.lengthOf(answer.subagentOutput ?? [], 1);
          const [readSubagent] = answer.subagentOutput!;
          const unwritten = yield* readSubagent!;
          assert.isTrue(unwritten.outputUnavailable);
          assert.deepEqual(describe(unwritten.events), []);
          const written = yield* readSubagent!;
          assert.isUndefined(written.outputUnavailable);
          assert.deepEqual(describe(written.events), [`Found it.: ${startedAtMs}-${endedAtMs}`]);

          yield* harness.runtime.respondToRuntimeRequest({
            requestId: request.id,
            decision: "accept",
          });
          yield* harness.firstTerminal;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
  );

  it.effect("propagates native thread/fork failures as typed fork errors", () =>
    Effect.gen(function* () {
      const nativeThreadId = "fork-failure-source-thread";
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId: "fork-failure-source-turn",
        prompt: "unused",
      });
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-fork-request-failure",
        entries: [
          ...preamble.slice(0, 5),
          {
            type: "expect_outbound",
            label: "thread/fork",
            frame: {
              id: 3,
              method: "thread/fork",
              params: {
                excludeTurns: true,
                threadId: nativeThreadId,
                lastTurnId: "native-turn-first",
                config: CodexAdapterV2.CODEX_THREAD_CONFIG,
              },
            },
          },
          {
            type: "emit_inbound",
            label: "thread/fork",
            frame: { id: 3, error: { code: -32000, message: "fork exploded" } },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      const now = yield* DateTime.now;
      const firstTurn = codexReplaySourceTurn({
        id: "provider-turn-first",
        ordinal: 1,
        nativeId: "native-turn-first",
        providerThreadId: harness.providerThread.id,
        now,
      });

      const error = yield* Effect.flip(
        harness.runtime.forkThread({
          sourceProviderThread: harness.providerThread,
          sourceProviderTurns: [firstTurn],
          providerTurnId: firstTurn.id,
          targetThreadId: ThreadId.make("thread-fork-failure-target"),
        }),
      );

      assert.instanceOf(error, ProviderAdapter.ProviderAdapterForkThreadError);
      assert.include(errorCauseChainText(error), "fork exploded");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
    ),
  );

  describe("native goals", () => {
    const nativeThreadId = "goal-thread";
    const codexGoal = (status: string, tokensUsed: number) =>
      nativeGoal(nativeThreadId, status, tokensUsed);
    const withReplayRequestId = (
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
      id: number,
    ) =>
      entries.map((entry) =>
        "frame" in entry && Predicate.isObject(entry.frame) && "id" in entry.frame
          ? { ...entry, frame: { ...entry.frame, id } }
          : entry,
      );
    const sessionStart = codexReplayPreamble({
      nativeThreadId,
      nativeTurnId: "unused",
      prompt: "unused",
    }).slice(0, 5);
    const goalTurnInput = (
      harness: {
        readonly threadId: ThreadId;
        readonly providerThread: OrchestrationV2ProviderThread;
      },
      text: string,
    ) =>
      DateTime.now.pipe(
        Effect.map((now) =>
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("goal-attempt"),
            text,
          }),
        ),
      );
    const providerGoals = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
      events.flatMap((event) =>
        event.type === "provider_thread.updated" ? [event.providerThread.goal?.status ?? null] : [],
      );

    it("parses /goal like the Codex TUI", () => {
      assert.deepEqual(CodexAdapterV2.parseCodexGoalCommand("/goal"), { type: "show" });
      assert.deepEqual(CodexAdapterV2.parseCodexGoalCommand(" /goal Pause "), { type: "pause" });
      assert.deepEqual(CodexAdapterV2.parseCodexGoalCommand("/goal resume"), { type: "resume" });
      assert.deepEqual(CodexAdapterV2.parseCodexGoalCommand("/goal clear"), { type: "clear" });
      assert.deepEqual(CodexAdapterV2.parseCodexGoalCommand("/goal fix the\nflaky tests"), {
        type: "set",
        objective: "fix the\nflaky tests",
      });
      assert.isNull(CodexAdapterV2.parseCodexGoalCommand("/goals"));
      assert.isNull(CodexAdapterV2.parseCodexGoalCommand("set a /goal"));
    });

    it.effect("keeps a /goal run open across the turns Codex continues on its own", () =>
      Effect.gen(function* () {
        const listedGoalTurn = (ordinal: number) => ({
          ...makeCodexReplayTurn({ id: `goal-turn-${ordinal}`, status: "completed" }),
          items: [
            {
              type: "agentMessage",
              id: `goal-answer-${ordinal}`,
              text: `Answer ${ordinal}`,
              phase: "final_answer",
              memoryCitation: null,
            },
          ],
        });
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-continuation",
          entries: [
            ...sessionStart,
            ...request(3, "thread/goal/get", { threadId: nativeThreadId }, { goal: null }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, objective, status: "paused" },
              { goal: codexGoal("paused", 0) },
            ),
            // The first goal turn carries this run's turn configuration.
            ...withReplayRequestId(
              codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "goal-turn-1",
                prompt: objective,
              }).slice(5),
              5,
            ),
            ...request(
              6,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "active" },
              { goal: codexGoal("active", 0) },
            ),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-1",
              goal: codexGoal("active", 0),
            }),
            notification("first turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-1", status: "completed" }),
            }),
            notification("continuation", "turn/started", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-2", status: "inProgress" }),
            }),
            notification("goal complete", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-2",
              goal: codexGoal("complete", 1200),
            }),
            notification("continuation done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-2", status: "completed" }),
            }),
            ...[
              {
                params: { limit: 50, itemsView: "notLoaded" },
                data: [listedGoalTurn(2), listedGoalTurn(1)],
                nextCursor: null,
              },
              {
                params: { limit: 1, itemsView: "full" },
                data: [listedGoalTurn(2)],
                nextCursor: "older",
              },
              {
                params: { limit: 1, itemsView: "full", cursor: "older" },
                data: [listedGoalTurn(1)],
                nextCursor: null,
              },
            ].flatMap(({ params, ...page }, index) =>
              request(
                7 + index,
                "thread/turns/list",
                { threadId: nativeThreadId, sortDirection: "desc", ...params },
                { ...page, backwardsCursor: null },
              ),
            ),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(yield* goalTurnInput(harness, `/goal ${objective}`));
        yield* harness.firstTerminal;

        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const providerTurnId = (nativeTurnId: string) =>
          idAllocator.derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId,
          });
        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[providerTurnId("goal-turn-2"), "completed"]],
        );
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running"
              ? [
                  [
                    event.providerTurn.id,
                    event.providerTurn.runAttemptId,
                    event.providerTurn.ordinal,
                  ],
                ]
              : [],
          ),
          [
            [providerTurnId("goal-turn-1"), RunAttemptId.make("goal-attempt"), 1],
            [providerTurnId("goal-turn-2"), RunAttemptId.make("goal-attempt"), 2],
          ],
        );
        assert.equal(providerGoals(harness.events).at(-1), "complete");
        // An observer that lost the first turn's output gets it even after the run went on.
        const replay = yield* harness.runtime.reconcileTurnByAttempt!({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("goal-attempt"),
          outputMissed: true,
          sinceTurnId: providerTurnId("goal-turn-1"),
        });
        assert.equal(replay.status, "completed");
        assert.deepEqual(
          replay.events.flatMap((event) =>
            event.type === "message.updated"
              ? [event.message.text]
              : event.type === "provider_turn.updated"
                ? [`${event.providerTurn.id} ${event.providerTurn.status}`]
                : event.type === "turn.terminal"
                  ? ["ended"]
                  : [],
          ),
          [
            "Answer 1",
            `${providerTurnId("goal-turn-1")} completed`,
            "Answer 2",
            `${providerTurnId("goal-turn-2")} completed`,
            "ended",
          ],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("settles /goal pause with a reply instead of a native turn", () =>
      Effect.gen(function* () {
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-pause",
          entries: [
            ...sessionStart,
            ...request(
              3,
              "thread/goal/get",
              { threadId: nativeThreadId },
              { goal: codexGoal("active", 10) },
            ),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 10) },
            ),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(yield* goalTurnInput(harness, "/goal pause"));
        yield* harness.firstTerminal;

        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["completed"],
        );
        const turns = harness.events.flatMap((event) =>
          event.type === "provider_turn.updated" ? [event.providerTurn] : [],
        );
        assert.isTrue(turns.every((turn) => turn.nativeTurnRef === null));
        assert.include(
          harness.events.flatMap((event) =>
            event.type === "message.updated" && event.message.role === "assistant"
              ? [event.message.text]
              : [],
          ),
          "Goal paused. Send /goal resume to continue.",
        );
        assert.equal(providerGoals(harness.events).at(-1), "paused");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    const goalRead = (id: number, type: "idle" | "active" | "notLoaded") =>
      request(
        id,
        "thread/read",
        { threadId: nativeThreadId, includeTurns: false },
        {
          thread: { id: nativeThreadId, status: { type } },
        },
      );

    it.effect.each(["pause", "clear"] as const)(
      "%s releases a held Run from the native reply without a goal notification",
      (action) =>
        Effect.gen(function* () {
          const threadId = nativeThreadId;
          const prompt = "Keep going";
          const transcript = makeCodexReplayTranscript({
            scenario: `goal-direct-${action}`,
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "first", prompt }),
              notification("active", "thread/goal/updated", {
                threadId,
                turnId: "first",
                goal: codexGoal("active", 10),
              }),
              notification("turn done", "turn/completed", {
                threadId,
                turn: makeCodexReplayTurn({ id: "first", status: "completed" }),
              }),
              notification("accounted", "thread/goal/updated", {
                threadId,
                turnId: null,
                goal: codexGoal("active", 11),
              }),
              ...goalRead(4, "idle"),
              ...(action === "clear"
                ? request(5, "thread/goal/clear", { threadId }, { cleared: true })
                : [
                    ...request(
                      5,
                      "thread/goal/get",
                      { threadId },
                      { goal: codexGoal("active", 11) },
                    ),
                    ...request(
                      6,
                      "thread/goal/set",
                      { threadId, status: "paused" },
                      {
                        goal: codexGoal("paused", 12),
                      },
                    ),
                  ]),
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          yield* harness.runtime.startTurn(yield* goalTurnInput(harness, prompt));
          yield* awaitUntil(
            () =>
              harness.events.some(
                (event) =>
                  event.type === "provider_thread.updated" &&
                  event.providerThread.goal?.tokensUsed === 11,
              ),
            "the completed Turn to be held",
          );
          assert.isEmpty(harness.terminalEvents());
          const result = yield* harness.runtime.controlGoal!({
            providerThread: harness.providerThread,
            action,
          });
          yield* harness.firstTerminal;
          assert.isTrue(result.changed);
          assert.deepEqual(
            result.goal,
            action === "clear"
              ? null
              : {
                  objective,
                  status: "paused",
                  tokensUsed: 12,
                  tokenBudget: null,
                  timeUsedSeconds: 3,
                  updatedAt: DateTime.makeUnsafe(1782622450000),
                },
          );
          assert.deepEqual(
            harness.terminalEvents().map((event) => event.status),
            ["completed"],
          );
          assert.equal(providerGoals(harness.events).at(-1), action === "clear" ? null : "paused");
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
    );

    it.effect(
      "clear lets a live goal Turn finish and interrupts only an unowned continuation",
      () =>
        Effect.gen(function* () {
          const threadId = nativeThreadId;
          const prompt = "Keep going";
          const interrupted: unknown[] = [];
          const transcript = makeCodexReplayTranscript({
            scenario: "goal-late-continuation",
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "first", prompt }),
              notification("active", "thread/goal/updated", {
                threadId,
                turnId: "first",
                goal: codexGoal("active", 10),
              }),
              ...goalRead(4, "active"),
              ...request(5, "thread/goal/clear", { threadId }, { cleared: true }),
              notification("cleared", "thread/goal/cleared", { threadId }),
              notification("turn done", "turn/completed", {
                threadId,
                turn: makeCodexReplayTurn({ id: "first", status: "completed" }),
              }),
              notification("late continuation", "turn/started", {
                threadId,
                turn: makeCodexReplayTurn({ id: "late", status: "inProgress" }),
              }),
              ...request(6, "turn/interrupt", { threadId, turnId: "late" }, {}),
            ],
          });
          const harness = yield* makeCodexReplayHarness(
            transcript,
            () => Effect.void,
            (method, params) =>
              Effect.sync(() => {
                if (method === "turn/interrupt") interrupted.push(params);
              }),
          );
          yield* harness.runtime.startTurn(yield* goalTurnInput(harness, prompt));
          yield* awaitUntil(() => providerGoals(harness.events).includes("active"), "active goal");
          yield* harness.runtime.controlGoal!({
            providerThread: harness.providerThread,
            action: "clear",
          });
          yield* harness.firstTerminal;
          yield* awaitUntil(() => interrupted.length > 0, "late continuation to stop");
          assert.deepEqual(interrupted, [{ threadId, turnId: "late" }]);
          assert.deepEqual(
            harness.terminalEvents().map((event) => event.status),
            ["completed"],
          );
          assert.isNull(providerGoals(harness.events).at(-1));
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
    );

    it.effect(
      "loads an idle native thread and reconciles repeated controls without starting a Turn",
      () =>
        Effect.gen(function* () {
          const threadId = nativeThreadId;
          const transcript = makeCodexReplayTranscript({
            scenario: "idle-goal",
            entries: [
              ...sessionStart,
              ...goalRead(3, "notLoaded"),
              ...request(
                4,
                "thread/resume",
                {
                  threadId,
                  excludeTurns: true,
                  cwd: CODEX_TEST_RUNTIME_POLICY.cwd,
                  model: CODEX_TEST_MODEL_SELECTION.model,
                  config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                },
                { thread: { id: threadId, updatedAt: 1782622450 } },
              ),
              ...request(5, "thread/goal/get", { threadId }, { goal: codexGoal("active", 10) }),
              ...request(
                6,
                "thread/goal/set",
                { threadId, status: "paused" },
                { goal: codexGoal("paused", 11) },
              ),
              ...goalRead(7, "idle"),
              ...request(8, "thread/goal/get", { threadId }, { goal: codexGoal("paused", 11) }),
              ...goalRead(9, "idle"),
              ...request(10, "thread/goal/clear", { threadId }, { cleared: true }),
              ...goalRead(11, "idle"),
              ...request(12, "thread/goal/clear", { threadId }, { cleared: false }),
            ],
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          const control = (action: "pause" | "clear") =>
            harness.runtime.controlGoal!({ providerThread: harness.providerThread, action });
          assert.equal((yield* control("pause")).goal?.status, "paused");
          assert.isFalse((yield* control("pause")).changed);
          assert.deepEqual(yield* control("clear"), { changed: true, goal: null });
          assert.deepEqual(yield* control("clear"), { changed: false, goal: null });
          assert.isEmpty(harness.terminalEvents());
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
          ),
        ),
    );

    it.effect("settles a run held for the next goal turn when Stop arrives in between", () =>
      Effect.gen(function* () {
        const prompt = "Keep going";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-between-turns",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn", prompt }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn",
              goal: codexGoal("active", 10),
            }),
            notification("turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn", status: "completed" }),
            }),
            // Notifications run in order, so seeing this one proves the turn settled.
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: null,
              goal: codexGoal("active", 11),
            }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 10) },
            ),
            notification("goal paused", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: null,
              goal: codexGoal("paused", 10),
            }),
          ],
        });
        const requests: Array<string> = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-hold-attempt"),
            text: prompt,
          }),
        );
        const providerTurnId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
          driver: CodexAdapterV2.CODEX_DRIVER_KIND,
          nativeTurnId: "goal-turn",
        });
        const turnStatuses = () =>
          harness.events.flatMap((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.id === providerTurnId
              ? [event.providerTurn.status]
              : [],
          );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the completed turn to be held",
        );
        // The held turn keeps reading as running, so Stop still reaches the adapter.
        assert.deepEqual(turnStatuses(), ["running"]);
        assert.lengthOf(harness.terminalEvents(), 0);

        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId,
        });
        yield* harness.firstTerminal;

        assert.notInclude(requests, "turn/interrupt");
        assert.deepEqual(turnStatuses(), ["running", "completed"]);
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("moves a Stop that names an earlier goal turn to the turn Codex continued with", () =>
      Effect.gen(function* () {
        const prompt = "Keep going";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-after-continuation",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn-a", prompt }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-a",
              goal: codexGoal("active", 10),
            }),
            notification("first turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-a", status: "completed" }),
            }),
            notification("continuation", "turn/started", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "inProgress" }),
            }),
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-b",
              goal: codexGoal("active", 11),
            }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 11) },
            ),
            ...request(
              5,
              "turn/interrupt",
              { threadId: nativeThreadId, turnId: "goal-turn-b" },
              {},
            ),
            notification("continuation interrupted", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "interrupted" }),
            }),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-successor-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the continuation to be adopted",
        );
        // The projection may still name the first turn when Stop is dispatched.
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn-a",
          }),
          requestRuntimeRestart: true,
        });
        yield* harness.firstTerminal;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("stops a held goal run's background command when Stop arrives between turns", () =>
      Effect.gen(function* () {
        const prompt = "Start the server";
        const command = "node server.js";
        const commandItem = (status: "inProgress" | "completed") => ({
          type: "commandExecution",
          id: "goal-bg-command",
          command,
          cwd: "/workspace",
          processId: "4242",
          source: "unifiedExecStartup",
          status,
          commandActions: [{ type: "unknown", command }],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        });
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-held-background",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn", prompt }),
            notification("command started", "item/started", {
              item: commandItem("inProgress"),
              threadId: nativeThreadId,
              turnId: "goal-turn",
              startedAtMs: 1782622440500,
            }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn",
              goal: codexGoal("active", 10),
            }),
            notification("turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn", status: "completed" }),
            }),
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: null,
              goal: codexGoal("active", 11),
            }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 11) },
            ),
            ...request(
              5,
              "thread/backgroundTerminals/terminate",
              { threadId: nativeThreadId, processId: "4242" },
              { terminated: true },
            ),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-held-background-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the completed turn to be held",
        );
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn",
          }),
          requestRuntimeRestart: true,
        });
        yield* harness.firstTerminal;
        // The settled-turn path terminates the process (the replay expects that
        // request) before it marks the command interrupted.
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                event.turnItem.status === "interrupted",
            ),
          "the background command to be interrupted",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("moves Stop to a continuation Codex starts while the goal pause is in flight", () =>
      Effect.gen(function* () {
        const prompt = "Keep going";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-races-continuation",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn-a", prompt }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-a",
              goal: codexGoal("active", 10),
            }),
            {
              type: "expect_outbound",
              label: "thread/goal/set",
              frame: {
                id: 4,
                method: "thread/goal/set",
                params: { threadId: nativeThreadId, status: "paused" },
              },
            },
            notification("first turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-a", status: "completed" }),
            }),
            notification("continuation", "turn/started", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "inProgress" }),
            }),
            {
              type: "emit_inbound",
              label: "thread/goal/set",
              frame: { id: 4, result: { goal: codexGoal("paused", 11) } },
            },
            ...request(
              5,
              "turn/interrupt",
              { threadId: nativeThreadId, turnId: "goal-turn-b" },
              {},
            ),
            notification("continuation interrupted", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "interrupted" }),
            }),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-stop-race-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.status === "active",
            ),
          "the goal to be active",
        );
        // Stop names the first turn while it still runs.
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn-a",
          }),
          requestRuntimeRestart: true,
        });
        yield* harness.firstTerminal;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("stops a subagent an earlier goal turn left running when Stop settles the run", () =>
      Effect.gen(function* () {
        const prompt = "Delegate the audit";
        const childThreadId = "goal-child-thread";
        const childTurnId = "goal-child-turn";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-held-subagent",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn", prompt }),
            notification("subagent started", "item/completed", {
              item: {
                type: "subAgentActivity",
                id: "goal-subagent-call",
                kind: "started",
                agentThreadId: childThreadId,
                agentPath: "/root/audit",
              },
              threadId: nativeThreadId,
              turnId: "goal-turn",
              completedAtMs: 1782622441000,
            }),
            notification("child turn", "turn/started", {
              threadId: childThreadId,
              turn: makeCodexReplayTurn({ id: childTurnId, status: "inProgress" }),
            }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn",
              goal: codexGoal("active", 10),
            }),
            notification("turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn", status: "completed" }),
            }),
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: null,
              goal: codexGoal("active", 11),
            }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 11) },
            ),
            ...request(5, "turn/interrupt", { threadId: childThreadId, turnId: childTurnId }, {}),
            notification("child interrupted", "turn/completed", {
              threadId: childThreadId,
              turn: makeCodexReplayTurn({ id: childTurnId, status: "interrupted" }),
            }),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-held-subagent-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the completed turn to be held",
        );
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn",
          }),
          requestRuntimeRestart: true,
        });
        yield* harness.firstTerminal;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.nativeTurnRef?.nativeId === childTurnId &&
                event.providerTurn.status === "interrupted",
            ),
          "the subagent turn to be interrupted",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("stops an earlier goal turn's subagent when the run settles during the pause", () =>
      Effect.gen(function* () {
        const prompt = "Delegate the audit";
        const childThreadId = "goal-race-child-thread";
        const childTurnId = "goal-race-child-turn";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop-run-settles-during-pause",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn-a", prompt }),
            notification("subagent started", "item/completed", {
              item: {
                type: "subAgentActivity",
                id: "goal-race-subagent-call",
                kind: "started",
                agentThreadId: childThreadId,
                agentPath: "/root/audit",
              },
              threadId: nativeThreadId,
              turnId: "goal-turn-a",
              completedAtMs: 1782622441000,
            }),
            notification("child turn", "turn/started", {
              threadId: childThreadId,
              turn: makeCodexReplayTurn({ id: childTurnId, status: "inProgress" }),
            }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-a",
              goal: codexGoal("active", 10),
            }),
            notification("first turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-a", status: "completed" }),
            }),
            notification("continuation", "turn/started", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "inProgress" }),
            }),
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-b",
              goal: codexGoal("active", 11),
            }),
            {
              type: "expect_outbound",
              label: "thread/goal/set",
              frame: {
                id: 4,
                method: "thread/goal/set",
                params: { threadId: nativeThreadId, status: "paused" },
              },
            },
            notification("goal paused", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-b",
              goal: codexGoal("paused", 11),
            }),
            notification("continuation done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-b", status: "completed" }),
            }),
            {
              type: "emit_inbound",
              label: "thread/goal/set",
              frame: { id: 4, result: { goal: codexGoal("paused", 11) } },
            },
            ...request(5, "turn/interrupt", { threadId: childThreadId, turnId: childTurnId }, {}),
            notification("child interrupted", "turn/completed", {
              threadId: childThreadId,
              turn: makeCodexReplayTurn({ id: childTurnId, status: "interrupted" }),
            }),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-settles-during-pause-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the continuation to be adopted",
        );
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn-b",
          }),
          requestRuntimeRestart: true,
        });
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.nativeTurnRef?.nativeId === childTurnId &&
                event.providerTurn.status === "interrupted",
            ),
          "the subagent turn to be interrupted",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("pauses an active goal before Stop interrupts its turn", () =>
      Effect.gen(function* () {
        const prompt = "Keep going";
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-stop",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn", prompt }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn",
              goal: codexGoal("active", 10),
            }),
            ...request(
              4,
              "thread/goal/set",
              { threadId: nativeThreadId, status: "paused" },
              { goal: codexGoal("paused", 10) },
            ),
            ...request(5, "turn/interrupt", { threadId: nativeThreadId, turnId: "goal-turn" }, {}),
            notification("interrupted", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn", status: "interrupted" }),
            }),
          ],
        });
        const requests: Array<string> = [];
        const harness = yield* makeCodexReplayHarness(
          transcript,
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("goal-stop-attempt"),
            text: prompt,
          }),
        );
        yield* awaitUntil(
          () => providerGoals(harness.events).includes("active"),
          "the active goal to reach the provider thread",
        );
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId: "goal-turn",
          }),
        });
        yield* harness.firstTerminal;

        assert.deepEqual(requests.slice(-2), ["thread/goal/set", "turn/interrupt"]);
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["interrupted"],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );

    it.effect("delivers a notice between goal turns into the turn Codex continues with", () =>
      Effect.gen(function* () {
        const prompt = "Keep going";
        const toolOutput = {
          name: "delegate_task",
          namespace: "nodex",
          output: "Delegated task finished.",
          retain: true,
        };
        const transcript = makeCodexReplayTranscript({
          scenario: "goal-gap-notice",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "goal-turn-1", prompt }),
            notification("goal active", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-1",
              goal: codexGoal("active", 10),
            }),
            notification("turn done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-1", status: "completed" }),
            }),
            notification("goal accounted", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: null,
              goal: codexGoal("active", 11),
            }),
            {
              type: "expect_outbound",
              label: "turn/start",
              frame: {
                id: 4,
                method: "turn/start",
                params: { threadId: nativeThreadId, input: [], toolOutput },
              },
            },
            // Codex queued the notice into its own continuation and names
            // that turn before reporting its start.
            {
              type: "emit_inbound",
              label: "turn/start",
              frame: {
                id: 4,
                result: {
                  turn: {
                    ...makeCodexReplayTurn({ id: "goal-turn-2", status: "inProgress" }),
                    startedAt: null,
                  },
                },
              },
            },
            notification("continuation", "turn/started", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-2", status: "inProgress" }),
            }),
            notification("goal complete", "thread/goal/updated", {
              threadId: nativeThreadId,
              turnId: "goal-turn-2",
              goal: codexGoal("complete", 1200),
            }),
            notification("continuation done", "turn/completed", {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "goal-turn-2", status: "completed" }),
            }),
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const turnInput = yield* goalTurnInput(harness, prompt);
        yield* harness.runtime.startTurn(turnInput);
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11,
            ),
          "the completed turn to be held",
        );
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const providerTurnId = (nativeTurnId: string) =>
          idAllocator.derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId,
          });
        yield* harness.runtime.steerTurn({
          delivery: "boundary",
          threadId: harness.threadId,
          runId: turnInput.runId,
          providerThread: harness.providerThread,
          providerTurnId: providerTurnId("goal-turn-1"),
          message: {
            ...turnInput.message,
            messageId: MessageId.make("goal-gap-notice"),
            createdBy: "system",
            creationSource: "server",
            text: toolOutput.output,
            notice: { source: "delegated_task" },
          },
        });
        yield* harness.firstTerminal;

        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[providerTurnId("goal-turn-2"), "completed"]],
        );
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running"
              ? [[event.providerTurn.id, event.providerTurn.ordinal]]
              : [],
          ),
          [
            [providerTurnId("goal-turn-1"), 1],
            [providerTurnId("goal-turn-2"), 2],
          ],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    );
  });

  describe("notices", () => {
    const nativeThreadId = "notice-thread";
    const noticeText = "Delegated task finished: the build is green.";
    const noticeOutput = (name: string) => ({
      name,
      namespace: "nodex",
      output: noticeText,
      retain: true,
    });
    // Codex names the turn before it reports the turn's start.
    const noticeResponse = (id: number, nativeTurnId: string) =>
      ({
        type: "emit_inbound",
        label: "turn/start",
        frame: {
          id,
          result: {
            turn: {
              ...makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
              startedAt: null,
            },
          },
        },
      }) satisfies CodexReplay.CodexAppServerReplayEntry;
    const steerNotice = (id: number, name: string) =>
      ({
        type: "expect_outbound",
        label: "turn/start",
        frame: {
          id,
          method: "turn/start",
          params: { threadId: nativeThreadId, input: [], toolOutput: noticeOutput(name) },
        },
      }) satisfies CodexReplay.CodexAppServerReplayEntry;
    const recordedNotice = (nativeTurnId: string, name: string) => {
      const item = {
        type: "functionCallOutput",
        id: "notice-output",
        name,
        namespace: "nodex",
        output: noticeText,
      };
      return [
        notification("notice recorded", "item/started", {
          threadId: nativeThreadId,
          turnId: nativeTurnId,
          item,
          startedAtMs: 1782622441000,
        }),
        notification("notice recorded", "item/completed", {
          threadId: nativeThreadId,
          turnId: nativeTurnId,
          item,
          completedAtMs: 1782622441000,
        }),
      ];
    };
    /** Codex sends `entry` once `afterMs` passed on the test clock. */
    const later = (
      afterMs: number,
      entry: CodexReplay.CodexAppServerReplayEntry,
    ): CodexReplay.CodexAppServerReplayEntry =>
      entry.type === "emit_inbound" ? { ...entry, afterMs } : entry;
    const turnStarted = (nativeTurnId: string) =>
      notification("turn started", "turn/started", {
        threadId: nativeThreadId,
        turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }),
      });
    const turnCompleted = (
      nativeTurnId: string,
      status: "completed" | "interrupted" = "completed",
    ) =>
      notification("turn done", "turn/completed", {
        threadId: nativeThreadId,
        turn: makeCodexReplayTurn({ id: nativeTurnId, status }),
      });
    const userTurn = (prompt: string, nativeTurnId = "notice-turn-1") =>
      codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
    const noticeMessage = (
      turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
      source: NonNullable<ProviderAdapter.ProviderAdapterV2TurnMessage["notice"]>["source"],
    ): ProviderAdapter.ProviderAdapterV2TurnMessage => ({
      ...turnInput.message,
      messageId: MessageId.make("notice-message"),
      createdBy: "system",
      creationSource: "server",
      text: noticeText,
      notice: { source },
    });
    const providerTurnId = (nativeTurnId: string) =>
      IdAllocator.IdAllocatorV2.pipe(
        Effect.map((idAllocator) =>
          idAllocator.derive.providerTurn({
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeTurnId,
          }),
        ),
      );
    const runningTurns = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
      events.flatMap((event) =>
        event.type === "provider_turn.updated" && event.providerTurn.status === "running"
          ? [[event.providerTurn.id, event.providerTurn.runAttemptId, event.providerTurn.ordinal]]
          : [],
      );
    const projectedNoticeItems = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
      events.filter(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "notice-output",
      );
    const testLayer = Layer.mergeAll(
      IdAllocator.layer,
      McpProviderSessions.layer,
      NodeServices.layer,
    );

    /**
     * Starts a person's turn, and returns the steer of a notice into the run that turn belongs
     * to. `handled` lists the notifications the adapter finished handling.
     */
    const startNoticeScenario = (
      scenario: string,
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
      options: {
        readonly onRequest?: (method: string, params: unknown) => Effect.Effect<void>;
        /** Codex takes the notice, but its answer never reaches Nodex. */
        readonly loseAnswer?: boolean;
        readonly userTurnId?: string;
      } = {},
    ) =>
      Effect.gen(function* () {
        const userTurnId = options.userTurnId ?? "notice-turn-1";
        const handled: Array<string> = [];
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: [...userTurn("Fix the build.", userTurnId), ...entries],
          }),
          undefined,
          options.onRequest,
          undefined,
          (client) => ({
            ...client,
            request: (method, params) =>
              Predicate.isObject(params) && "toolOutput" in params && options.loseAnswer === true
                ? client.request(method, params).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new CodexError.CodexAppServerRequestError({
                          code: -32602,
                          errorMessage: "Undecodable answer",
                          method,
                          operation: "decode-payload",
                        }),
                      ),
                    ),
                  )
                : client.request(method, params),
            handleServerNotification: (method, handler) =>
              client.handleServerNotification(method, (payload) =>
                handler(payload).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      handled.push(method);
                    }),
                  ),
                ),
              ),
          }),
        );
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make(`${scenario}-attempt`),
          text: "Fix the build.",
        });
        yield* harness.runtime.startTurn(turnInput);
        const steer = harness.runtime.steerTurn({
          delivery: "boundary",
          threadId: harness.threadId,
          runId: turnInput.runId,
          providerThread: harness.providerThread,
          providerTurnId: yield* providerTurnId(userTurnId),
          message: noticeMessage(turnInput, "wait"),
        });
        const handledCount = (method: string) =>
          handled.filter((candidate) => candidate === method).length;
        return { harness, turnInput, steer, handledCount };
      });

    /** Starts a person's turn, then steers a notice into the run that turn belongs to. */
    const steerNoticeIntoUserTurn = (
      scenario: string,
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
      onRequest?: (method: string, params: unknown) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const { harness, turnInput, steer } = yield* startNoticeScenario(
          scenario,
          entries,
          onRequest === undefined ? {} : { onRequest },
        );
        yield* steer;
        yield* harness.firstTerminal;
        return { harness, attemptId: turnInput.attemptId };
      });
    const noticeReceipts = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
      events.flatMap((event) =>
        event.type === "message.delivery.updated"
          ? [[event.messageId, event.delivery, event.nativeItemRef?.nativeId]]
          : [],
      );
    const steerDelivery = (exit: Exit.Exit<void, unknown>) => {
      if (Exit.isSuccess(exit)) return "accepted";
      if (Cause.hasInterruptsOnly(exit.cause)) return "interrupted";
      const error = Cause.squash(exit.cause);
      return error instanceof ProviderAdapter.ProviderAdapterSteerRunError
        ? error.delivery
        : "other";
    };

    it.effect("starts an idle chat's turn with a notice as Nodex tool output", () =>
      Effect.gen(function* () {
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "notice-turn-1",
          prompt: noticeText,
        });
        const start = preamble[5]!;
        if (start.type !== "expect_outbound" || !Predicate.isObject(start.frame))
          return yield* Effect.die("Missing start fixture");
        const frame = start.frame as { readonly params: Record<string, unknown> };
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "notice-idle-start",
            entries: [
              ...preamble.slice(0, 5),
              {
                ...start,
                frame: {
                  ...frame,
                  // The run's full turn configuration, with the notice in place of user input.
                  params: { ...frame.params, input: [], toolOutput: noticeOutput("delegate_task") },
                },
              },
              noticeResponse(3, "notice-turn-1"),
              turnStarted("notice-turn-1"),
              ...recordedNotice("notice-turn-1", "delegate_task"),
              turnCompleted("notice-turn-1"),
            ],
          }),
        );
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("notice-idle-attempt"),
          text: noticeText,
        });
        yield* harness.runtime.startTurn({
          ...turnInput,
          message: noticeMessage(turnInput, "delegated_task"),
        });
        yield* harness.firstTerminal;

        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[yield* providerTurnId("notice-turn-1"), "completed"]],
        );
        // The chat shows the notice as its message, not as a tool call.
        assert.lengthOf(projectedNoticeItems(harness.events), 0);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("joins a running turn with a notice instead of the person's words", () =>
      Effect.gen(function* () {
        const requests: Array<string> = [];
        const { harness, attemptId } = yield* steerNoticeIntoUserTurn(
          "notice-join",
          [
            steerNotice(4, "wait_for"),
            noticeResponse(4, "notice-turn-1"),
            ...recordedNotice("notice-turn-1", "wait_for"),
            turnCompleted("notice-turn-1"),
          ],
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );

        assert.notInclude(requests, "turn/steer");
        assert.deepEqual(runningTurns(harness.events), [
          [yield* providerTurnId("notice-turn-1"), attemptId, 1],
        ]);
        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[yield* providerTurnId("notice-turn-1"), "completed"]],
        );
        assert.lengthOf(projectedNoticeItems(harness.events), 0);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect.each([
      ["after", "the joined turn reports its end first"],
      ["before", "Codex names the new turn first"],
    ] as const)(
      "continues the run with the turn a notice starts when its turn ends meanwhile (%s: %s)",
      ([order]) =>
        Effect.gen(function* () {
          const { harness, attemptId } = yield* steerNoticeIntoUserTurn(
            `notice-successor-${order}`,
            [
              steerNotice(4, "wait_for"),
              ...(order === "after"
                ? [turnCompleted("notice-turn-1"), noticeResponse(4, "notice-turn-2")]
                : [noticeResponse(4, "notice-turn-2"), turnCompleted("notice-turn-1")]),
              turnStarted("notice-turn-2"),
              ...recordedNotice("notice-turn-2", "wait_for"),
              turnCompleted("notice-turn-2"),
            ],
          );

          // One run, two turns: the notice is never a run of its own or delivered twice.
          assert.deepEqual(runningTurns(harness.events), [
            [yield* providerTurnId("notice-turn-1"), attemptId, 1],
            [yield* providerTurnId("notice-turn-2"), attemptId, 2],
          ]);
          assert.deepEqual(
            harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
            [[yield* providerTurnId("notice-turn-2"), "completed"]],
          );
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("stops a turn a notice starts after Stop ended its run", () =>
      Effect.gen(function* () {
        const requests: Array<string> = [];
        const { harness } = yield* steerNoticeIntoUserTurn(
          "notice-after-stop",
          [
            steerNotice(4, "wait_for"),
            turnCompleted("notice-turn-1", "interrupted"),
            noticeResponse(4, "notice-turn-2"),
            ...request(
              5,
              "turn/interrupt",
              { threadId: nativeThreadId, turnId: "notice-turn-2" },
              {},
            ),
          ],
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        // The notice stays in the conversation; its turn does not work out of sight.
        yield* awaitUntil(() => requests.includes("turn/interrupt"), "the notice turn to stop");

        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[yield* providerTurnId("notice-turn-1"), "interrupted"]],
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect.each(["undecodable", "interrupted"] as const)(
      "continues the run with the turn Codex starts for a notice whose answer was lost (%s)",
      (lost) =>
        Effect.gen(function* () {
          const { harness, turnInput, steer, handledCount } = yield* startNoticeScenario(
            `notice-lost-answer-${lost}`,
            [
              steerNotice(4, "wait_for"),
              // Repeats the running turn's start once Codex read the notice request.
              turnStarted("notice-turn-1"),
              later(1000, noticeResponse(4, "notice-turn-2")),
              turnCompleted("notice-turn-1"),
              turnStarted("notice-turn-2"),
              ...recordedNotice("notice-turn-2", "wait_for"),
              turnCompleted("notice-turn-2"),
            ],
            { loseAnswer: lost === "undecodable" },
          );
          const steering = yield* Effect.forkChild(Effect.exit(steer));
          yield* awaitUntil(() => handledCount("turn/started") === 2, "the notice request");
          if (lost === "interrupted") yield* Fiber.interrupt(steering);
          yield* TestClock.adjust("1 second");
          yield* harness.firstTerminal;

          if (lost === "undecodable")
            assert.equal(steerDelivery(yield* Fiber.join(steering)), "unknown");
          // Codex took the notice: the run continues with its turn, which never runs unowned.
          assert.deepEqual(runningTurns(harness.events), [
            [yield* providerTurnId("notice-turn-1"), turnInput.attemptId, 1],
            [yield* providerTurnId("notice-turn-2"), turnInput.attemptId, 2],
          ]);
          assert.deepEqual(
            harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
            [[yield* providerTurnId("notice-turn-2"), "completed"]],
          );
          assert.deepEqual(noticeReceipts(harness.events), [
            [MessageId.make("notice-message"), "accepted", "notice-output"],
          ]);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect(
      "settles the run when Codex starts no turn for a lost notice, and stops a late one",
      () =>
        Effect.gen(function* () {
          const requests: Array<string> = [];
          const { harness, steer, handledCount } = yield* startNoticeScenario(
            "notice-lost-answer-late-turn",
            [
              steerNotice(4, "wait_for"),
              noticeResponse(4, "notice-turn-2"),
              turnCompleted("notice-turn-1"),
              later(11_000, turnStarted("notice-turn-2")),
              ...request(
                5,
                "turn/interrupt",
                { threadId: nativeThreadId, turnId: "notice-turn-2" },
                {},
              ),
            ],
            {
              loseAnswer: true,
              onRequest: (method) =>
                Effect.sync(() => {
                  requests.push(method);
                }),
            },
          );
          assert.equal(steerDelivery(yield* Effect.exit(steer)), "unknown");
          yield* awaitUntil(() => handledCount("turn/completed") === 1, "the joined turn to end");
          // Codex may still start the notice's turn, so the run waits for it within the grace.
          yield* TestClock.adjust("9 seconds");
          assert.lengthOf(harness.terminalEvents(), 0);
          yield* TestClock.adjust("2 seconds");
          yield* harness.firstTerminal;
          yield* awaitUntil(() => requests.includes("turn/interrupt"), "the late turn to stop");

          assert.deepEqual(
            harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
            [[yield* providerTurnId("notice-turn-1"), "completed"]],
          );
          assert.lengthOf(runningTurns(harness.events), 1);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect(
      "settles the run when Codex never answers a notice, and stops the turn it names late",
      () =>
        Effect.gen(function* () {
          const requests: Array<string> = [];
          const { harness, steer, handledCount } = yield* startNoticeScenario(
            "notice-unanswered",
            [
              steerNotice(4, "wait_for"),
              turnCompleted("notice-turn-1"),
              later(11_000, noticeResponse(4, "notice-turn-2")),
              ...request(
                5,
                "turn/interrupt",
                { threadId: nativeThreadId, turnId: "notice-turn-2" },
                {},
              ),
            ],
            {
              onRequest: (method) =>
                Effect.sync(() => {
                  requests.push(method);
                }),
            },
          );
          const steering = yield* Effect.forkChild(steer);
          yield* awaitUntil(() => handledCount("turn/completed") === 1, "the joined turn to end");
          yield* TestClock.adjust("9 seconds");
          assert.lengthOf(harness.terminalEvents(), 0);
          yield* TestClock.adjust("2 seconds");
          yield* harness.firstTerminal;
          yield* Fiber.join(steering);
          yield* awaitUntil(() => requests.includes("turn/interrupt"), "the late turn to stop");

          assert.deepEqual(
            harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
            [[yield* providerTurnId("notice-turn-1"), "completed"]],
          );
          assert.lengthOf(runningTurns(harness.events), 1);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect(
      "joins the running turn Codex names by the identity it carries the turn on under",
      () =>
        Effect.gen(function* () {
          const { harness, turnInput, steer } = yield* startNoticeScenario(
            "notice-continued-turn",
            [
              steerNotice(4, "wait_for"),
              noticeResponse(4, "notice-turn-1"),
              ...recordedNotice("notice-turn-1", "wait_for"),
              turnCompleted("notice-turn-1"),
            ],
            { userTurnId: "notice-turn-1-berry-display-1" },
          );
          yield* steer;
          // The run settles with its turn, without waiting out the grace for another one.
          yield* harness.firstTerminal;

          assert.deepEqual(runningTurns(harness.events), [
            [yield* providerTurnId("notice-turn-1-berry-display-1"), turnInput.attemptId, 1],
          ]);
          assert.deepEqual(
            harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
            [[yield* providerTurnId("notice-turn-1-berry-display-1"), "completed"]],
          );
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect(
      "confirms a notice whose answer was lost from its tool output when the chat resumes",
      () =>
        Effect.gen(function* () {
          const { harness, turnInput, steer } = yield* startNoticeScenario(
            "notice-resume-receipt",
            [
              steerNotice(4, "wait_for"),
              noticeResponse(4, "notice-turn-1"),
              turnCompleted("notice-turn-1", "interrupted"),
              {
                type: "expect_outbound",
                frame: {
                  id: 5,
                  method: "thread/resume",
                  params: {
                    threadId: nativeThreadId,
                    excludeTurns: true,
                    config: CodexAdapterV2.CODEX_THREAD_CONFIG,
                  },
                },
              },
              {
                type: "emit_inbound",
                frame: { id: 5, result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
              },
              {
                type: "expect_outbound",
                frame: {
                  id: 6,
                  method: "thread/items/list",
                  params: { threadId: nativeThreadId, limit: 100, sortDirection: "desc" },
                },
              },
              {
                type: "emit_inbound",
                frame: {
                  id: 6,
                  result: {
                    nextCursor: null,
                    backwardsCursor: null,
                    data: [
                      {
                        turnId: "notice-turn-1",
                        startedAtMs: null,
                        completedAtMs: null,
                        item: {
                          type: "functionCallOutput",
                          id: "notice-output",
                          name: "wait_for",
                          namespace: "nodex",
                          output: noticeText,
                        },
                      },
                    ],
                  },
                },
              },
            ],
            { loseAnswer: true },
          );
          assert.equal(steerDelivery(yield* Effect.exit(steer)), "unknown");
          yield* harness.firstTerminal;
          assert.lengthOf(noticeReceipts(harness.events), 0);
          yield* harness.runtime.resumeThread({
            providerThread: harness.providerThread,
            threadId: harness.threadId,
            pendingDeliveries: [noticeMessage(turnInput, "wait")],
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          });
          yield* awaitUntil(() => noticeReceipts(harness.events).length > 0, "the notice receipt");

          assert.deepEqual(noticeReceipts(harness.events), [
            [MessageId.make("notice-message"), "accepted", "notice-output"],
          ]);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect.each(["restart", "unload"] as const)(
      "confirms only the notices still unconfirmed at resume after %s",
      (mode) =>
        Effect.gen(function* () {
          const recorded = (id: string, output: string) => ({
            turnId: "notice-turn-1",
            startedAtMs: null,
            completedAtMs: null,
            item: { type: "functionCallOutput", id, name: "wait_for", namespace: "nodex", output },
          });
          const resume = (id: number, data: ReturnType<typeof recorded>[]) => [
            ...request(
              id,
              "thread/resume",
              {
                threadId: nativeThreadId,
                excludeTurns: true,
                config: CodexAdapterV2.CODEX_THREAD_CONFIG,
              },
              { thread: { id: nativeThreadId, updatedAt: 1782622450 } },
            ),
            ...request(
              id + 1,
              "thread/items/list",
              { threadId: nativeThreadId, limit: 100, sortDirection: "desc" },
              { nextCursor: null, backwardsCursor: null, data },
            ),
          ];
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({
              scenario: "notice-restart-receipt",
              entries: [
                ...userTurn("unused").slice(0, 5),
                ...(mode === "unload"
                  ? [
                      ...resume(3, []),
                      ...request(
                        5,
                        "thread/unsubscribe",
                        { threadId: nativeThreadId },
                        { status: "unsubscribed" },
                      ),
                    ]
                  : []),
                ...resume(mode === "unload" ? 6 : 3, [
                  recorded("earlier-wait-output", "Chat Wait ended: the deploy finished."),
                  recorded("notice-output", noticeText),
                ]),
              ],
            }),
          );
          const loadPending = (id: string) =>
            harness.runtime.resumeThread({
              providerThread: harness.providerThread,
              threadId: harness.threadId,
              pendingDeliveries: [
                {
                  messageId: MessageId.make(id),
                  text: noticeText,
                  attachments: [],
                  notice: { source: "wait" },
                },
              ],
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
            });
          // Identical notices match oldest first. Only the new one still needs confirmation.
          if (mode === "unload") {
            yield* loadPending("old-notice");
            yield* harness.runtime.unloadThread!({ providerThread: harness.providerThread });
          }
          yield* loadPending("notice-message");
          yield* awaitUntil(() => noticeReceipts(harness.events).length > 0, "the notice receipt");

          assert.deepEqual(noticeReceipts(harness.events), [
            [MessageId.make("notice-message"), "accepted", "notice-output"],
          ]);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("reconciles a run held for a notice as still running", () =>
      Effect.gen(function* () {
        const { harness, turnInput, steer, handledCount } = yield* startNoticeScenario(
          "notice-held-reconcile",
          [
            steerNotice(4, "wait_for"),
            turnCompleted("notice-turn-1"),
            ...readTurnEntries({
              id: 5,
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: "notice-turn-1", status: "completed" }),
              withItems: true,
            }),
            noticeResponse(4, "notice-turn-2"),
            turnStarted("notice-turn-2"),
            turnCompleted("notice-turn-2"),
          ],
        );
        const steering = yield* Effect.forkChild(steer);
        yield* awaitUntil(() => handledCount("turn/completed") === 1, "the joined turn to end");
        const reconciled = yield* harness.runtime.reconcileTurn!({
          providerThread: harness.providerThread,
          providerTurnId: yield* providerTurnId("notice-turn-1"),
        });
        // Its turn ended, but the run goes on with the turn Codex starts for the notice.
        assert.equal(reconciled.status, "active");
        assert.isFalse(reconciled.events.some((event) => event.type === "turn.terminal"));
        yield* Fiber.join(steering);
        yield* harness.firstTerminal;

        assert.deepEqual(runningTurns(harness.events), [
          [yield* providerTurnId("notice-turn-1"), turnInput.attemptId, 1],
          [yield* providerTurnId("notice-turn-2"), turnInput.attemptId, 2],
        ]);
        assert.deepEqual(
          harness.terminalEvents().map((event) => [event.providerTurnId, event.status]),
          [[yield* providerTurnId("notice-turn-2"), "completed"]],
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });

  describe("the Stop of one subagent", () => {
    const testLayer = Layer.mergeAll(
      IdAllocator.layer,
      McpProviderSessions.layer,
      NodeServices.layer,
    );
    const spawned = (name: string, by: string) =>
      notification(`${by} starts ${name}`, "item/completed", {
        item: {
          type: "subAgentActivity",
          id: `${name}-call`,
          kind: "started",
          agentThreadId: `${name}-thread`,
          agentPath: `/root/${name}`,
        },
        threadId: `${by}-thread`,
        turnId: `${by}-turn`,
        completedAtMs: 1782622441000,
      });
    const turn = (name: string, status: "inProgress" | "completed" | "interrupted") =>
      notification(
        `${name} ${status}`,
        status === "inProgress" ? "turn/started" : "turn/completed",
        {
          threadId: `${name}-thread`,
          turn: {
            ...makeCodexReplayTurn({ id: `${name}-turn`, status }),
            // Codex names the first turn of a chain of work, not the one that started this one.
            rootTurnId: "parent-turn",
          },
        },
      );
    const interrupted = (id: number, name: string, turnId = `${name}-turn`) =>
      request(id, "turn/interrupt", { threadId: `${name}-thread`, turnId }, {});
    /** The reply that started the audit learns how it ended, in the turn it is working in. */
    const told = (id: number) =>
      request(
        id,
        "turn/start",
        {
          threadId: "parent-thread",
          input: [],
          toolOutput: {
            name: "agent_stopped",
            namespace: "nodex",
            output:
              "The user stopped your agent /root/audit and whatever it had started. Go on without its result, and do not start that work again unless the user asks for it.",
            retain: true,
          },
        },
        { turn: makeCodexReplayTurn({ id: "parent-turn", status: "inProgress" }) },
      );

    /** A reply whose subagents did what `entries` tell; `stop` ends one of them by its name. */
    const delegate = (
      scenario: string,
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
    ) =>
      Effect.gen(function* () {
        const requests: Array<string> = [];
        const prompt = "Audit the package.";
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: [
              ...codexReplayPreamble({
                nativeThreadId: "parent-thread",
                nativeTurnId: "parent-turn",
                prompt,
              }),
              ...entries,
            ],
          }),
          undefined,
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`${scenario}-attempt`),
            text: prompt,
          }),
        );
        const nativeTaskId = (name: string) => `${name}-call:${name}-thread`;
        const statusOf = (name: string) =>
          harness
            .subagentUpdates()
            .findLast(({ subagent }) => subagent.nativeTaskRef?.nativeId === nativeTaskId(name))
            ?.subagent.status;
        const stop = (name: string) =>
          harness.runtime.stopSubagent!({
            providerThread: harness.providerThread,
            nativeTaskId: nativeTaskId(name),
          }).pipe(
            Effect.flatMap((stopped) =>
              stopped.type === "ended" ? Effect.all(stopped.output) : Effect.succeed([]),
            ),
            Effect.map((reads) =>
              reads.flatMap(({ events }) =>
                events.flatMap((event) =>
                  event.type === "subagent.updated"
                    ? [event.subagent.status]
                    : event.type === "turn_item.updated"
                      ? [event.turnItem.status]
                      : [],
                ),
              ),
            ),
          );
        return { harness, requests, statusOf, stop };
      });

    it.effect("ends it with all it started, and tells the reply that may be waiting for it", () =>
      Effect.gen(function* () {
        const command = {
          type: "commandExecution",
          id: "audit-command",
          command: "sleep 600",
          cwd: "/workspace",
          processId: "4242",
          source: "unifiedExecStartup",
          status: "inProgress",
          commandActions: [],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        };
        const { harness, statusOf, stop } = yield* delegate("stop-working-subagent", [
          spawned("audit", "parent"),
          turn("audit", "inProgress"),
          spawned("review", "audit"),
          turn("review", "inProgress"),
          notification("audit runs a command", "item/started", {
            item: command,
            threadId: "audit-thread",
            turnId: "audit-turn",
            startedAtMs: 1782622441500,
          }),
          ...interrupted(4, "audit"),
          ...interrupted(5, "review"),
          ...request(
            6,
            "thread/backgroundTerminals/terminate",
            { threadId: "audit-thread", processId: "4242" },
            { terminated: true },
          ),
          turn("audit", "interrupted"),
          turn("review", "interrupted"),
          ...told(7),
          turn("parent", "completed"),
        ]);
        const commandStatus = () =>
          harness.events.findLast(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === command.id,
          );
        yield* awaitUntil(() => commandStatus() !== undefined, "the command of the subagent");

        assert.deepEqual(yield* stop("audit"), ["interrupted", "interrupted"]);
        assert.deepEqual([statusOf("audit"), statusOf("review")], ["interrupted", "interrupted"]);
        const ended = commandStatus();
        assert.equal(
          ended?.type === "turn_item.updated" ? ended.turnItem.status : undefined,
          "interrupted",
        );
        // The reply goes on with what it was told, and ends by itself.
        yield* harness.firstTerminal;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["completed"],
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("ends one whose turn Codex has yet to announce", () =>
      Effect.gen(function* () {
        const { harness, statusOf, stop } = yield* delegate("stop-starting-subagent", [
          spawned("audit", "parent"),
          // Without a turn's id, Codex ends whatever the conversation is about to do.
          ...interrupted(4, "audit", ""),
          ...told(5),
          turn("parent", "completed"),
        ]);
        yield* awaitUntil(() => statusOf("audit") !== undefined, "the subagent");

        assert.deepEqual(yield* stop("audit"), ["interrupted", "interrupted"]);
        yield* harness.firstTerminal;
        assert.equal(statusOf("audit"), "interrupted");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("starts nothing to tell of it once the reply is over", () =>
      Effect.gen(function* () {
        const { harness, requests, statusOf, stop } = yield* delegate("stop-outliving-subagent", [
          spawned("audit", "parent"),
          turn("audit", "inProgress"),
          turn("parent", "completed"),
          ...interrupted(4, "audit"),
          turn("audit", "interrupted"),
        ]);
        yield* harness.firstTerminal;
        assert.equal(statusOf("audit"), "running");

        assert.deepEqual(yield* stop("audit"), ["interrupted", "interrupted"]);
        assert.equal(statusOf("audit"), "interrupted");
        yield* TestClock.adjust("1 second");
        assert.lengthOf(
          requests.filter((method) => method === "turn/start"),
          1,
        );
        // Nothing runs here of one that this session never took up.
        assert.deepEqual(yield* stop("unknown"), []);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });
});
