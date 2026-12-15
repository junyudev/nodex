import { MAX_TOOL_RESULT_AUDIO_BASE64_LENGTH } from "../toolResultAudio.ts";
import {
  MessageId,
  RunId,
  ContextHandoffId,
  ProviderThreadId,
  NodeId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  OrchestrationV2StoredEvent,
} from "@nodex/runtime-contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  projectTurnItemForWire,
  projectTurnItemForDetail,
  projectDomainEventForWire,
  projectStoredEventForWire,
  assertPublicWirePayloadBudget,
} from "./WireProjection.ts";
import { claudeMcpToolCall } from "./Adapters/ClaudeMcpToolCall.ts";
import { stripUnservedToolOutputImageBytes } from "./toolOutputImageBytes.ts";
import { threadShellFromProjection } from "./ProjectionStore.ts";
import { MAX_TOOL_OUTPUT_IMAGES, toolOutputImages } from "@nodex/runtime-shared/toolOutput";

const decodeTurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);
const encodeTurnItemJson = Schema.encodeSync(OrchestrationV2TurnItemJson);
const decodeTurnItemJson = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);

const base = {
  id: TurnItemId.make("tool-1"),
  type: "dynamic_tool" as const,
  threadId: ThreadId.make("thread-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: "MCP tool",
  toolName: "mcp__github__fetch_pr",
  input: { pr: 42 },
  startedAt: DateTime.makeUnsafe("2026-08-13T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
};

describe("orchestration V2 wire projection", () => {
  it("keeps what a content tool's row names while withholding its body", () => {
    const projected = projectTurnItemForWire({
      ...base,
      toolName: "mcp__nodex_app__fetch",
      input: { id: "page-1" },
      output: {
        content: JSON.stringify({
          data: {
            resource: { id: "page-1", type: "page", title: { markdown: "Launch plan" } },
            content: { format: "markdown", markdown: "Private Page body" },
          },
        }),
      },
    });

    expect(projected.type === "dynamic_tool" ? projected.output : null).toEqual({
      data: { resource: { id: "page-1", type: "page", title: { markdown: "Launch plan" } } },
    });
    expect(projected).toMatchObject({ outputOmitted: true });
    expect(JSON.stringify(projected)).not.toContain("Private Page body");
  });

  it("persists exact MCP results while history withholds bodies and detail retains indexed image markers", () => {
    const call = {
      type: "mcpToolCall" as const,
      id: "native-js-call",
      server: "node_repl",
      tool: "js",
      status: "completed" as const,
      arguments: { title: "Inspect page", code: "capture()" },
      result: {
        content: [
          { type: "text", text: "Before" },
          {
            type: "image",
            mimeType: "image/png",
            data: "AQID",
            annotations: { audience: ["user"] },
          },
          { type: "text", text: "After" },
        ],
        structuredContent: { width: 1200 },
        _meta: { "codex/toolSurface": { kind: "browser", browser: "chrome" } },
        extension: { retained: true },
      },
    };
    const persisted = decodeTurnItem({ ...base, mcpToolCall: call });
    expect(decodeTurnItemJson(encodeTurnItemJson(persisted))).toMatchObject({ mcpToolCall: call });
    const history = projectTurnItemForWire(persisted);
    expect(history).toMatchObject({
      outputOmitted: true,
      mcpToolCall: { result: { content: [], _meta: call.result._meta } },
    });
    expect(JSON.stringify(history)).not.toContain("AQID");
    const detail = projectTurnItemForDetail(persisted);
    expect(detail).toMatchObject({
      mcpToolCall: {
        result: {
          content: [
            call.result.content[0],
            { type: "image", mimeType: "image/png", annotations: { audience: ["user"] } },
            call.result.content[2],
          ],
          structuredContent: call.result.structuredContent,
          _meta: call.result._meta,
          extension: call.result.extension,
        },
      },
    });
    expect(JSON.stringify(detail)).not.toContain("AQID");
    expect(persisted).toMatchObject({ mcpToolCall: call });
  });

  it("names a tool's servable result pictures on every read, by id and type, never by bytes", () => {
    const png = "iVBORw0KGgo".repeat(8);
    const persisted = decodeTurnItem({
      ...base,
      mcpToolCall: {
        type: "mcpToolCall" as const,
        id: "native-screenshot",
        server: "browser",
        tool: "screenshot",
        status: "completed" as const,
        arguments: {},
        result: {
          content: [
            { type: "text", text: "Two frames" },
            { type: "image", mimeType: "image/png", data: png },
            // Bytes an earlier pass left out cannot be served, so they are not named.
            { type: "image", mimeType: "image/png", sizeBytes: 2048 },
            { type: "image", mimeType: "image/svg+xml", data: png },
            { type: "inputImage", imageUrl: `data:image/jpeg;base64,${png}` },
          ],
          structuredContent: null,
        },
      },
    });
    const named = [
      { attachmentId: "tool-result:1", mimeType: "image/png" },
      { attachmentId: "tool-result:4", mimeType: "image/jpeg" },
    ];
    const history = projectTurnItemForWire(persisted);
    expect(history).toMatchObject({ outputOmitted: true, resultImages: named });
    expect(JSON.stringify(history)).not.toContain(png);
    expect(decodeTurnItemJson(encodeTurnItemJson(history))).toMatchObject({ resultImages: named });
    expect(projectTurnItemForDetail(persisted)).toMatchObject({ resultImages: named });
    // Stored items never carry the list; a step without pictures names none.
    expect(persisted).not.toHaveProperty("resultImages");
    expect(
      projectTurnItemForWire({ ...base, output: [{ type: "text", text: "No pictures" }] }),
    ).not.toHaveProperty("resultImages");
  });

  it("indexes pictures in a structured tool output with no typed MCP result", () => {
    const item = {
      ...base,
      output: {
        content: [
          { type: "text", text: "Screenshot" },
          { type: "image", mimeType: "image/png", data: "AQID" },
        ],
        structuredContent: { width: 1280 },
      },
    };
    expect(projectTurnItemForWire(item)).toMatchObject({
      outputOmitted: true,
      resultImages: [{ attachmentId: "tool-result:1", mimeType: "image/png" }],
    });
    expect(projectTurnItemForDetail(item)).toMatchObject({
      resultImages: [{ attachmentId: "tool-result:1", mimeType: "image/png" }],
    });
  });

  it("keeps Claude's normalized image positions across persistence and detail projection", () => {
    const image = {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: Buffer.alloc(128, 7).toString("base64"),
      },
    };
    const output = {
      content: [
        { type: "text", text: "Before" },
        image,
        { type: "text", text: "[Image: source: /tmp/session/tool-results/shot.png]" },
        image,
      ],
      _meta: { "codex/toolSurface": { kind: "browserUse", backend: "iab" } },
    };
    const mcpToolCall = claudeMcpToolCall({
      toolName: "mcp__node_repl__js",
      nativeItemId: "claude-use",
      arguments: {},
      output,
      status: "completed",
      startedAtMs: 0,
      updatedAtMs: 250,
    });
    const stored = stripUnservedToolOutputImageBytes(
      decodeTurnItem({ ...base, toolName: "mcp__node_repl__js", output, mcpToolCall }),
    );
    const restored = decodeTurnItemJson(encodeTurnItemJson(stored));
    expect(restored).toMatchObject({
      mcpToolCall: {
        result: {
          content: [
            { type: "text", text: "Before" },
            { type: "image", mimeType: "image/png", data: image.source.data },
            { type: "image", mimeType: "image/png", data: image.source.data },
          ],
          _meta: output._meta,
        },
      },
    });
    expect(projectTurnItemForDetail(restored)).toMatchObject({
      mcpToolCall: {
        result: {
          content: [
            { type: "text", text: "Before" },
            { type: "image", mimeType: "image/png" },
            { type: "image", mimeType: "image/png" },
          ],
          _meta: output._meta,
        },
      },
    });
    expect(JSON.stringify(projectTurnItemForDetail(restored))).not.toContain(image.source.data);
  });

  it("bounds huge MCP results without shifting later image content positions", () => {
    const item = decodeTurnItem({
      ...base,
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-large",
        server: "node_repl",
        tool: "js",
        status: "completed",
        arguments: {},
        result: {
          content: [
            { type: "text", text: "x".repeat(400_000) },
            { type: "image", mimeType: "image/png", data: "AQID" },
          ],
        },
      },
    });
    const detail = projectTurnItemForDetail(item);
    expect(detail).toMatchObject({
      mcpToolCall: {
        result: { content: [{ type: "text" }, { type: "image", mimeType: "image/png" }] },
      },
    });
    expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThan(270_000);
    expect(JSON.stringify(detail)).toContain("output truncated for transport");
  });

  it("withholds MCP audio bytes without spending the detail budget or shifting content", () => {
    const data = "AAAB".repeat(100_000);
    const clip = { type: "audio", mimeType: "audio/x-wav", data };
    const item = decodeTurnItem({
      ...base,
      output: { error: "Tool reported an error", result: [clip] },
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-audio",
        server: "speech",
        tool: "synthesize",
        status: "completed",
        arguments: {},
        result: {
          content: [
            clip,
            { type: "text", text: "Transcript" },
            { type: "audio", mimeType: "audio/unknown", data },
          ],
        },
      },
    });
    expect(projectTurnItemForWire(item)).toMatchObject({
      outputOmitted: true,
      mcpToolCall: { result: { content: [] } },
    });
    const detail = decodeTurnItemJson(encodeTurnItemJson(projectTurnItemForDetail(item)));
    expect(detail).toMatchObject({
      output: {
        error: "Tool reported an error",
        result: [{ type: "audio", mimeType: "audio/x-wav", data: "", attachmentAvailable: true }],
      },
      mcpToolCall: {
        result: {
          content: [
            { type: "audio", mimeType: "audio/x-wav", data: "", attachmentAvailable: true },
            { type: "text", text: "Transcript" },
            { type: "audio", mimeType: "", data: "" },
          ],
        },
      },
    });
    expect(JSON.stringify(detail)).not.toContain(data);
    expect(JSON.stringify(projectTurnItemForWire(item))).not.toContain(data);
    expect(detail).not.toHaveProperty("mcpToolCall.result.content.2.attachmentAvailable");
  });

  it("keeps dynamic audio typed after the text budget and rejects clips above the attachment cap", () => {
    const item = {
      ...base,
      output: {
        content: [
          { type: "inputText", text: "x".repeat(400_000) },
          { type: "inputAudio", audioUrl: `data:audio/mp4;base64,${"AAAB".repeat(100_000)}` },
          {
            type: "inputAudio",
            audioUrl: `data:audio/wav;base64,${"A".repeat(MAX_TOOL_RESULT_AUDIO_BASE64_LENGTH + 4)}`,
          },
        ],
        structuredContent: { complete: true },
      },
    };
    const wire = projectTurnItemForWire(item);
    expect(wire).toMatchObject({ outputOmitted: true });
    expect(wire).not.toHaveProperty("output");
    const detail = projectTurnItemForDetail(item);
    expect(detail).toMatchObject({
      output: {
        content: [
          { type: "text" },
          { type: "inputAudio", audioUrl: "", attachmentAvailable: true },
          { type: "inputAudio", audioUrl: "" },
        ],
        structuredContent: { complete: true },
      },
    });
    expect(detail).not.toHaveProperty("output.content.2.attachmentAvailable");
    expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThan(270_000);
  });

  it("keeps dynamic result image indexes after truncation and preserves remote image URLs", () => {
    const output = [
      { type: "inputText", text: "x".repeat(400_000) },
      { type: "inputImage", imageUrl: "data:image/png;base64,AQID" },
    ];
    expect(projectTurnItemForDetail({ ...base, output })).toMatchObject({
      output: [{ type: "text" }, { type: "inputImage" }],
    });
    const remote = [{ type: "inputImage", imageUrl: "https://example.test/image.png" }];
    expect(projectTurnItemForDetail({ ...base, output: remote })).toMatchObject({ output: remote });
    expect(output[1]).toEqual({ type: "inputImage", imageUrl: "data:image/png;base64,AQID" });
  });

  it("bounds arbitrary protocol metadata without losing required native call identity", () => {
    const item = decodeTurnItem({
      ...base,
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-large-meta",
        server: "node_repl",
        tool: "js",
        status: "completed",
        arguments: {},
        futureExtension: "x".repeat(400_000),
        result: { content: [], futureExtension: "x".repeat(400_000) },
      },
    });
    for (const projected of [projectTurnItemForWire(item), projectTurnItemForDetail(item)]) {
      expect(decodeTurnItemJson(encodeTurnItemJson(projected))).toMatchObject({
        mcpToolCall: { id: "native-large-meta", server: "node_repl", tool: "js" },
      });
      expect(Buffer.byteLength(JSON.stringify(projected))).toBeLessThan(20_000);
    }
  });

  it("encodes only task metadata while execution retains giant bodies and delivery state", () => {
    const body = "private task body ".repeat(1_100_000);
    const stored = {
      sequence: 1,
      commandId: null,
      event: {
        id: EventId.make("large-task-event"),
        type: "subagent.updated" as const,
        threadId: base.threadId,
        occurredAt: base.updatedAt,
        payload: {
          id: NodeId.make("large-task"),
          threadId: base.threadId,
          runId: null,
          parentNodeId: NodeId.make("root"),
          origin: "app_owned" as const,
          createdBy: "agent" as const,
          driver: ProviderDriverKind.make("claude"),
          providerInstanceId: ProviderInstanceId.make("claude"),
          providerThreadId: null,
          childThreadId: ThreadId.make("child"),
          nativeTaskRef: null,
          prompt: body,
          result: body,
          progress: body,
          title: "Inspect",
          model: null,
          completionWake: "always" as const,
          completionDelivery: { state: "pending" as const, observedByRunId: null },
          workflow: {
            phases: [],
            agents: [{ index: 0, label: "Agent", state: "completed" as const, result: body }],
          },
          status: "completed" as const,
          startedAt: base.startedAt,
          completedAt: base.completedAt,
          updatedAt: base.updatedAt,
        },
      },
    };
    const projected = projectStoredEventForWire(stored);
    const encoded = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2StoredEvent))(projected);
    expect(Buffer.byteLength(JSON.stringify(encoded))).toBeLessThan(2_048);
    expect(projected.event.payload).toMatchObject({
      prompt: "",
      result: null,
      childThreadId: "child",
    });
    expect(projected.event.payload).not.toHaveProperty("workflow");
    expect(projected.event.payload).not.toHaveProperty("completionDelivery");
    expect(stored.event.payload.prompt).toBe(body);
    expect(stored.event.payload.result).toBe(body);
    expect(stored.event.payload.completionDelivery.state).toBe("pending");
    expect(stored.event.payload.workflow.agents[0]?.result).toBe(body);
  });

  it("bounds growing conversation text before codec and notification without changing execution", () => {
    const stored = {
      sequence: 1,
      commandId: null,
      event: {
        id: EventId.make("large-message"),
        type: "message.updated" as const,
        threadId: base.threadId,
        occurredAt: base.updatedAt,
        payload: {
          id: MessageId.make("large-message"),
          threadId: base.threadId,
          runId: null,
          nodeId: null,
          role: "assistant" as const,
          text: "x".repeat(2 * 1_048_576),
          attachments: [],
          streaming: false,
          createdBy: "agent" as const,
          creationSource: "provider" as const,
          createdAt: base.startedAt,
          updatedAt: base.updatedAt,
        },
      },
    };
    const projected = projectStoredEventForWire(stored);
    expect(Buffer.byteLength(JSON.stringify(projected))).toBeLessThan(140_000);
    expect(stored.event.payload.text.length).toBe(2 * 1_048_576);
    expect(() => assertPublicWirePayloadBudget({ metadata: stored.event.payload.text })).toThrow(
      "public stream transport budget",
    );
  });
  it("keeps copied handoff transcripts out of activity items and live events", () => {
    const item = {
      ...base,
      type: "handoff" as const,
      contextHandoffId: ContextHandoffId.make("handoff:wire"),
      fromProviderThreadIds: [],
      toProviderThreadId: ProviderThreadId.make("target"),
      fromProviderInstanceIds: [],
      toProviderInstanceId: ProviderInstanceId.make("codex"),
      strategy: "full_thread_summary" as const,
      summary: "PRIVATE_HANDOFF_TRANSCRIPT",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("summary");
    expect(decodeTurnItem(projected)).toMatchObject({ contextHandoffId: item.contextHandoffId });
    const event = {
      id: EventId.make("handoff:wire"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: item,
    };
    expect(JSON.stringify(projectDomainEventForWire(event))).not.toContain(item.summary);
    expect(item.summary).toBe("PRIVATE_HANDOFF_TRANSCRIPT");
  });

  it("preserves image metadata through wire and JSON contracts while redacting output", () => {
    const item = {
      ...base,
      toolName: "Read",
      input: { file_path: "/workspace/reference.png" },
      viewedImagePath: "/workspace/reference.png",
      output: { data: "private-image-data" },
    } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);
    const live = decodeTurnItem(projected);
    const encoded = encodeTurnItemJson(live);
    const json = decodeTurnItemJson(encoded);
    const decoded = decodeTurnItem(json);
    expect(decoded).toMatchObject({ viewedImagePath: "/workspace/reference.png" });
    expect(decoded).not.toHaveProperty("output");
    expect(item.output.data).toBe("private-image-data");
  });

  it("preserves provider notices in bounded items and live events", () => {
    const item = {
      ...base,
      type: "system_notice" as const,
      message: "Safeguards flagged this message. Switched to Opus 4.8.",
    };
    expect(projectTurnItemForWire(item)).toEqual(item);
    const event = {
      id: EventId.make("notice-wire-event"),
      type: "turn-item.updated" as const,
      threadId: item.threadId,
      occurredAt: item.updatedAt,
      payload: item,
    };
    expect(projectDomainEventForWire(event)).toEqual(event);
  });

  it("keeps transcript bodies out of shell rows", () => {
    const now = DateTime.makeUnsafe("2026-08-13T00:00:00.000Z");
    const threadId = ThreadId.make("thread-shell-budget");
    const projection = {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-shell-budget"),
        title: "Shell payload budget",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: null,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        activeProviderThreadId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
      },
      runs: [],
      attempts: [],
      runtimeRequests: [],
      messages: [
        {
          id: MessageId.make("message-shell-budget"),
          role: "assistant",
          text: "x".repeat(1_000_000),
          updatedAt: now,
        },
      ],
      providerSessions: [],
      providerThreads: [],
      subagents: [],
      turnItems: [],
      visibleTurnItems: [],
      plans: [],
      updatedAt: now,
    } as unknown as OrchestrationV2ThreadProjection;

    const shell = threadShellFromProjection(projection);

    expect(shell.latestVisibleMessage).toBeNull();
    expect(JSON.stringify(shell).length).toBeLessThan(2_000);
  });

  it("omits oversized dynamic tool results without mutating persistence data", () => {
    const output = { content: [{ type: "text", text: "first line\n" + "x".repeat(100_000) }] };
    const item = { ...base, output } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);

    expect(item.output).toBe(output);
    expect(projected).not.toBe(item);
    expect(JSON.stringify(projected).length).toBeLessThan(2_000);
    expect(projected).not.toHaveProperty("output");
  });

  it("omits even small dynamic tool results while retaining input", () => {
    const item = { ...base, output: { ok: true } } satisfies OrchestrationV2TurnItem;
    expect(projectTurnItemForWire(item)).toEqual({ ...base, outputOmitted: true });
    expect(item.output).toEqual({ ok: true });
  });

  it("keeps undefined dynamic input intact", () => {
    const item = { ...base, input: undefined } satisfies OrchestrationV2TurnItem;
    expect(projectTurnItemForWire(item)).toEqual(item);
  });

  it.each([
    [" \t\r\n\n  first\t line  \r\n" + "x\n".repeat(10_000), "first line"],
    [" \n".repeat(10_000), "Large tool output"],
    ["a".repeat(160) + "\n" + "x".repeat(20_000), "a".repeat(160)],
    ["a".repeat(161) + "\n" + "x".repeat(20_000), "a".repeat(159) + "…"],
    ["a".repeat(159) + "\t b" + "x".repeat(20_000), "a".repeat(159) + "…"],
    ["  café\u00a0\u2003😀 \t\r\n" + "x".repeat(20_000), "café 😀"],
  ])("preserves bounded input summary normalization for case %#", (input, summary) => {
    const projected = projectTurnItemForWire({ ...base, input });
    expect(projected.type === "dynamic_tool" ? projected.input : null).toEqual({
      summary,
      truncated: true,
    });
  });

  it("uses encoded JSON bytes for strings near the dynamic-value limit", () => {
    const small = '"'.repeat(8_191);
    const large = '"'.repeat(8_192);
    const smallItem = { ...base, input: small };
    expect(projectTurnItemForWire(smallItem)).toEqual(smallItem);
    const projected = projectTurnItemForWire({ ...base, input: large });
    expect(projected.type === "dynamic_tool" ? projected.input : null).toEqual({
      summary: '"'.repeat(159) + "…",
      truncated: true,
    });
  });

  it("serializes an oversized structured input only once for its summary", () => {
    let serializations = 0;
    const input = {
      toJSON() {
        serializations += 1;
        return { text: "x".repeat(100_000) };
      },
    };
    const projected = projectTurnItemForWire({ ...base, input });
    expect(serializations).toBe(1);
    expect(projected.type === "dynamic_tool" ? projected.input : null).toMatchObject({
      truncated: true,
    });
  });

  it("preserves workflow phase counts without including the script or result in the timeline", () => {
    const workflow = {
      name: "Verify",
      phases: [
        {
          title: "Checks",
          reached: true,
          agents: { queued: 0, running: 1, completed: 0, failed: 0, stopped: 0 },
        },
      ],
    };
    const item = {
      ...base,
      type: "subagent" as const,
      subagentId: NodeId.make("workflow-task"),
      origin: "provider_native" as const,
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      childThreadId: ThreadId.make("workflow-run"),
      prompt: "private script",
      result: "private workflow result",
      workflow,
    };
    const projected = decodeTurnItemJson(encodeTurnItemJson(projectTurnItemForWire(item)));
    expect(projected).toMatchObject({ workflow, prompt: "", result: null });
  });

  it("withholds task bodies from activity and bounds explicit detail at a UTF-8 boundary", () => {
    const progress = "a".repeat(262_143) + "😀" + "x".repeat(100_000);
    const item = {
      ...base,
      type: "subagent" as const,
      subagentId: NodeId.make("child-agent"),
      origin: "app_owned" as const,
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "Inspect code",
      result: null,
      progress,
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).toMatchObject({ prompt: "", result: null });
    expect(projected).not.toHaveProperty("progress");
    const detail = projectTurnItemForDetail(item);
    expect(detail.type === "subagent" ? detail.progress : null).toBe(
      "a".repeat(262_143) + "\n… output truncated for transport",
    );
    expect(item.progress).toBe(progress);
  });

  it.each(["", "small output", "x".repeat(1_048_576)])(
    "omits command output of every size, case %#",
    (output) => {
      const item = { ...base, type: "command_execution" as const, input: "test", output };
      const projected = projectTurnItemForWire(item);
      expect(projected).not.toHaveProperty("output");
      expect(projected).toMatchObject({ input: "test", status: "completed" });
      // Clients fetch withheld output on demand, so they need to know it exists.
      expect(projected.type === "command_execution" ? projected.outputOmitted : null).toBe(
        output ? true : undefined,
      );
      expect(item.output).toBe(output);
    },
  );

  it.each([
    ["echo ok", "echo ok"],
    ["a".repeat(262_143) + "😀", "a".repeat(262_143) + "\n… output truncated for transport"],
  ])("bounds fetched command input without changing persistence, case %#", (input, expected) => {
    const item = { ...base, type: "command_execution" as const, input, output: "ok" };
    const projected = projectTurnItemForDetail(item);
    expect(projected).toMatchObject({ input: expected, output: "ok" });
    expect(item.input).toBe(input);
  });

  it("leaves a screenshot's bytes out of the fetched tool output", () => {
    const data = "A".repeat(600_000);
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      toolName: "mcp__nodex_app__device_screenshot",
      input: { deviceId: "phone" },
      output: {
        content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }],
      },
    };
    expect(projectTurnItemForDetail(item)).toMatchObject({
      output: { content: [{ type: "image", mimeType: "image/png" }] },
    });
    expect(item.output.content[0]?.source.data).toBe(data);
  });

  it("keeps image markers when the rest of a tool output is too large to send", () => {
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AAAA" },
    };
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      output: { content: [{ type: "text", text: "x".repeat(300_000) }, image] },
    };
    const projected = projectTurnItemForDetail(item);
    const output = projected.type === "dynamic_tool" ? projected.output : null;
    expect(Array.isArray(output) ? output.slice(1) : null).toEqual([
      { type: "image", mimeType: "image/png" },
    ]);
    expect(JSON.stringify(output).length).toBeLessThan(270_000);
  });

  it("bounds a tool output made of many images", () => {
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      output: Array.from({ length: 10_000 }, () => image),
    };
    const projected = projectTurnItemForDetail(item);
    const output = projected.type === "dynamic_tool" ? projected.output : null;
    // The truncated text block plus a fixed number of markers, however many images there are.
    expect(Array.isArray(output) ? output.length : null).toBe(1 + MAX_TOOL_OUTPUT_IMAGES);
    expect(Array.isArray(output) ? String(output[0]?.text).length : null).toBeLessThan(263_000);
    expect(toolOutputImages(output)).toHaveLength(MAX_TOOL_OUTPUT_IMAGES);
  });

  it("keeps failure evidence without retaining command output", () => {
    const item = {
      ...base,
      type: "command_execution" as const,
      input: "cat missing-file",
      output: "cat: missing-file: No such file or directory",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("output");
    expect(projected).toMatchObject({ outputIndicatesFailure: true });
    expect(projectTurnItemForWire(projected)).toEqual(projected);
    expect(projectTurnItemForWire({ ...item, output: "", exitCode: 2 })).toMatchObject({
      outputIndicatesFailure: true,
      exitCode: 2,
    });
  });

  it("leaves file diffs to the item read, which withholds only what exceeds its budget", () => {
    const large = `@@ -1 +1 @@\n-${"a".repeat(200 * 1024)}\n+${"b".repeat(200 * 1024)}\n`;
    const item = {
      ...base,
      type: "file_change" as const,
      fileName: "src/main.ts",
      additions: 3,
      deletions: 2,
      diffStr: "provider text",
      changes: [
        {
          operation: "modify",
          path: "src/main.ts",
          diff: "@@ -1 +1,2 @@\n-old\n+new\n+more\n",
          additions: 2,
          deletions: 1,
        },
        // Older changes keep measured counts even if the detail read also withheld the diff.
        { operation: "modify", path: "src/large.ts", diff: large },
        { operation: "add", path: "src/small.ts", diff: "small\nfile\n" },
        { operation: "add", path: "src/empty.ts", diff: "" },
      ],
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("diffStr");
    expect(projected).toMatchObject({
      fileName: "src/main.ts",
      additions: 3,
      deletions: 2,
      outputOmitted: true,
    });
    expect(projected.type === "file_change" ? projected.changes : null).toEqual([
      { operation: "modify", path: "src/main.ts", additions: 2, deletions: 1 },
      { operation: "modify", path: "src/large.ts", additions: 1, deletions: 1 },
      { operation: "add", path: "src/small.ts", additions: 2, deletions: 0 },
      item.changes[3],
    ]);
    expect(projectTurnItemForWire(projected)).toEqual(projected);
    const event = {
      id: EventId.make("file-change-event"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: item,
    };
    expect(projectDomainEventForWire(event).payload).toEqual(projected);

    const detail = projectTurnItemForDetail(item);
    expect(detail).not.toHaveProperty("outputOmitted");
    expect(detail.type === "file_change" ? detail.changes : null).toEqual([
      item.changes[0],
      { operation: "modify", path: "src/large.ts", additions: 1, deletions: 1 },
      item.changes[2],
      item.changes[3],
    ]);
    expect(item.changes[1]?.diff).toBe(large);
    // A failed edit keeps the provider's error so expanding the row can show it.
    const failed = projectTurnItemForWire({
      ...item,
      status: "failed",
      diffStr: "String to replace not found",
    });
    expect(failed).toMatchObject({ diffStr: "String to replace not found" });
  });

  it("retains only result identities and failure metadata in live tool events", () => {
    const output = {
      isError: true,
      structuredContent: { threadId: "child-thread", messageId: "message", text: "PRIVATE_BODY" },
      content: [{ type: "text", text: "PRIVATE_BODY" }],
    };
    const event = {
      id: EventId.make("result-event"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: { ...base, output },
    };
    const projected = projectDomainEventForWire(event);
    expect(projected.payload).toMatchObject({
      output: { isError: true, threadId: "child-thread", messageId: "message" },
    });
    expect(JSON.stringify(projected)).not.toContain("PRIVATE_BODY");
    expect(event.payload.output).toBe(output);
    expect(projectDomainEventForWire(projected)).toEqual(projected);
  });

  it("keeps the identity of a chat a tool created, so its row can open it", () => {
    const item = {
      ...base,
      toolName: "nodex_app.create_session",
      output: {
        content: [{ type: "text", text: "PRIVATE_BODY" }],
        structuredContent: {
          sessionId: "created-session",
          threadId: "created-thread",
          launchState: "attached",
        },
      },
    } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);
    expect(projected).toMatchObject({
      output: { sessionId: "created-session", threadId: "created-thread" },
      outputOmitted: true,
    });
    expect(JSON.stringify(projected)).not.toContain("PRIVATE_BODY");
  });

  it("does not serialize raw dynamic output to discard it", () => {
    const output = {
      toJSON: () => {
        throw new Error("Raw output must not be serialized");
      },
    };
    expect(projectTurnItemForWire({ ...base, output })).not.toHaveProperty("output");
  });
});

it("keeps Run observations compact when activity has already recorded the opening statement", () => {
  const runId = RunId.make("readback-run");
  const event = projectDomainEventForWire({
    type: "run.updated",
    id: EventId.make("run-updated"),
    threadId: base.threadId,
    occurredAt: base.updatedAt,
    payload: {
      id: runId,
      threadId: base.threadId,
      ordinal: 1,
      startedByPerson: true,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerThreadId: null,
      userMessageId: MessageId.make("user"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "running",
      requestedAt: base.updatedAt,
      startedAt: base.updatedAt,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
      readback: {
        itemId: TurnItemId.make("opening"),
        text: "x".repeat(4_000),
        eventId: EventId.make("readback"),
      },
    },
  });
  expect(event.type).toBe("run.updated");
  if (event.type !== "run.updated") return;
  expect(event.payload.readback).toBeUndefined();
  expect(event.payload.startedByPerson).toBe(true);
});
