import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ClaudeSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
} from "@nodex/runtime-contracts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  type AnthropicRequest,
  startScriptedAnthropicServer,
} from "../../../../../scripts/scenarios/runtime/scripted-anthropic-server.ts";
import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";

// The pinned Claude Code release behind the Agent SDK, against a scripted Messages server:
// no credentials and no model calls. Notices must reach the model as non-user input, both
// inside a running turn and as the turn they open, and settle every delivery receipt.
const PROMPT = "Run the slow shell command.";
const MID_NOTICE = "Delegated task finished: the build passed.";
const IDLE_NOTICE = "Chat Wait ended: the pull request checks passed.";
const NON_USER = "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]";
const SLEEP_TOOL = "toolu_notice_sleep";

const respond = (request: AnthropicRequest) => {
  const last = JSON.stringify(request.messages.at(-1) ?? null);
  if (last.includes(IDLE_NOTICE)) return { type: "text" as const, text: "Checks passed." };
  if (last.includes(SLEEP_TOOL)) return { type: "text" as const, text: "Build passed." };
  if (last.includes(PROMPT))
    return {
      type: "tool_use" as const,
      id: SLEEP_TOOL,
      name: "Bash",
      input: { command: "sleep 5", description: "Wait for the build" },
    };
  return { type: "text" as const, text: "Side request." };
};

const MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [],
};

it.live("Claude Code receives notices as non-user input and settles their receipts", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "nodex-claude-notice-" });
    const cwd = path.join(root, "project");
    const attachmentsDir = path.join(root, "attachments");
    yield* fileSystem.makeDirectory(cwd, { recursive: true });
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    const endpoint = yield* Effect.acquireRelease(
      Effect.promise(() => startScriptedAnthropicServer(respond)),
      (endpoint) => Effect.promise(endpoint.close),
    );
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      // Isolated without a Profile Component: the SDK runs the Claude Code release it pins.
      settings: Schema.decodeSync(ClaudeSettings)({ isolated: true }),
      resolveSettings: async () => ({ effective: {}, sources: [], provenance: {} }),
      environment: {
        ...endpoint.environment,
        PATH: process.env.PATH,
        HOME: root,
        USERPROFILE: root,
        CLAUDE_CONFIG_DIR: path.join(root, ".claude"),
      },
      attachmentsDir,
      fileSystem,
      path,
      crypto: yield* Crypto.Crypto,
      idAllocator,
      queryRunner: yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner,
    });
    const threadId = ThreadId.make("thread-claude-notices");
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd,
    });
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("provider-session-claude-notices"),
      modelSelection: MODEL_SELECTION,
      runtimePolicy,
    });
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection: MODEL_SELECTION,
      runtimePolicy,
    });
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    yield* runtime.events.pipe(
      Stream.runForEach((event) => Queue.offer(events, event)),
      Effect.forkScoped,
    );
    const nextEvent = <A extends ProviderAdapter.ProviderAdapterV2Event>(
      matches: (event: ProviderAdapter.ProviderAdapterV2Event) => event is A,
    ) =>
      Effect.gen(function* () {
        for (;;) {
          const event = yield* Queue.take(events);
          if (matches(event)) return event;
        }
      });
    const terminal = (runOrdinal: number) =>
      nextEvent(
        (
          event,
        ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
          event.type === "turn.terminal" && event.runOrdinal === runOrdinal,
      );
    const now = yield* DateTime.now;
    const turnInput = (input: {
      readonly attempt: string;
      readonly ordinal: number;
      readonly message: ProviderAdapter.ProviderAdapterV2TurnMessage;
      readonly providerThread: OrchestrationV2ProviderThread;
    }): ProviderAdapter.ProviderAdapterV2TurnInput => ({
      appThread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-claude-notices"),
        title: "Claude notices",
        providerInstanceId: MODEL_SELECTION.instanceId,
        modelSelection: MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: input.providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make(`run-${input.attempt}`),
      runOrdinal: input.ordinal,
      providerTurnOrdinal: input.ordinal,
      nativeThreadHasTurns: input.ordinal > 1,
      attemptId: RunAttemptId.make(input.attempt),
      rootNodeId: NodeId.make(`node-${input.attempt}`),
      providerThread: input.providerThread,
      message: input.message,
      modelSelection: MODEL_SELECTION,
      runtimePolicy,
    });
    const requestsNaming = (text: string) =>
      endpoint.requests.filter((request) => JSON.stringify(request.messages).includes(text));

    // A notice that arrives while a tool runs joins the turn at its next boundary.
    const first = turnInput({
      attempt: "notice-person",
      ordinal: 1,
      providerThread,
      message: {
        messageId: MessageId.make("message-notice-person"),
        createdBy: "user",
        creationSource: "web",
        text: PROMPT,
        attachments: [],
      },
    });
    yield* runtime.startTurn(first);
    yield* nextEvent(
      (event): event is ProviderAdapter.ProviderAdapterV2Event =>
        event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === SLEEP_TOOL,
    );
    const noticeId = MessageId.make("message-mid-notice");
    yield* runtime.steerTurn({
      delivery: "boundary",
      threadId,
      runId: first.runId,
      providerThread,
      providerTurnId: idAllocator.derive.providerTurn({
        driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
        nativeTurnId: `turn:${first.attemptId}`,
      }),
      message: {
        messageId: noticeId,
        createdBy: "agent",
        creationSource: "server",
        text: MID_NOTICE,
        attachments: [],
        notice: { source: "delegated_task" },
      },
    });
    const accepted = yield* nextEvent(
      (
        event,
      ): event is Extract<
        ProviderAdapter.ProviderAdapterV2Event,
        { type: "message.delivery.updated" }
      > => event.type === "message.delivery.updated" && event.messageId === noticeId,
    );
    assert.equal(accepted.delivery, "accepted");
    assert.equal((yield* terminal(first.runOrdinal)).status, "completed");
    const [joined] = requestsNaming(MID_NOTICE);
    const joinedText = JSON.stringify(joined?.messages.at(-1));
    assert.include(joinedText, SLEEP_TOOL, "the notice joins the tool result's boundary");
    assert.include(joinedText, `${NON_USER}\\n${MID_NOTICE}`);
    assert.notInclude(joinedText, "The user sent a new message");
    // Claude names no notice it folds into a turn on that turn's result.
    assert.isFalse(yield* runtime.hasPendingBackgroundWork!);

    // A notice for an idle chat opens a turn of its own.
    const second = turnInput({
      attempt: "notice-idle",
      ordinal: 2,
      providerThread,
      message: {
        messageId: MessageId.make("message-idle-notice"),
        createdBy: "agent",
        creationSource: "server",
        text: IDLE_NOTICE,
        attachments: [],
        notice: { source: "wait" },
      },
    });
    yield* runtime.startTurn(second);
    assert.equal((yield* terminal(second.runOrdinal)).status, "completed");
    const [opened] = requestsNaming(IDLE_NOTICE);
    assert.include(JSON.stringify(opened?.messages.at(-1)), `${NON_USER}\\n${IDLE_NOTICE}`);
    assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
    assert.deepEqual(endpoint.errors, []);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        McpProviderSessions.layer,
        ClaudeAdapterV2.layerQueryRunner.pipe(
          Layer.provide(
            Layer.succeed(
              ProviderEventLoggers.ProviderEventLoggers,
              ProviderEventLoggers.NoOpProviderEventLoggers,
            ),
          ),
        ),
      ),
    ),
    Effect.provide(NodeServices.layer),
  ),
);
