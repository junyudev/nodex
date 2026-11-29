import { describe, expect, it } from "vite-plus/test";
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import { makeAssistantStreamingFilter, splitBufferedAssistantText } from "./assistantStreaming.ts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

const message = (text: string, streaming = true): ProviderAdapter.ProviderAdapterV2Event => ({
  type: "message.updated",
  driver: ProviderDriverKind.make("codex"),
  message: {
    id: MessageId.make("message"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    createdBy: "agent",
    creationSource: "provider",
    updatedAt: DateTime.makeUnsafe("2026-09-14T00:00:00Z"),
    role: "assistant",
    text,
    attachments: [],
    createdAt: DateTime.makeUnsafe("2026-09-14T00:00:00Z"),
    streaming,
  },
});

const turnItem = (
  text: string,
  streaming = true,
  type: "assistant_message" | "reasoning" = "assistant_message",
): ProviderAdapter.ProviderAdapterV2Event => ({
  type: "turn_item.updated",
  driver: ProviderDriverKind.make("codex"),
  turnItem: {
    id: TurnItemId.make("item"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: streaming ? "running" : "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-14T00:00:00Z"),
    ...(type === "assistant_message" ? { type, messageId: MessageId.make("message") } : { type }),
    text,
    streaming,
  },
});

describe("V2 assistant streaming", () => {
  it("delivers completed paragraphs, coalesces rapid updates, and flushes final text", () => {
    const filter = makeAssistantStreamingFilter("paragraph");
    expect(filter.accept(message("First"), 0)).toBeNull();
    expect(filter.accept(message("First\n\nSec"), 10)).toMatchObject({
      message: { text: "First\n\n" },
    });
    expect(filter.accept(message("First\n\nSecond\n\nThi"), 100)).toBeNull();
    expect(filter.accept(message("First\n\nSecond\n\nThird"), 410)).toMatchObject({
      message: { text: "First\n\nSecond\n\n" },
    });
    const final = message("First\n\nSecond\n\nThird", false);
    expect(filter.accept(final, 420)).toBe(final);
  });
  it("lands a paragraph held inside a window when the window ends, without another update", () => {
    const filter = makeAssistantStreamingFilter("paragraph");
    expect(filter.accept(message("First\n\n"), 0)).toMatchObject({
      message: { text: "First\n\n" },
    });
    expect(filter.accept(message("First\n\nSecond\n\n"), 100)).toBeNull();
    expect(filter.takeDue(399)).toEqual([]);
    expect(filter.takeDue(400)).toMatchObject([{ message: { text: "First\n\nSecond\n\n" } }]);
    expect(filter.takeDue(1_000)).toEqual([]);
    // The final text supersedes anything still held.
    expect(filter.accept(message("First\n\nSecond\n\nThird\n\n"), 500)).toBeNull();
    const final = message("First\n\nSecond\n\nThird", false);
    expect(filter.accept(final, 510)).toBe(final);
    expect(filter.takeDue(2_000)).toEqual([]);
  });
  it("keeps code fences intact", () => {
    expect(splitBufferedAssistantText("Intro\n\n```ts\nx()\n\n")).toEqual({
      ready: "Intro\n\n",
      rest: "```ts\nx()\n\n",
    });
    expect(splitBufferedAssistantText("```ts\nx()\n```\nrest")).toEqual({
      ready: "```ts\nx()\n```\n",
      rest: "rest",
    });
  });
  it("holds streaming text until the full response completes", () => {
    const running = message("partial");
    const final = message("complete", false);
    const buffered = makeAssistantStreamingFilter("turn");
    expect(buffered.accept(running, 0)).toBeNull();
    expect(buffered.accept(message("First\n\nSecond\n\n"), 500)).toBeNull();
    expect(buffered.accept(final, 501)).toBe(final);
  });

  it.each(["assistant_message", "reasoning"] as const)(
    "buffers %s at paragraph boundaries and flushes the final item",
    (type) => {
      const item = (text: string, streaming = true) => turnItem(text, streaming, type);
      const filter = makeAssistantStreamingFilter("paragraph");
      expect(filter.accept(item("First"), 0)).toBeNull();
      expect(filter.accept(item("First\n\nSec"), 10)).toMatchObject({
        turnItem: { text: "First\n\n", streaming: true, type },
      });
      expect(filter.accept(item("First\n\nSecond\n\nThi"), 100)).toBeNull();
      expect(filter.accept(item("First\n\nSecond\n\nThi"), 410)).toMatchObject({
        turnItem: { text: "First\n\nSecond\n\n", streaming: true },
      });
      const final = item("First\n\nSecond\n\nThird", false);
      expect(filter.accept(final, 420)).toBe(final);

      const buffered = makeAssistantStreamingFilter("turn");
      expect(buffered.accept(item("First\n\nSecond"), 0)).toBeNull();
      expect(buffered.accept(final, 1)).toBe(final);
    },
  );

  it.each(["turn", "paragraph"] as const)(
    "suppresses running assistant nodes in %s mode while delivering tool and completed nodes",
    (mode) => {
      const filter = makeAssistantStreamingFilter(mode);
      const running: Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "node.updated" }> = {
        type: "node.updated",
        driver: ProviderDriverKind.make("codex"),
        node: {
          id: NodeId.make("node"),
          threadId: ThreadId.make("thread"),
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make("root"),
          kind: "assistant_message",
          status: "running",
          countsForRun: false,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: null,
          completedAt: null,
        },
      };
      expect(filter.accept(running, 0)).toBeNull();
      const completed = { ...running, node: { ...running.node, status: "completed" as const } };
      expect(filter.accept(completed, 1)).toBe(completed);
      const tool = { ...running, node: { ...running.node, kind: "tool_call" as const } };
      expect(filter.accept(tool, 2)).toBe(tool);
    },
  );
});

it("holds a streamed section heading until its content has a boundary", () => {
  expect(splitBufferedAssistantText("Intro\n\n## Results\n\n")).toEqual({
    ready: "Intro\n\n",
    rest: "## Results\n\n",
  });
  expect(splitBufferedAssistantText("**Results**\n\nBody\n\nNext")).toEqual({
    ready: "**Results**\n\nBody\n\n",
    rest: "Next",
  });
});

it("continues a native suffix through a split list marker and clears the base after a rewrite", () => {
  const filter = makeAssistantStreamingFilter("paragraph");
  const offered = (text: string, offset: number, suffix: string) => ({
    ...turnItem(text, true, "reasoning"),
    textAppend: { offset, text: suffix },
  });
  const first = "1. First\n";
  expect(filter.accept(offered(first, 0, first), 0)).toBeNull();
  expect(filter.accept(offered(first + "2. ", first.length, "2. "), 1)).toBeNull();
  expect(filter.accept(offered(first + "2. Next", first.length + 3, "Next"), 2)).toMatchObject({
    turnItem: { text: first },
  });
  const second = first + "2. Next\n\n";
  expect(filter.accept(offered(second, first.length + 7, "\n\n"), 500)).toMatchObject({
    textAppend: { offset: first.length, text: "2. Next\n\n" },
    turnItem: { text: second },
  });
  const rewritten = filter.accept(
    turnItem("Rewritten and still incomplete", true, "reasoning"),
    1_000,
  );
  expect(rewritten).toMatchObject({ turnItem: { text: "" } });
  expect(rewritten).not.toHaveProperty("textAppend");
  expect(
    filter.accept(turnItem("Rewritten and still incomplete\n\n", true, "reasoning"), 1_500),
  ).toMatchObject({
    textAppend: { offset: 0, text: "Rewritten and still incomplete\n\n" },
  });
});
