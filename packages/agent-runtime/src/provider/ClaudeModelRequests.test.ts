import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { readProviderReplayTranscript } from "@nodex/provider-testing/replayTranscript";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { ClaudeModelRequests, type ClaudeModelRequest } from "./ClaudeModelRequests.ts";

const at = (ms: number) => DateTime.makeUnsafe(ms);
const message = (value: unknown) => value as SDKMessage;

const start = (id: string, options: { readonly waitedMs?: number; readonly input?: number } = {}) =>
  message({
    type: "stream_event",
    parent_tool_use_id: null,
    ttft_ms: options.waitedMs,
    event: {
      type: "message_start",
      message: { id, model: "claude-test", usage: { input_tokens: options.input ?? 10 } },
    },
  });
const end = (output: number) =>
  message({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "message_delta", usage: { input_tokens: 10, output_tokens: output } },
  });
const whole = (id: string, parent: string | null, output = 1) =>
  message({
    type: "assistant",
    parent_tool_use_id: parent,
    message: { id, model: "claude-test", usage: { input_tokens: 100, output_tokens: output } },
  });
const result = (uuid: string, inputTokens: number, outputTokens: number) =>
  message({
    type: "result",
    uuid,
    modelUsage: {
      "claude-test[1m]": {
        inputTokens,
        outputTokens,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    },
  });

const tokensOf = ({ request: { tokens } }: ClaudeModelRequest) =>
  tokens.uncachedInput + tokens.cachedInput + tokens.cacheCreation + tokens.output;
const sum = (requests: readonly ClaudeModelRequest[]) =>
  requests.reduce((total, request) => total + tokensOf(request), 0);

describe("ClaudeModelRequests", () => {
  // Their turns can handle messages in another order, and some messages reach no turn at all.
  it.effect.each([
    "claude_background_subagent_lifecycle",
    "claude_background_wake_before_queued_prompt",
    "claude_nested_background_subagent_wake",
    "web_search",
  ])("adds up to what Claude was billed for in %s", (fixture) =>
    Effect.gen(function* () {
      const transcript = yield* readProviderReplayTranscript(
        new URL(
          `../orchestration-v2/testkit/fixtures/${fixture}/claude_transcript.ndjson`,
          import.meta.url,
        ),
      );
      const messages = transcript.entries.flatMap((entry) =>
        entry.type === "emit_inbound" ? [message(entry.frame)] : [],
      );
      const requests = new ClaudeModelRequests({ resumed: false });
      for (const [index, item] of messages.entries()) requests.observe(item, at(index));
      const results = messages.filter((item): item is SDKResultMessage => item.type === "result");
      const taken = [...results]
        .reverse()
        .concat(messages as SDKResultMessage[])
        .flatMap((item) => requests.take(item).requests);
      const billed = Object.values(results.at(-1)!.modelUsage).reduce(
        (total, usage) =>
          total +
          usage.inputTokens +
          usage.cacheReadInputTokens +
          usage.cacheCreationInputTokens +
          usage.outputTokens,
        0,
      );
      assert.equal(sum(taken), billed);
      assert.isTrue(taken.every(({ request }) => request.complete));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("times a streamed response from its request to its last output", () => {
    const requests = new ClaudeModelRequests({ resumed: false });
    requests.observe(start("one", { waitedMs: 400 }), at(1_000));
    const last = end(7);
    requests.observe(last, at(3_000));
    const [found] = requests.take(last).requests;
    assert.deepEqual(found?.request.timing, { startedAt: at(600), firstOutputAt: at(1_000) });
    assert.deepEqual(found?.request.completedAt, at(3_000));
    assert.equal(found?.request.tokens.output, 7);
    // A process can be asked again about a message that its turn held back.
    assert.deepEqual(requests.take(last).requests, []);
  });

  it("gives a subagent the output its messages left out", () => {
    const requests = new ClaudeModelRequests({ resumed: false });
    const reply = whole("child", "tool-1");
    const done = result("result-1", 100, 50);
    requests.observe(reply, at(1));
    const [child] = requests.take(reply).requests;
    assert.isFalse(child!.request.complete);
    requests.observe(done, at(2));
    const news = requests.take(done);
    assert.deepEqual(
      news.requests.map((item) => [item.parentToolUseId, item.request.kind, tokensOf(item)]),
      [["tool-1", "remainder", 49]],
    );
    assert.deepEqual(news.completed, [child!]);
    assert.isTrue(child!.request.complete);
  });

  it("leaves a resumed session's earlier totals out, and says what stays unknown", () => {
    const requests = new ClaudeModelRequests({ resumed: true });
    const reply = whole("child", "tool-1");
    const messages = [reply, result("result-1", 90_100, 9_050), start("two"), end(20)];
    const settled = result("result-2", 90_115, 9_071);
    for (const [index, item] of [...messages, settled].entries()) requests.observe(item, at(index));
    const taken = messages.flatMap((item) => requests.take(item).requests);
    assert.deepEqual(
      taken.map((item) => [item.request.key, tokensOf(item), item.request.complete]),
      [
        ["child", 101, false],
        ["two", 30, true],
      ],
    );
    assert.equal(sum(requests.take(settled).requests), 6);
  });
});
