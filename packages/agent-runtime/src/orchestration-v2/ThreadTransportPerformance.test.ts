import {
  EventId,
  MessageId,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadHistoryPage,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import { describe, expect, it } from "@effect/vitest";

import { encodeJsonLine } from "../nodex/JsonLines.ts";
import {
  buildBoundedThreadStreamSnapshot,
  encodeBoundedThreadStreamSnapshot,
} from "./ThreadStream.ts";
import {
  buildBoundedThreadProjection,
  isThreadHistoryUserTurn,
  OLDER_THREAD_USER_TURN_LIMIT,
  selectHistoryPageFromCursor,
  THREAD_HISTORY_PAGE_POLICY,
} from "./threadHistoryPaging.ts";
import {
  MAX_TIMELINE_TEXT_BYTES,
  projectDomainEventForWire,
  projectTurnItemForWire,
} from "./WireProjection.ts";

const SNAPSHOT_SEQUENCE = 600;
const ROW_COUNT = 600;
const OUTPUT_BYTES_PER_ROW = 8_192;
const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread-perf");
const PROVIDER_INSTANCE_ID = ProviderInstanceId.make("codex");

// Recorded before bounded WebSocket fallback at 91b193653ec. Keep this number
// here so later transport changes retain a direct, reproducible comparison.
const HISTORICAL_FULL_SNAPSHOT_APPLICATION_BYTES = 10_375_079;
// Contract encoding plus the Effect RPC Chunk envelope adds 42 bytes to both
// snapshot variants. WebSocket framing and compression are intentionally out
// of scope for this deterministic pre-compression measurement.
const FULL_SNAPSHOT_RPC_JSON_BYTES = 10_375_121;
// The stable history cursor includes the captured source ordinal.
const PRE_OMISSION_BOUNDED_SNAPSHOT_RPC_JSON_BYTES = 1_038_659;
// A fallback without user-Turn boundaries now admits up to 500 items.
const MAX_PROJECTED_BOUNDED_SNAPSHOT_RPC_JSON_BYTES = 524_288;
const PRE_OMISSION_COMMAND_EVENT_RPC_JSON_BYTES = 8_790;
// The first payload-omitting projection measured 586 bytes.
const MAX_PROJECTED_COMMAND_EVENT_RPC_JSON_BYTES = 1_024;

const encodeThreadStreamItem = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribeThread.output),
);

function encodedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function encodedThreadStreamChunkBytes(value: OrchestrationV2ThreadStreamItem): number {
  const response = {
    _tag: "Chunk",
    requestId: 0,
    values: [encodeThreadStreamItem(value)],
  } satisfies RpcMessage.ResponseChunkEncoded;
  return encodedBytes(response);
}

function makeCommandItem(index: number): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(`item-${index}`),
    type: "command_execution",
    threadId: THREAD_ID,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: index + 1,
    status: "completed",
    title: `Command ${index}`,
    input: `cmd-${index}`,
    output: "x".repeat(OUTPUT_BYTES_PER_ROW),
    exitCode: 0,
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
  };
}

function localRows(items: ReadonlyArray<OrchestrationV2TurnItem>) {
  return items.map((item, position): OrchestrationV2ProjectedTurnItem => ({
    position,
    visibility: "local",
    sourceThreadId: THREAD_ID,
    sourceItemId: item.id,
    item,
  }));
}

function makeProjection(
  visibleTurnItems = localRows(
    Array.from({ length: ROW_COUNT }, (_, index) => makeCommandItem(index)),
  ),
  messages: OrchestrationV2ConversationMessage[] = [],
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: THREAD_ID,
      projectId: ProjectId.make("project-perf"),
      title: "Thread",
      providerInstanceId: PROVIDER_INSTANCE_ID,
      modelSelection: { instanceId: PROVIDER_INSTANCE_ID, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: THREAD_ID,
      },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages,
    plans: [],
    turnItems: visibleTurnItems.map((row) => row.item),
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: NOW,
  };
}

function makeTurnItemEvent(item: OrchestrationV2TurnItem): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event-${item.id}`),
    type: "turn-item.updated",
    threadId: THREAD_ID,
    occurredAt: NOW,
    payload: item,
  };
}

describe("thread transport payload budget", () => {
  it("records full, bounded, and payload-omitting snapshot improvements", () => {
    const projection = makeProjection();
    const historicalFullSnapshot: OrchestrationV2ThreadStreamItem = {
      kind: "snapshot",
      snapshotSequence: SNAPSHOT_SEQUENCE,
      projection,
    };
    const preOmissionBounded = buildBoundedThreadProjection({
      projection,
      snapshotSequence: SNAPSHOT_SEQUENCE,
    });
    const preOmissionBoundedSnapshot: OrchestrationV2ThreadStreamItem = {
      kind: "snapshot",
      snapshotSequence: SNAPSHOT_SEQUENCE,
      projection: preOmissionBounded.projection,
      historyCursor: preOmissionBounded.historyCursor,
      hasMoreHistory: preOmissionBounded.hasMoreHistory,
      latestLocalTurnOrdinal: preOmissionBounded.latestLocalTurnOrdinal,
      payloadBudgetExceeded: false,
    };
    const projectedBoundedSnapshot = buildBoundedThreadStreamSnapshot({
      projection,
      snapshotSequence: SNAPSHOT_SEQUENCE,
    });

    const historicalApplicationBytes = encodedBytes(historicalFullSnapshot);
    const fullRpcJsonBytes = encodedThreadStreamChunkBytes(historicalFullSnapshot);
    const preOmissionBoundedRpcJsonBytes = encodedThreadStreamChunkBytes(
      preOmissionBoundedSnapshot,
    );
    const projectedBoundedRpcJsonBytes = encodedThreadStreamChunkBytes(projectedBoundedSnapshot);

    expect(historicalApplicationBytes).toBe(HISTORICAL_FULL_SNAPSHOT_APPLICATION_BYTES);
    expect(fullRpcJsonBytes).toBe(FULL_SNAPSHOT_RPC_JSON_BYTES);
    expect(preOmissionBoundedRpcJsonBytes).toBe(PRE_OMISSION_BOUNDED_SNAPSHOT_RPC_JSON_BYTES);
    expect(projectedBoundedRpcJsonBytes).toBeLessThanOrEqual(
      MAX_PROJECTED_BOUNDED_SNAPSHOT_RPC_JSON_BYTES,
    );
    expect(projectedBoundedRpcJsonBytes / fullRpcJsonBytes).toBeLessThanOrEqual(0.05);
    expect(preOmissionBoundedSnapshot.projection.visibleTurnItems).toHaveLength(60);
    expect(projectedBoundedSnapshot.projection.visibleTurnItems).toHaveLength(500);
    expect(projectedBoundedSnapshot.hasMoreHistory).toBe(true);
    expect(projectedBoundedSnapshot.payloadBudgetExceeded).toBe(false);
  });

  it("omits command output from a live event without changing persisted source data", () => {
    const sourceItem = makeCommandItem(0);
    const sourceEvent = makeTurnItemEvent(sourceItem);
    const projectedEvent = projectDomainEventForWire(sourceEvent);
    const preOmissionStreamItem: OrchestrationV2ThreadStreamItem = {
      kind: "event",
      sequence: 1,
      event: sourceEvent,
    };
    const projectedStreamItem: OrchestrationV2ThreadStreamItem = {
      kind: "event",
      sequence: 1,
      event: projectedEvent,
    };

    const preOmissionRpcJsonBytes = encodedThreadStreamChunkBytes(preOmissionStreamItem);
    const projectedRpcJsonBytes = encodedThreadStreamChunkBytes(projectedStreamItem);

    expect(preOmissionRpcJsonBytes).toBe(PRE_OMISSION_COMMAND_EVENT_RPC_JSON_BYTES);
    expect(projectedRpcJsonBytes).toBeLessThanOrEqual(MAX_PROJECTED_COMMAND_EVENT_RPC_JSON_BYTES);
    expect(projectedRpcJsonBytes / preOmissionRpcJsonBytes).toBeLessThanOrEqual(0.1);
    expect(sourceItem).toHaveProperty("output", "x".repeat(OUTPUT_BYTES_PER_ROW));
    expect(projectedEvent.payload).not.toHaveProperty("output");
  });

  it("omits ordinary dynamic tool output even when it is small", () => {
    const sourceItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item-dynamic"),
      type: "dynamic_tool",
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: "Dynamic tool",
      toolName: "lookup",
      input: { query: "status" },
      output: { content: "small raw result" },
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
    const projectedEvent = projectDomainEventForWire(makeTurnItemEvent(sourceItem));

    expect(sourceItem).toHaveProperty("output", { content: "small raw result" });
    expect(projectedEvent.payload).not.toHaveProperty("output");
  });
});

// Bodies a person reads only by opening their row; none may reach a timeline frame.
const COMMAND_OUTPUT = "COMMAND-OUTPUT-BODY ";
const DIFF_LINE = "DIFF-BODY ";
const TOOL_OUTPUT = "TOOL-OUTPUT-BODY ";

/**
 * A heavy coding chat: every Turn reasons, runs many commands with large output, edits files with
 * large diffs, calls tools, comments as it goes and ends with a long answer.
 */
function representativeTurns(turns: number, firstOrdinal: number) {
  const items: OrchestrationV2TurnItem[] = [];
  const messages: OrchestrationV2ConversationMessage[] = [];
  let ordinal = firstOrdinal;
  const base = (kind: string) => {
    ordinal += 1;
    return {
      id: TurnItemId.make(`item-${ordinal}-${kind}`),
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
  };
  const message = (role: "user" | "assistant", text: string) => {
    const id = MessageId.make(`message-${ordinal + 1}`);
    messages.push({
      id,
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      role,
      text,
      attachments: [],
      streaming: false,
      createdBy: role === "user" ? "user" : "agent",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  };
  const diff = (lines: number) =>
    Array.from({ length: lines }, (_, line) =>
      line % 10 === 0
        ? `@@ -${line},9 +${line},9 @@`
        : `${line % 2 ? "+" : "-"}${DIFF_LINE.repeat(8)}`,
    ).join("\n");
  for (let turn = 0; turn < turns; turn += 1) {
    const prompt = "Make the change and verify it. ".repeat(20);
    items.push({
      ...base("prompt"),
      type: "user_message",
      messageId: message("user", prompt),
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
      text: prompt,
      attachments: [],
    });
    for (let step = 0; step < 48; step += 1) {
      if (step % 12 === 0)
        items.push({
          ...base("reasoning"),
          type: "reasoning",
          text: "Consider. ".repeat(200),
          streaming: false,
        });
      else if (step % 6 === 1)
        items.push({
          ...base("edit"),
          type: "file_change",
          fileName: `src/module-${step}.ts`,
          changes: [0, 1].map((file) => ({
            operation: "modify",
            path: `src/module-${step}-${file}.ts`,
            diff: diff(120),
            additions: 60,
            deletions: 48,
          })),
        });
      else if (step % 3 === 0)
        items.push({
          ...base("tool"),
          type: "dynamic_tool",
          toolName: "mcp__nodex_app__read_session",
          input: { sessionId: `session-${step}` },
          output: { content: [{ type: "text", text: TOOL_OUTPUT.repeat(400) }] },
        });
      else if (step % 11 === 5) {
        const text = "Progress so far. ".repeat(90);
        items.push({
          ...base("commentary"),
          type: "assistant_message",
          responseKind: "commentary",
          messageId: message("assistant", text),
          text,
          streaming: false,
        });
      } else
        items.push({
          ...base("command"),
          type: "command_execution",
          input: `pnpm vitest run src/feature-${step}.test.ts`,
          output: COMMAND_OUTPUT.repeat(1_200),
          exitCode: step % 10 === 0 ? 1 : 0,
        });
    }
    // One answer runs past the timeline's text budget.
    const answer = "The change is complete. ".repeat(turn === turns - 1 ? 8_000 : 300);
    items.push({
      ...base("answer"),
      type: "assistant_message",
      responseKind: "final",
      messageId: message("assistant", answer),
      text: answer,
      streaming: false,
    });
  }
  return { items, messages };
}

describe("representative chat transfer budget", () => {
  it.effect(
    "opens a heavy chat and pages its history within budget, carrying no withheld bodies",
    () =>
      Effect.gen(function* () {
        const older = representativeTurns(OLDER_THREAD_USER_TURN_LIMIT, 0);
        const recent = representativeTurns(
          THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
          older.items.at(-1)!.ordinal,
        );
        const userTurns = (rows: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>) =>
          rows.filter((row) => isThreadHistoryUserTurn(row.item)).length;
        const expectNoBodies = (frame: string) => {
          for (const body of [COMMAND_OUTPUT, DIFF_LINE, TOOL_OUTPUT])
            expect(frame).not.toContain(body);
        };

        // The store reads the newest five user Turns; the snapshot must keep all of them.
        const snapshot = buildBoundedThreadStreamSnapshot({
          snapshotSequence: SNAPSHOT_SEQUENCE,
          projection: makeProjection(localRows(recent.items), recent.messages),
          compactTurnItems: true,
          hasEarlierHistory: true,
          latestLocalTurnOrdinal: recent.items.at(-1)!.ordinal,
        });
        const snapshotFrame = encodeJsonLine({
          id: "open",
          success: true,
          output: yield* encodeBoundedThreadStreamSnapshot(snapshot),
        });
        expect(Buffer.byteLength(snapshotFrame)).toBeLessThanOrEqual(
          THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes,
        );
        expect(snapshot.projection.visibleTurnItems).toHaveLength(recent.items.length);
        expect(snapshot.projection.visibleTurnItems.length).toBeLessThanOrEqual(
          THREAD_HISTORY_PAGE_POLICY.maxItems,
        );
        expect(userTurns(snapshot.projection.visibleTurnItems)).toBe(
          THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
        );
        expectNoBodies(snapshotFrame);
        const answer = snapshot.projection.visibleTurnItems.at(-1)!.item;
        expect(
          answer.type === "assistant_message" ? Buffer.byteLength(answer.text) : 0,
        ).toBeLessThan(MAX_TIMELINE_TEXT_BYTES + 64);
        for (const { item } of snapshot.projection.visibleTurnItems)
          if (item.type === "command_execution" || item.type === "file_change")
            expect(item.outputOmitted).toBe(true);

        // The older page is chosen the way the store chooses it from its SQL window.
        const page = selectHistoryPageFromCursor({
          items: localRows(older.items).map((row) => ({
            ...row,
            item: projectTurnItemForWire(row.item),
          })),
          cursor: snapshot.historyCursor!,
          cursorAlreadyExcluded: true,
          snapshotSequence: SNAPSHOT_SEQUENCE,
          hasEarlierHistory: false,
        });
        const pageFrame = encodeJsonLine({
          id: "page",
          success: true,
          output: Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage))({
            snapshotSequence: SNAPSHOT_SEQUENCE,
            items: page.items,
            nextCursor: page.nextCursor,
            hasMoreHistory: page.hasMoreHistory,
          }),
        });
        expect(Buffer.byteLength(pageFrame)).toBeLessThanOrEqual(
          THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes,
        );
        expect(page.items.length).toBeLessThanOrEqual(THREAD_HISTORY_PAGE_POLICY.maxItems);
        expect(userTurns(page.items)).toBeLessThanOrEqual(OLDER_THREAD_USER_TURN_LIMIT);
        expectNoBodies(pageFrame);
      }),
  );
});
