import { describe, expect, it } from "vitest";
import { createAgentRuntimeFrameDecoder } from "./agent-runtime-framing";
import { decodeAgentRuntimeTransportFrame } from "./AgentRuntimeProcess";

const encode = (value: string) => new TextEncoder().encode(value);

describe("Agent Runtime frame decoding", () => {
  it("preserves UTF-8 and frame identity across arbitrary byte boundaries", () => {
    const wireBytes: number[] = [];
    const decoder = createAgentRuntimeFrameDecoder(128, (_, bytes) => wireBytes.push(bytes));
    const bytes = encode('{"id":"1","text":"委派完成"}\n{"id":"2"}\n');
    const frames: unknown[] = [];
    for (const byte of bytes) frames.push(...decoder.push(new Uint8Array([byte])));
    expect(frames).toEqual([{ id: "1", text: "委派完成" }, { id: "2" }]);
    // Work counters see each frame's exact wire size, multi-byte text and line feed included.
    expect(wireBytes).toEqual([
      encode('{"id":"1","text":"委派完成"}\n').byteLength,
      encode('{"id":"2"}\n').byteLength,
    ]);
    expect(() => decoder.finish()).not.toThrow();
  });

  it("accepts a whole UTF-8 payload whose newline arrives separately", () => {
    const wireBytes: number[] = [];
    const decoder = createAgentRuntimeFrameDecoder(32, (_, bytes) => wireBytes.push(bytes));
    const payload = encode('{"output":"界"}');
    expect(decoder.push(payload)).toEqual([]);
    expect(decoder.push(encode("\n"))).toEqual([{ output: "界" }]);
    expect(wireBytes).toEqual([payload.byteLength + 1]);
    expect(() => decoder.finish()).not.toThrow();
  });

  it("rejects an over-budget frame before a producer supplies its newline", () => {
    const decoder = createAgentRuntimeFrameDecoder(12);
    decoder.push(encode('{"text":"'));
    expect(() => decoder.push(encode("12345"))).toThrow("transport budget");
  });

  it("rejects a truncated final reply instead of silently losing it", () => {
    const decoder = createAgentRuntimeFrameDecoder(128);
    decoder.push(encode('{"id":"unfinished"}'));
    expect(() => decoder.finish()).toThrow("incomplete frame");
  });

  it("applies its budget per frame while decoding multiple replies in one chunk", () => {
    const decoder = createAgentRuntimeFrameDecoder(10);
    expect(decoder.push(encode('{"id":1}\n{"id":2}\n'))).toEqual([{ id: 1 }, { id: 2 }]);
    expect(() => decoder.push(encode("invalid\n"))).toThrow();
  });
});

describe("Agent Runtime transport frame admission", () => {
  it("preserves credential preparation across the host bridge", () => {
    const frame = {
      type: "host.request",
      id: "prepare",
      operation: "thread.prepare",
      forMcp: true,
      identity: {
        runtimeId: "runtime",
        runtimeGeneration: "generation",
        threadId: "thread",
        providerInstanceId: "codex",
        nativeDriver: "codex",
      },
      cwd: null,
    };
    expect(decodeAgentRuntimeTransportFrame(frame)).toEqual({ success: true, data: frame });
  });

  it("routes replies, notifications and startup failures by their wire shape", () => {
    const notifications = [
      { type: "event.error", subscriptionId: "obs", message: "reset" },
      { type: "runtime-home-busy", pid: null, startedAt: null },
    ];
    for (const frame of notifications)
      expect(decodeAgentRuntimeTransportFrame(frame)).toEqual({ success: true, data: frame });
    const reply = { id: "reply", success: true, output: { count: 1 } };
    expect(decodeAgentRuntimeTransportFrame(reply)).toEqual({ success: true, data: reply });
    expect(decodeAgentRuntimeTransportFrame({ ...reply, type: "unknown-frame" }).success).toBe(
      false,
    );
    expect(decodeAgentRuntimeTransportFrame({ ...notifications[0], message: 1 }).success).toBe(
      false,
    );
  });
});
