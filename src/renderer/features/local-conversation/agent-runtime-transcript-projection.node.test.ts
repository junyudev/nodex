import { parseAgentRuntimeToolName } from "../../../shared/agent-runtime-tool";
import { buildAutomationHeartbeatPrompt } from "../../../shared/automation-heartbeat";
import { buildTurnRenderModel } from "./projection/build-turn-render-model";
import { resolveCodexWebMcpActivities } from "../../../shared/codex-webmcp-tool-call";
import { prepareAgentMessage } from "../../../shared/agent-prompt";
import { describe, expect, test } from "vite-plus/test";
import type { AgentTurnItem } from "@nodex/agent-runtime/contracts";
import { projectCodexCanonicalTurnItemViews } from "../../../shared/codex-canonical-item-projector";
import { buildCodexFileChangePatchRows } from "../../../shared/codex-file-change";
import { projectCodexItemViewToTranscriptEntry } from "../../../shared/codex-transcript-entry-projection";
import {
  buildAgentRuntimeAttachmentSource,
  buildAgentRuntimeToolResultSource,
} from "../../../shared/agent-runtime-attachments";
import {
  isAgentRuntimeItemHidden,
  projectAgentRuntimeExportTurns,
  projectAgentRuntimeHookRun,
  projectAgentRuntimeItem,
  type AgentRuntimeThread,
} from "./agent-runtime-transcript-projection";
import { buildRendererItemStream } from "./projection/build-renderer-item-stream";
import { bucketizeTurnItems } from "./projection/bucketize-turn-items";
import { resolveNativeAutomationUpdateRenderState } from "./projection/tool-metadata/native-automation-update";

const at = "2026-10-15T00:00:00.000Z";
const base = {
  id: "item",
  threadId: "parent",
  runId: "parent-run",
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as AgentTurnItem["status"],
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
};
const tool = (
  toolName: string,
  status: AgentTurnItem["status"] = "completed",
): Extract<AgentTurnItem, { type: "dynamic_tool" }> => ({
  ...base,
  status,
  type: "dynamic_tool",
  toolName,
  input: { query: "plan" },
  output: "done",
});
const task = (
  status: AgentTurnItem["status"],
  overrides: Partial<Extract<AgentTurnItem, { type: "subagent" }>> = {},
): Extract<AgentTurnItem, { type: "subagent" }> => ({
  ...base,
  status,
  type: "subagent",
  subagentId: "task",
  origin: "app_owned",
  driver: "claudeAgent",
  providerInstanceId: "claude",
  childThreadId: "child",
  prompt: "Review the auth module\nand report findings",
  result: null,
  ...overrides,
});
const message = (
  overrides: Partial<Extract<AgentTurnItem, { type: "user_message" }>>,
): Extract<AgentTurnItem, { type: "user_message" }> => ({
  ...base,
  type: "user_message",
  createdBy: "user",
  creationSource: "web",
  messageId: "message",
  inputIntent: "turn_start",
  text: "Hello",
  attachments: [],
  ...overrides,
});

describe("Runtime web activity", () => {
  const sources = (fields: Partial<Extract<AgentTurnItem, { type: "web_search" }>>) => {
    const item = projectAgentRuntimeItem({ ...base, type: "web_search", ...fields });
    const views = projectCodexCanonicalTurnItemViews({
      threadId: base.threadId,
      turnId: base.runId,
      items: item ? [item] : [],
      observedAtMs: Date.parse(at),
      turnStatus: "completed",
    });
    return views[0] && projectCodexItemViewToTranscriptEntry(views[0], "replay", 0).webSearch;
  };

  test("passes Codex and Claude hits through to the transcript and omits page previews", () => {
    expect(
      sources({
        patterns: ["release notes"],
        results: [
          { type: "text_result", url: "https://example.com/release" },
          { url: "https://example.org/notes", title: "Release notes" },
          { url: "https://example.com/preview", snippet: "Page contents" },
        ],
      }),
    ).toMatchObject({
      action: { type: "search", query: "release notes" },
      sources: [
        { url: "https://example.com/release", title: null, label: "example.com/release" },
        { url: "https://example.org/notes", title: "Release notes", label: "example.org/notes" },
      ],
    });
  });

  test.each([
    { type: "openPage", url: "https://example.com/" },
    { type: "findInPage", url: "https://example.com/", pattern: "release" },
  ] as const)("preserves a native $type action", (action) => {
    expect(sources({ action, patterns: ["release"] })?.action).toEqual(action);
  });
});

describe("Runtime request recovery", () => {
  const failure = {
    class: "provider_error",
    code: "api_error_unknown",
    message: "Claude API unknown.",
    retryable: true,
  } as const;
  const error = (
    overrides: Partial<Extract<AgentTurnItem, { type: "error" }>> = {},
  ): Extract<AgentTurnItem, { type: "error" }> => ({
    ...base,
    type: "error",
    status: "running",
    completedAt: null,
    failure,
    retry: { attempt: 2, maxAttempts: 10, retryDelayMs: 1200 },
    ...overrides,
  });

  test("preserves provider retry progress without guessing an unknown cause", () => {
    expect(projectAgentRuntimeItem(error())).toEqual({
      type: "error",
      id: "item",
      message: failure.message,
      recovery: {
        state: "retrying",
        reason: "unknown",
        attempt: 2,
        maxAttempts: 10,
        retryAt: Date.parse(at) + 1200,
        updatedAt: Date.parse(at),
      },
      errorInfo: null,
      additionalDetails: "Code: api_error_unknown",
    });
  });

  test.each([
    ["pending", "retrying"],
    ["running", "retrying"],
    ["waiting", "retrying"],
    ["completed", "recovered"],
    ["idle", "recovered"],
    ["failed", "failed"],
    ["cancelled", "stopped"],
    ["interrupted", "stopped"],
  ] as const)("%s retry history projects as %s", (status, state) => {
    expect(projectAgentRuntimeItem(error({ status }))).toMatchObject({
      recovery: {
        state,
        attempt: 2,
        maxAttempts: 10,
        retryAt: state === "retrying" ? Date.parse(at) + 1200 : null,
      },
    });
  });

  test("an unknown failure code adds no diagnostic line", () => {
    expect(
      projectAgentRuntimeItem(error({ failure: { ...failure, code: "unknown" } })),
    ).toMatchObject({ recovery: { reason: "unknown" }, additionalDetails: null });
  });

  test("retryability alone never invents an automatic retry", () => {
    expect(projectAgentRuntimeItem(error({ retry: undefined }))).toMatchObject({
      recovery: { state: "failed", attempt: null, maxAttempts: null, retryAt: null },
    });
    expect(
      projectAgentRuntimeItem(
        error({ retry: { attempt: 1, maxAttempts: null, retryDelayMs: null } }),
      ),
    ).toMatchObject({
      recovery: { state: "retrying", attempt: 1, maxAttempts: null, retryAt: null },
    });
  });

  test.each([
    [{ ...failure, code: "contextWindowExceeded" }, "context_window"],
    [{ ...failure, code: "api_error_529" }, "overloaded"],
    [{ ...failure, code: "api_error_429" }, "rate_limit"],
    [{ ...failure, code: "authentication_failed" }, "authentication"],
    // The adapter's transport class is the evidence when its code names nothing more.
    [{ ...failure, class: "transport_error" }, "connection"],
    [{ ...failure, code: null, class: "transport_error" }, "connection"],
    [{ ...failure, code: "error_max_turns" }, "refused"],
    [{ ...failure, code: null, class: "usage_limit" }, "usage_limit"],
    [{ ...failure, code: "httpConnectionFailed", httpStatusCode: 429 }, "rate_limit"],
    [{ ...failure, code: "httpConnectionFailed", httpStatusCode: 502 }, "connection"],
    [{ ...failure, code: "observation_lost" }, "connection"],
    [{ ...failure, code: "provider_process_exited" }, "process_lost"],
  ] as const)("uses reported provider classification %j", (reported, reason) => {
    expect(projectAgentRuntimeItem(error({ failure: reported }))).toMatchObject({
      recovery: { reason },
    });
  });

  test("terminal failures retain the cause and reset time for diagnostic details", () => {
    const resetAt = "2026-10-15T01:00:00.000Z";
    expect(
      projectAgentRuntimeItem(
        error({
          status: "failed",
          failure: { ...failure, class: "usage_limit", code: null, retryable: false, resetAt },
        }),
      ),
    ).toMatchObject({
      message: failure.message,
      recovery: { state: "failed", reason: "usage_limit", retryAt: null },
      additionalDetails: "Usage resets: Thu, 15 Oct 2026 01:00:00 GMT",
    });
  });

  test("a failed preparation is one row with its reason until its message is sent again", () => {
    const unprepared = error({
      status: "failed",
      retry: undefined,
      failure: { ...failure, code: "workspace_preparation_failed", message: "No commits yet" },
    });
    expect(projectAgentRuntimeItem(unprepared)).toMatchObject({
      message: "No commits yet",
      recovery: { state: "failed", reason: "workspace_preparation" },
    });
    expect(projectAgentRuntimeItem({ ...unprepared, status: "cancelled" })).toMatchObject({
      recovery: { state: "recovered" },
    });
    const { failure: _failure, ...shared } = unprepared;
    expect(
      projectAgentRuntimeItem({
        ...shared,
        type: "command_execution",
        input: "Prepare workspace",
        noticeCode: "failed",
      }),
    ).toBeNull();
  });

  test("a Nodex-originated failure keeps its bounded diagnostic for Copy diagnostics", () => {
    expect(
      projectAgentRuntimeItem(
        error({
          status: "failed",
          retry: undefined,
          failure: {
            ...failure,
            code: "observation_lost",
            httpStatusCode: 502,
            diagnostic: "SqlError: Database reader query was interrupted",
          },
        }),
      ),
    ).toMatchObject({
      recovery: { state: "failed", reason: "connection" },
      additionalDetails:
        "Code: observation_lost\nHTTP status: 502\nSqlError: Database reader query was interrupted",
    });
  });

  test("a provider waiting out an outage says so only while it is retrying", () => {
    const waiting = error({
      failure: {
        ...failure,
        code: "responseStreamDisconnected",
        message: "Reconnecting... waiting for network",
      },
    });
    expect(projectAgentRuntimeItem(waiting)).toMatchObject({
      recovery: { state: "retrying", reason: "connection", waitingForNetwork: true },
    });
    expect(projectAgentRuntimeItem({ ...waiting, status: "completed" })).not.toMatchObject({
      recovery: { waitingForNetwork: true },
    });
  });
});

describe("Runtime delegated task recovery", () => {
  const subagent = {
    id: "turn-item:subagent",
    threadId: "thread:parent",
    runId: "run:parent",
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 3,
    status: "running",
    title: "Trace sidebar",
    startedAt: at,
    completedAt: null,
    updatedAt: at,
    type: "subagent",
    subagentId: "node:task:one",
    origin: "app_owned",
    driver: "codex",
    providerInstanceId: "codex",
    childThreadId: "thread:task:one",
    prompt: "Trace the sidebar",
    result: null,
  } as const satisfies AgentTurnItem;

  test("a running child waiting to recover carries its schedule to the card", () => {
    const nextAttemptAt = "2026-11-01T00:02:00.000Z";
    expect(
      projectAgentRuntimeItem({
        ...subagent,
        recovery: { kind: "overloaded", attempt: 2, maxAttempts: 4, nextAttemptAt },
      }),
    ).toMatchObject({
      status: "running",
      recovery: {
        state: "retrying",
        reason: "overloaded",
        attempt: 2,
        maxAttempts: 4,
        retryAt: Date.parse(nextAttemptAt),
      },
    });
  });

  test("a settled child shows its outcome, never a stale recovery", () => {
    const settled = projectAgentRuntimeItem({
      ...subagent,
      status: "failed",
      recovery: {
        kind: "overloaded",
        attempt: 4,
        maxAttempts: 4,
        nextAttemptAt: "2026-11-01T00:02:00.000Z",
      },
    });
    expect(settled).toMatchObject({ status: "failed" });
    expect(settled).not.toHaveProperty("recovery");
  });
});

describe("Runtime application tool presentation", () => {
  test("every provider spelling of the application server resolves to nodex_app", () => {
    expect(parseAgentRuntimeToolName("mcp__nodex_app__search")).toEqual({
      namespace: "nodex_app",
      tool: "search",
    });
    expect(parseAgentRuntimeToolName("nodex_app.create_session")).toEqual({
      namespace: "nodex_app",
      tool: "create_session",
    });
    expect(parseAgentRuntimeToolName("nodex-app.fetch")).toMatchObject({ namespace: "nodex_app" });
    expect(parseAgentRuntimeToolName("github.create_issue")).toEqual({
      namespace: "github",
      tool: "create_issue",
    });
    expect(parseAgentRuntimeToolName("WebFetch")).toEqual({ namespace: null, tool: "WebFetch" });
    expect(parseAgentRuntimeToolName(null)).toEqual({ namespace: null, tool: "Tool" });
  });

  test("application calls keep their namespace for rich rendering", () => {
    expect(projectAgentRuntimeItem(tool("mcp__nodex_app__search"))).toMatchObject({
      type: "dynamicToolCall",
      namespace: "nodex_app",
      tool: "search",
    });
  });

  test("dynamic tool presentation preserves the execution title and addresses inline audio by index", () => {
    const contentItems = [
      { type: "inputText", text: "Image captured" },
      { type: "inputImage", imageUrl: "data:image/png;base64,aW1hZ2U=" },
      { type: "inputAudio", audioUrl: "data:audio/wav;base64,YXVkaW8=" },
    ];
    expect(
      projectAgentRuntimeItem({
        ...tool("node_repl.js"),
        title: "Inspecting workspace",
        output: contentItems,
      }),
    ).toMatchObject({
      type: "dynamicToolCall",
      displayTitle: "Inspecting workspace",
      contentItems: [
        contentItems[0],
        contentItems[1],
        {
          type: "inputAudio",
          audioUrl: "",
          source: buildAgentRuntimeToolResultSource({
            sourceThreadId: "parent",
            itemId: "item",
            contentIndex: 2,
          }),
        },
      ],
    });
  });

  test("completed file inspections show the kept copy by its file name even when history omits tool output", () => {
    const read = {
      ...tool("Read"),
      title: "Read /workspace/rail-states-light.png",
      viewedImagePath: "/workspace/rail-states-light.png",
      input: { file_path: "/workspace/rail-states-light.png" },
    };
    const output = {
      type: "image",
      file: {
        type: "image/png",
        originalSize: 13675,
        dimensions: { originalWidth: 760, originalHeight: 236 },
        sizeBytes: 13675,
      },
    };
    for (const result of [{ output }, { output: undefined, outputOmitted: true }]) {
      // A kept copy of what the Agent saw is read from the chat, wherever the chat runs.
      const copy = {
        type: "image" as const,
        id: "thread-copy",
        name: "rail-states-light.png",
        mimeType: "image/png",
        sizeBytes: 13675,
      };
      expect(projectAgentRuntimeItem({ ...read, ...result, attachments: [copy] })).toEqual({
        type: "imageView",
        id: read.id,
        name: copy.name,
        path: buildAgentRuntimeAttachmentSource({
          sourceThreadId: read.threadId,
          itemId: read.id,
          attachmentId: copy.id,
        }),
      });
    }
  });

  test.each(["pending", "running", "waiting", "failed", "cancelled", "interrupted"] as const)(
    "%s image reads keep their tool lifecycle and inspectable result",
    (status) => {
      const read = {
        ...tool("Read", status),
        viewedImagePath: "/workspace/reference.png",
        title: "Read /workspace/reference.png",
        input: { file_path: "/workspace/reference.png" },
        output: status === "failed" ? "File does not exist" : undefined,
      };
      expect(projectAgentRuntimeItem(read)).toMatchObject({
        type: "dynamicToolCall",
        displayTitle: read.title,
        arguments: read.input,
        status: ["pending", "running", "waiting"].includes(status) ? "inProgress" : "failed",
        contentItems: read.output === undefined ? null : [{ type: "inputText", text: read.output }],
      });
    },
  );

  test("file arguments alone do not turn ordinary tools into image inspections", () => {
    const read = {
      ...tool("Read"),
      title: "Read /workspace/README.md",
      input: { file_path: "/workspace/README.md" },
      output: "Documentation",
    };
    expect(projectAgentRuntimeItem(read)).toMatchObject({
      type: "dynamicToolCall",
      displayTitle: read.title,
      contentItems: [{ type: "inputText", text: "Documentation" }],
    });
    expect(
      projectAgentRuntimeItem({ ...tool("Write"), input: { file_path: "/workspace/output.png" } }),
    ).toMatchObject({ type: "dynamicToolCall", tool: "Write" });
  });

  test("Claude MCP calls retain native identity, metadata and typed result images through projection", () => {
    const source = buildAgentRuntimeToolResultSource({
      sourceThreadId: "parent",
      itemId: "item",
      contentIndex: 1,
    });
    const projected = projectAgentRuntimeItem({
      ...tool("mcp__node_repl__js"),
      nativeItemRef: { driver: "claudeAgent", nativeId: "native-call", strength: "strong" },
      output: undefined,
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-call",
        server: "node_repl",
        tool: "js",
        status: "completed",
        arguments: { title: "Inspect page", code: "await tab.capture()" },
        pluginId: "browser-tools",
        result: {
          content: [
            { type: "text", text: "Captured" },
            { type: "image", mimeType: "image/png" },
          ],
          structuredContent: { page: "Example" },
          _meta: {
            "codex/toolSurface": {
              kind: "browserUse",
              backend: "iab",
              webMcpCalls: [
                { kind: "invokeTool", name: "search", title: "Search page", inputJson: "{}" },
              ],
              screenshot: { pageUrl: "https://example.com/" },
            },
          },
        },
      },
    });
    expect(projected?.type).toBe("mcpToolCall");
    const view = projectCodexCanonicalTurnItemViews({
      threadId: "parent",
      turnId: "parent-run",
      items: [projected!],
      observedAtMs: 1,
      turnStatus: "completed",
    })[0];
    expect(view?.itemId).toBe("item");
    expect(view?.mcpToolCall).toMatchObject({
      callId: "native-call",
      pluginId: "browser-tools",
      invocation: { server: "node_repl", tool: "js", arguments: { title: "Inspect page" } },
      source: { kind: "browserUse", backend: "iab" },
      result: {
        type: "success",
        structuredContent: { page: "Example" },
        content: [
          { type: "text", text: "Captured" },
          { type: "image", source, data: "", mimeType: "image/png" },
        ],
      },
    });
    expect(resolveCodexWebMcpActivities(view!.mcpToolCall!)).toEqual({
      calls: [{ kind: "invokeTool", name: "search", title: "Search page", inputJson: "{}" }],
      fallbackPageUrl: "https://example.com/",
    });
  });

  test("tool audio keeps its original attachment identity through transcript normalization", () => {
    const source = buildAgentRuntimeToolResultSource({
      sourceThreadId: "parent",
      itemId: "item",
      contentIndex: 1,
    });
    const recorded = { type: "audio", mimeType: "audio/wav", data: "", attachmentAvailable: true };
    const unavailable = { type: "audio", mimeType: "audio/wav", data: "" };
    const mcp = projectAgentRuntimeItem({
      ...tool("speech.synthesize"),
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-audio",
        server: "speech",
        tool: "synthesize",
        status: "completed",
        arguments: {},
        result: {
          content: [{ type: "text", text: "Narration" }, recorded, unavailable],
        },
      },
    });
    const mcpView = projectCodexCanonicalTurnItemViews({
      threadId: "parent",
      turnId: "parent-run",
      items: [mcp!],
      observedAtMs: 1,
      turnStatus: "completed",
    })[0];
    const mcpResult = mcpView?.mcpToolCall?.result;
    expect(mcpResult?.type === "success" ? mcpResult.content : null).toEqual([
      { type: "text", text: "Narration", annotations: undefined },
      { ...unavailable, source, annotations: undefined },
      { ...unavailable, annotations: undefined },
    ]);

    const dynamic = projectAgentRuntimeItem({
      ...tool("synthesize"),
      output: {
        content: [
          { type: "inputText", text: "Narration" },
          { type: "inputAudio", audioUrl: "", attachmentAvailable: true },
          { type: "inputAudio", audioUrl: "" },
        ],
        structuredContent: { clipCount: 2 },
      },
    });
    const dynamicView = projectCodexCanonicalTurnItemViews({
      threadId: "parent",
      turnId: "parent-run",
      items: [dynamic!],
      observedAtMs: 1,
      turnStatus: "completed",
    })[0];
    expect(dynamicView?.dynamicToolCall?.contentItems).toEqual([
      { type: "inputText", text: '{"clipCount":2}' },
      { type: "inputText", text: "Narration" },
      { type: "inputAudio", audioUrl: "", source },
      { type: "inputAudio", audioUrl: "" },
    ]);
  });

  test("application MCP tools keep their registered identity and complete media result", () => {
    const projected = projectAgentRuntimeItem({
      ...tool("nodex_app.capture"),
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-call",
        server: "nodex_app",
        tool: "capture",
        status: "completed",
        arguments: {},
        result: {
          content: [
            { type: "text", text: "Captured" },
            { type: "image", mimeType: "image/png" },
          ],
          structuredContent: { captured: true },
        },
      },
    });
    expect(projected).toMatchObject({
      type: "dynamicToolCall",
      namespace: "nodex_app",
      tool: "capture",
      contentItems: [
        { type: "inputText", text: '{"captured":true}' },
        { type: "inputText", text: "Captured" },
        {
          type: "inputImage",
          imageUrl: buildAgentRuntimeToolResultSource({
            sourceThreadId: "parent",
            itemId: "item",
            contentIndex: 1,
          }),
        },
      ],
    });
  });

  test("native Automation proposals retain the resolved action and revision for Owner review", () => {
    const arguments_ = {
      operation: "suggested_update",
      kind: "cron",
      id: "automation:review",
      expectedRevision: 7,
      status: "PAUSED",
      name: "Review the queue",
      prompt: "Review the queue before planning",
      trigger: { kind: "clock", rrule: "FREQ=YEARLY" },
      projectId: "project:chosen",
      cwds: ["/workspace"],
      executionEnvironment: "local",
    };
    const proposal = { ...arguments_, backendBinding: { driver: "codex", instanceId: "codex" } };
    const projected = projectAgentRuntimeItem({
      ...tool("nodex_app.automations_update"),
      input: arguments_,
      mcpToolCall: {
        type: "mcpToolCall",
        id: "native-automation-proposal",
        server: "nodex_app",
        tool: "automations_update",
        status: "completed",
        arguments: arguments_,
        result: {
          content: [{ type: "text", text: JSON.stringify({ proposal, committed: false }) }],
          structuredContent: { proposal, committed: false },
        },
      },
    });
    expect(projected?.type).toBe("mcpToolCall");
    const view = projectCodexCanonicalTurnItemViews({
      threadId: "parent",
      turnId: "parent-run",
      items: [projected!],
      observedAtMs: 1,
      turnStatus: "completed",
    })[0];
    expect(view?.automationUpdate).toMatchObject({ source: "nativeMcp", proposal, result: null });
    if (!view?.automationUpdate) throw new Error("Missing Owner review proposal");
    const entry = projectCodexItemViewToTranscriptEntry(view, "live", 1);
    expect(entry.automationUpdate).toEqual(view.automationUpdate);
    expect(resolveNativeAutomationUpdateRenderState(view.automationUpdate)).toMatchObject({
      canAccept: true,
      displayMode: "suggested-update",
      automationId: "automation:review",
      updateInput: proposal,
    });
  });

  test("execution plumbing never reaches the transcript and task calls defer to the task row", () => {
    for (const name of ["list_agent_models", "task_status", "task_wait"])
      for (const status of ["running", "completed", "failed"] as const)
        expect(projectAgentRuntimeItem(tool(`nodex_app.${name}`, status))).toBeNull();
    for (const name of ["mcp__nodex_app__delegate_task", "nodex_app.task_cancel"]) {
      expect(isAgentRuntimeItemHidden(tool(name, "running"))).toBe(true);
      expect(isAgentRuntimeItemHidden(tool(name, "completed"))).toBe(true);
      // A failed delegation has no task row, so the failure stays visible.
      expect(projectAgentRuntimeItem(tool(name, "failed"))).toMatchObject({ status: "failed" });
    }
    expect(projectAgentRuntimeItem(tool("nodex_app.task_send"))).not.toBeNull();
    expect(projectAgentRuntimeItem(tool("other.task_status"))).not.toBeNull();
  });
});

describe("Runtime imported images", () => {
  const thread = {
    id: base.threadId,
    projectId: "project",
    title: "Imported chat",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: "/replacement",
    activeProviderThreadId: null,
    historyOrigin: "native_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: base.threadId },
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies AgentRuntimeThread;
  const image = {
    type: "image" as const,
    id: "copied-image",
    name: "copied.png",
    mimeType: "image/png",
    sizeBytes: 20,
  };
  const projectHistory = (items: readonly AgentTurnItem[]) => {
    const canonical = items.flatMap((item) => projectAgentRuntimeItem(item) ?? []);
    const views = projectCodexCanonicalTurnItemViews({
      threadId: base.threadId,
      turnId: null,
      items: canonical,
      observedAtMs: Date.parse(at),
      turnStatus: "completed",
    });
    return {
      canonical,
      views,
      entries: views.map((view, sequence) =>
        projectCodexItemViewToTranscriptEntry(view, "replay", sequence),
      ),
    };
  };
  const exportHistory = (items: readonly AgentTurnItem[]) =>
    projectAgentRuntimeExportTurns(
      thread,
      items.map((item, position) => ({
        position,
        visibility: "local",
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      })),
      [],
    );

  test.each(["", "Continue"])(
    "retains opening missing-image metadata when turn params rebuild the user message %j",
    (text) => {
      const unavailable = { name: "missing.png", sourcePath: "/removed/missing.png" };
      const item = message({
        runId: null,
        text,
        attachments: [],
        unavailableImages: [{ ...unavailable, reason: "source_missing" }],
      });
      const turns = exportHistory([item]);

      expect(turns).toHaveLength(1);
      expect(turns[0]?.clientUserMessageId).toBe(item.messageId);
      expect(turns[0]?.items).toHaveLength(1);
      expect(turns[0]?.items[0]).toMatchObject({
        rawItemId: item.id,
        kind: "userMessage",
        markdownText: text,
        unavailableImages: [unavailable],
      });
      expect(turns[0]?.items[0]?.userAttachments ?? []).toEqual([]);
    },
  );

  test.each(["steer", "turn_start"] as const)(
    "shows an answer that arrives as %s beneath its question, with the Agent that gave it",
    (inputIntent) => {
      const replies = [
        { questionId: "color", question: "Which color?", answer: "Blue" },
        { questionId: "size", question: "Which size?", answer: "Small" },
      ];
      const respondedBy = {
        kind: "agent" as const,
        senderThreadId: "other-thread",
        senderSessionId: "other-session",
      };
      const opening = message({});
      const answer = message({
        id: "answer",
        messageId: "answer-message",
        inputIntent,
        text: "> Which color?\n\nBlue\n\n> Which size?\n\nSmall",
        questionReplies: { replyFormat: "codex_question_reply", replies },
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: "other-thread",
        respondedBy,
      });
      const [turn] = exportHistory(inputIntent === "steer" ? [opening, answer] : [answer]);
      const entry = turn?.items.at(-1);
      expect(entry?.questionReplies).toEqual([
        { questionItemId: "color", question: "Which color?", answer: "Blue" },
        { questionItemId: "size", question: "Which size?", answer: "Small" },
      ]);
      expect(entry?.respondedBy).toEqual(respondedBy);
      expect(entry?.userMessageOrigin).toBeUndefined();
      expect(entry?.markdownText).toBe(answer.text);
    },
  );

  test("shows an opening message's dictation as its recording, and no other file", () => {
    const file = (id: string, source?: object) => ({
      type: "file" as const,
      id,
      name: `${id}.webm`,
      mimeType: "audio/webm",
      sizeBytes: 12,
      ...(source ? { source: { _tag: "audio-input" as const, ...source } } : {}),
    });
    const item = message({
      runId: null,
      attachments: [
        file("dictation", { dictation: { durationMs: 1_200 } }),
        file("memo", {}),
        file("other"),
      ],
    });
    expect(exportHistory([item])[0]?.items[0]?.userAttachments).toEqual([
      {
        type: "recording",
        id: "dictation",
        source: buildAgentRuntimeAttachmentSource({
          sourceThreadId: item.threadId,
          itemId: item.id,
          attachmentId: "dictation",
        }),
        durationMs: 1_200,
      },
    ]);
  });

  test.each([true, false])(
    "only addresses a separate original for a fitted opening image (%s)",
    (fitted) => {
      const item = message({
        runId: null,
        attachments: [
          {
            ...image,
            ...(fitted ? { mimeType: "image/jpeg", sizeBytes: 12, width: 20, height: 10 } : {}),
            original: {
              kind: "file",
              path: "/pictures/example.png",
              mimeType: image.mimeType,
              sizeBytes: image.sizeBytes,
            },
          },
        ],
      });
      const reference = { sourceThreadId: item.threadId, itemId: item.id, attachmentId: image.id };
      const [turn] = exportHistory([item]);
      const [attachment] = turn?.items[0]?.userAttachments ?? [];
      expect(attachment).toMatchObject({ source: buildAgentRuntimeAttachmentSource(reference) });
      if (fitted) {
        expect(attachment).toHaveProperty(
          "originalSource",
          buildAgentRuntimeAttachmentSource({ ...reference, variant: "original" }),
        );
      } else {
        expect(attachment).not.toHaveProperty("originalSource");
      }
    },
  );

  test.each([
    ["imageView", "copied"],
    ["imageView", "missing"],
    ["Read", "copied"],
    ["Read", "missing"],
  ] as const)(
    "keeps a %s inspection's %s picture through completed-turn rendering when output is omitted",
    (toolName, availability) => {
      const unavailable = { name: "viewed.png", sourcePath: "/removed/viewed.png" };
      const itemId = `view:${availability}`;
      const ownedSource = buildAgentRuntimeAttachmentSource({
        sourceThreadId: base.threadId,
        itemId,
        attachmentId: image.id,
      });
      const turns = exportHistory([
        message({ runId: null }),
        {
          ...base,
          type: "dynamic_tool",
          toolName,
          id: itemId,
          runId: null,
          ordinal: 2,
          input: { path: unavailable.sourcePath },
          ...(toolName === "Read" ? { viewedImagePath: unavailable.sourcePath } : {}),
          outputOmitted: true,
          ...(availability === "copied"
            ? { attachments: [image] }
            : { unavailableImages: [{ ...unavailable, reason: "source_missing" as const }] }),
        },
        {
          ...base,
          type: "assistant_message",
          id: "reply",
          messageId: "reply",
          runId: null,
          ordinal: 3,
          text: "Done",
          streaming: false,
        },
      ]);
      expect(turns).toHaveLength(1);
      const turn = turns[0]!;
      const items = buildRendererItemStream({
        entries: turn.items,
        requests: [],
        turnStatus: "completed",
      });
      const inspection = items.find((item) => item.type === "imageView");
      // The copy shows under the file's own name, never under its private address.
      const expected = {
        type: "imageView",
        entry:
          availability === "copied"
            ? { stepImages: [{ source: ownedSource, name: image.name }] }
            : { stepImages: [], unavailableImages: [unavailable] },
      };
      expect(inspection).toMatchObject(expected);

      const buckets = bucketizeTurnItems({ items, turnStatus: "completed" });
      expect(
        buckets.agentItems.map((item) => item.id),
        "bucketizer dropped the inspection",
      ).toContain(itemId);
    },
  );

  test("keeps a file read that recognized a picture path but kept no picture an ordinary read", () => {
    const [canonical] = projectHistory([
      {
        ...base,
        type: "dynamic_tool",
        toolName: "Read",
        input: { file_path: "/repo/diagram.png" },
        viewedImagePath: "/repo/diagram.png",
        output: "Error: file is too large",
      },
    ]).canonical;
    expect(canonical).toMatchObject({ type: "dynamicToolCall", tool: "Read" });
  });

  test.each([
    ["running", null, { type: "imageGeneration", status: "inProgress", src: null }],
    ["completed", "copied", { type: "imageGeneration", status: "completed", src: "owned" }],
    // Without a kept picture the step says what happened instead of joining the gallery.
    ["completed", "missing", { type: "dynamicToolCall", tool: "imageGeneration" }],
    ["failed", null, { type: "dynamicToolCall", tool: "imageGeneration", status: "failed" }],
  ] as const)(
    "projects a %s generation whose picture is %s into the turn's gallery or a tool step",
    (status, availability, expected) => {
      const ownedSource = buildAgentRuntimeAttachmentSource({
        sourceThreadId: base.threadId,
        itemId: base.id,
        attachmentId: image.id,
      });
      const [canonical] = projectHistory([
        {
          ...base,
          type: "dynamic_tool",
          status,
          toolName: "imageGeneration",
          title: "Generate image",
          input: { prompt: "A lighthouse at dusk" },
          ...(availability === "copied" ? { attachments: [image] } : {}),
          ...(availability === "missing"
            ? {
                unavailableImages: [
                  { name: "lighthouse.png", sourcePath: "/gone.png", reason: "source_missing" },
                ],
              }
            : {}),
        },
      ]).canonical;
      expect(canonical).toMatchObject(
        "src" in expected && expected.src === "owned"
          ? { ...expected, src: ownedSource, revisedPrompt: "A lighthouse at dusk" }
          : expected,
      );
    },
  );

  test("keeps a generation that names a saved path in the gallery rather than as a viewed picture", () => {
    const [canonical] = projectHistory([
      {
        ...base,
        type: "dynamic_tool",
        toolName: "imageGeneration",
        title: "Generate image",
        input: { prompt: "A lighthouse at dusk" },
        viewedImagePath: "/generated/lighthouse.png",
        attachments: [image],
      },
    ]).canonical;
    expect(canonical).toMatchObject({ type: "imageGeneration", status: "completed" });
  });

  test.each([
    ["MCP", true],
    ["dynamic", false],
  ] as const)(
    "names a %s tool's result pictures on its step while the result body is withheld",
    (_kind, mcp) => {
      const resultImages = [
        { attachmentId: "tool-result:1", mimeType: "image/png" },
        { attachmentId: "tool-result:3", mimeType: "image/jpeg" },
      ];
      const { entries } = projectHistory([
        {
          ...base,
          type: "dynamic_tool",
          toolName: mcp ? "mcp__node_repl__js" : "capture_screen",
          input: { title: "Check the hover card" },
          outputOmitted: true,
          resultImages,
          ...(mcp
            ? {
                mcpToolCall: {
                  type: "mcpToolCall",
                  id: "call",
                  server: "node_repl",
                  tool: "js",
                  status: "completed",
                  arguments: { title: "Check the hover card" },
                  result: { content: [] },
                },
              }
            : {}),
        },
      ]);
      expect(entries[0]?.stepImages).toEqual(
        resultImages.map(({ attachmentId }) => ({
          source: buildAgentRuntimeAttachmentSource({
            sourceThreadId: base.threadId,
            itemId: base.id,
            attachmentId,
          }),
        })),
      );
    },
  );

  test("carries assistant Markdown image bindings through history with decoded entity keys and owned targets", () => {
    const sourcePath = "entity&image.png";
    const missingPath = "removed&image.png";
    const text = "![Saved](entity&amp;image.png)\n![Missing](removed&amp;image.png)";
    const ownedSource = buildAgentRuntimeAttachmentSource({
      sourceThreadId: base.threadId,
      itemId: base.id,
      attachmentId: image.id,
    });
    const importedImages = [
      { sourcePath, name: image.name, source: ownedSource },
      { sourcePath: missingPath, name: "removed.png", source: null },
    ];
    const { canonical, views, entries } = projectHistory([
      {
        ...base,
        runId: null,
        type: "assistant_message",
        messageId: "assistant:imported",
        text,
        streaming: false,
        attachments: [image],
        importedImageLinks: [
          { sourcePath, attachmentId: image.id },
          { sourcePath: missingPath, attachmentId: null },
        ],
        unavailableImages: [
          { name: "removed.png", sourcePath: missingPath, reason: "source_missing" },
        ],
      },
    ]);

    expect(canonical[0]).toMatchObject({ type: "agentMessage", text, importedImages });
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      normalizedKind: "assistantMessage",
      markdownText: text,
      importedImages,
    });
    expect(entries[0]).toMatchObject({
      kind: "assistantMessage",
      markdownText: text,
      importedImages,
    });
  });
});

describe("Runtime delegated task rows", () => {
  test("created conversations retain their selected model in the transcript", () => {
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "thread_created",
        targetThreadId: "child",
        targetRunId: "child-run",
        targetProviderInstanceId: "codex",
        targetModel: "gpt-6.1-sol",
      }),
    ).toEqual({
      type: "subAgentActivity",
      id: "item",
      kind: "started",
      agentThreadId: "child",
      agentPath: "child",
      model: "gpt-6.1-sol",
      reasoningEffort: null,
    });
  });

  test("a task reports its own lifecycle instead of a creation outcome", () => {
    const statuses = (
      ["running", "waiting", "completed", "failed", "interrupted", "cancelled"] as const
    ).map((status) => {
      const projected = projectAgentRuntimeItem(task(status));
      return projected?.type === "delegatedTask" ? projected.status : null;
    });
    expect(statuses).toEqual(["running", "waiting", "completed", "failed", "stopped", "cancelled"]);
  });

  test("rows carry the task identity, owner Run, harness and a readable title", () => {
    expect(projectAgentRuntimeItem(task("running", { progress: "Reading files" }))).toEqual({
      type: "delegatedTask",
      id: "item",
      taskId: "task",
      ownerRunId: "parent-run",
      origin: "app_owned",
      childThreadId: "child",
      title: "Review the auth module",
      providerInstanceId: "claude",
      agentKind: "claudeAgent",
      status: "running",
      prompt: "Review the auth module\nand report findings",
      startedAtMs: Date.parse(at),
      summary: "Reading files",
    });
    expect(
      projectAgentRuntimeItem(task("completed", { title: "Audit", result: "No issues" })),
    ).toMatchObject({ title: "Audit", summary: "No issues" });
  });

  test("native path titles become readable names without losing their detail identity", () => {
    const native = task("running", {
      driver: "codex",
      origin: "provider_native",
      stoppable: true,
      title: "/root/reference_bundle",
    });
    expect(projectAgentRuntimeItem(native)).toMatchObject({
      title: "Reference bundle",
      agentPath: "/root/reference_bundle",
      stoppable: true,
      taskId: "task",
      childThreadId: "child",
    });
    const titled = projectAgentRuntimeItem({ ...native, origin: "app_owned" });
    expect(titled).toMatchObject({ title: "/root/reference_bundle" });
    expect(titled).not.toHaveProperty("agentPath");
    expect(native.title).toBe("/root/reference_bundle");
  });
});

describe("Runtime message attribution and notices", () => {
  test("input another Agent sent links to the sending conversation", () => {
    expect(
      projectAgentRuntimeItem(
        message({ createdBy: "agent", creationSource: "mcp", senderThreadId: "parent" }),
      ),
    ).toMatchObject({ origin: { kind: "agent", senderThreadId: "parent" } });
    expect(
      projectAgentRuntimeItem(message({ createdBy: "agent", creationSource: "server" })),
    ).toMatchObject({ origin: { kind: "nodex" } });
    expect(projectAgentRuntimeItem(message({}))).not.toHaveProperty("origin");
  });

  test("steered and queued input keep their delivery intent", () => {
    expect(projectAgentRuntimeItem(message({ inputIntent: "steer" }))).toMatchObject({
      inputIntent: "steer",
    });
    expect(projectAgentRuntimeItem(message({ inputIntent: "queued_turn" }))).toMatchObject({
      inputIntent: "queued",
    });
    expect(projectAgentRuntimeItem(message({ inputIntent: "turn_start" }))).not.toHaveProperty(
      "inputIntent",
    );
  });

  test("a declined approval stays where it was asked, while an approved one leaves no row", () => {
    const approval = (decision: "accept" | "decline" | "cancel", feedback?: string) =>
      ({
        ...base,
        type: "approval_request",
        status: decision === "accept" ? "completed" : "cancelled",
        requestId: "request",
        requestKind: "command",
        prompt: "/bin/zsh -lc 'curl -sI https://example.com'",
        decision,
        ...(feedback ? { feedback } : {}),
      }) as AgentTurnItem;
    expect(isAgentRuntimeItemHidden(approval("accept"))).toBe(true);
    expect(projectAgentRuntimeItem(approval("accept"))).toBeNull();
    expect(isAgentRuntimeItemHidden(approval("decline", "Use the cached copy"))).toBe(false);
    expect(projectAgentRuntimeItem(approval("decline", "Use the cached copy"))).toEqual({
      type: "runtimeNotice",
      id: "item",
      message: "Declined curl -sI https://example.com — Use the cached copy",
      notice: {
        kind: "declined",
        presentation: {
          kind: "declined",
          action: "curl -sI https://example.com",
          autoDeclined: false,
          feedback: "Use the cached copy",
        },
      },
    });
    expect(projectAgentRuntimeItem(approval("cancel"))).toMatchObject({
      message: "Declined curl -sI https://example.com",
    });
    expect(
      projectAgentRuntimeItem({ ...approval("decline"), autoDeclined: true } as AgentTurnItem),
    ).toMatchObject({
      message: "Stopped by a safety check: curl -sI https://example.com",
    });
  });

  test("reported work names the tasks it reports and the one it can open", () => {
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: { kind: "subagent", childThreadId: "child" },
        outcome: "completed",
        summary: 'Subagent "Audit" finished',
      }),
    ).toEqual({
      type: "runtimeNotice",
      id: "item",
      message: 'Subagent "Audit" finished',
      notice: {
        kind: "report",
        source: "subagent",
        outcome: "completed",
        childThreadId: "child",
        taskIds: [],
      },
    });
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: { kind: "delegated_task", taskIds: ["routes", "docs"] },
        outcome: "completed",
        summary: "2 delegated tasks finished: WebAuthn routes, Passkey docs",
      }),
    ).toMatchObject({
      notice: { kind: "report", childThreadId: null, taskIds: ["routes", "docs"] },
    });
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: { kind: "system" },
        outcome: "updated",
        summary: "Nodex restarted and resumed this turn",
      }),
    ).toMatchObject({ notice: { kind: "report", source: "system", childThreadId: null } });
    // A Wait ending and a followed thread read as their own events and open to what the Agent got.
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: { kind: "wait", condition: "checks" },
        outcome: "completed",
        summary: "Wait over: CI on PR #374",
        detail: "Nodex · Wait over: CI on PR #374\n\n3 checks passed",
      }),
    ).toEqual({
      type: "runtimeNotice",
      id: "item",
      message: "Wait over: CI on PR #374",
      notice: {
        kind: "report",
        source: "wait",
        outcome: "completed",
        childThreadId: null,
        taskIds: [],
        detail: "Nodex · Wait over: CI on PR #374\n\n3 checks passed",
      },
    });
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: { kind: "followed_thread" },
        outcome: "updated",
        summary: "2 new comments on PR #374",
      }),
    ).toMatchObject({ notice: { kind: "report", source: "thread", childThreadId: null } });
  });

  test("opens the workflow named by a runtime-encoded completion report", () => {
    const workflow = { name: "release-readiness-audit", phases: [], durationMs: 1250 };
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "notification",
        source: {
          kind: "background_task",
          work: "subagent",
          childThreadId: "workflow-thread",
          workflow,
        },
        outcome: "completed",
        summary: 'Subagent "release-readiness-audit" finished',
      }),
    ).toMatchObject({
      notice: {
        kind: "report",
        source: "subagent",
        childThreadId: "workflow-thread",
        workflow,
      },
    });
  });

  test("a stopped Run ends with one marker; the request bookkeeping stays hidden", () => {
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "run_interrupt_result",
        status: "interrupted",
        message: "Run interrupted by user",
      }),
    ).toMatchObject({ type: "runtimeNotice", message: "Stopped", notice: { kind: "stopped" } });
    expect(
      projectAgentRuntimeItem({ ...base, type: "run_interrupt_request", message: "Stop" }),
    ).toBeNull();
  });

  test("a handoff names the Agents it moved between, never the history it carried", () => {
    const handoff = {
      ...base,
      type: "handoff",
      contextHandoffId: "handoff",
      fromProviderThreadIds: ["codex-thread"],
      toProviderThreadId: "claude-thread",
      fromProviderInstanceIds: ["codex"],
      toProviderInstanceId: "claude",
      toModel: "sonnet",
      strategy: "full_thread_summary",
      summary: "[Historical user; user_message] the whole earlier conversation",
    } as Extract<AgentTurnItem, { type: "handoff" }>;
    expect(
      projectAgentRuntimeItem({
        ...handoff,
        fromModelSelections: [{ instanceId: "codex", model: "gpt" }],
      }),
    ).toEqual({
      type: "runtimeNotice",
      id: "item",
      message: "Context handoff to sonnet",
      notice: {
        kind: "agentHandoff",
        carried: "conversation",
        failed: false,
        from: [{ providerInstanceId: "codex", model: "gpt" }],
        to: { providerInstanceId: "claude", model: "sonnet" },
      },
    });
    // Returning to an Agent carries only what it missed; a merged fork carries the fork's work.
    expect(
      projectAgentRuntimeItem({ ...handoff, strategy: "delta_since_target_last_seen" }),
    ).toMatchObject({ notice: { carried: "missed" } });
    expect(
      projectAgentRuntimeItem({ ...handoff, strategy: "fork_delta_summary", status: "failed" }),
    ).toMatchObject({ notice: { carried: "fork", failed: true } });
    // Without recorded source models the Agents still name the handoff.
    expect(projectAgentRuntimeItem(handoff)).toMatchObject({
      notice: { from: [{ providerInstanceId: "codex", model: null }] },
    });
  });

  test("a cleared context reads as its own notice", () => {
    expect(projectAgentRuntimeItem({ ...base, type: "context_cleared" })).toEqual({
      type: "runtimeNotice",
      id: "item",
      message: "Context cleared",
      notice: { kind: "contextCleared" },
    });
  });
});

describe("Runtime Thoughts", () => {
  const thought = (
    status: AgentTurnItem["status"],
    overrides: Partial<Extract<AgentTurnItem, { type: "reasoning" }>> = {},
  ): Extract<AgentTurnItem, { type: "reasoning" }> => ({
    ...base,
    type: "reasoning",
    title: "Thinking",
    text: "I need to check whether the label clamps.",
    streaming: status === "running",
    status,
    startedAt: "2026-10-15T00:00:00.000Z",
    completedAt: status === "running" ? null : "2026-10-15T00:00:12.500Z",
    ...overrides,
  });
  const entryOf = (item: AgentTurnItem, turnStatus: "inProgress" | "completed") => {
    const views = projectCodexCanonicalTurnItemViews({
      threadId: base.threadId,
      turnId: "parent-run",
      items: [projectAgentRuntimeItem(item)!],
      observedAtMs: Date.parse(at),
      turnStatus,
    });
    return projectCodexItemViewToTranscriptEntry(views[0]!, "live", 0);
  };

  test("a streaming Thought is live and reports when it started", () => {
    expect(entryOf(thought("running"), "inProgress")).toMatchObject({
      semanticKind: "reasoning",
      status: "inProgress",
      markdownText: "I need to check whether the label clamps.",
      thought: { startedAtMs: Date.parse("2026-10-15T00:00:00.000Z"), durationMs: null },
    });
  });

  test("a settled Thought reports how long it took, including one its Run stopped", () => {
    for (const status of ["completed", "interrupted"] as const) {
      expect(entryOf(thought(status), "inProgress")).toMatchObject({
        status: "completed",
        thought: { durationMs: 12_500 },
      });
    }
  });
});

describe("Runtime Turn metadata", () => {
  test("hooks stay out of the transcript and read as the Turn's hook runs", () => {
    const hook: Extract<AgentTurnItem, { type: "hook_run" }> = {
      ...base,
      type: "hook_run",
      eventName: "userPromptSubmit",
      source: "project",
      sourcePath: "/workspace/.codex/hooks.json",
      hookStatus: "blocked",
      statusMessage: null,
      entries: [{ kind: "feedback", text: "Fix it before retrying." }],
    };
    expect(isAgentRuntimeItemHidden(hook)).toBe(true);
    expect(projectAgentRuntimeHookRun(hook).run).toMatchObject({
      eventName: "userPromptSubmit",
      source: "project",
      status: "blocked",
      entries: [{ kind: "feedback", text: "Fix it before retrying." }],
    });
  });
  test("reviews, cited memory and command reads keep what the reply footer reads", () => {
    expect(
      projectAgentRuntimeItem(
        {
          ...base,
          type: "approval_review",
          targetItemId: null,
          actionKind: "command",
          actionSummary: "touch protected.txt",
          decision: "denied",
          riskLevel: "low",
          userAuthorization: "low",
          rationale: "Not requested.",
        },
        "/workspace",
      ),
    ).toMatchObject({
      type: "automaticApprovalReview",
      action: { type: "command", command: "touch protected.txt" },
      status: "denied",
      rationale: "Not requested.",
    });
    const citation = {
      entries: [{ path: "MEMORY.md", lineStart: 2, lineEnd: 4, note: "Convention." }],
      threadIds: [],
    };
    const moderation = {
      moderated: true,
      display: { mode: "hide", version: 1, replacement: { kind: "wellbeingPromptHelpline" } },
    } as const;
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "assistant_message",
        messageId: "reply",
        text: "Done.",
        streaming: false,
        memoryCitation: citation,
        moderation,
      }),
    ).toMatchObject({ type: "agentMessage", memoryCitation: citation, moderation });
    const read = {
      type: "read",
      command: "cat SKILL.md",
      name: "SKILL.md",
      path: "/w/SKILL.md",
    } as const;
    expect(
      projectAgentRuntimeItem({
        ...base,
        type: "command_execution",
        input: "cat SKILL.md",
        commandActions: [read],
      }),
    ).toMatchObject({ type: "commandExecution", commandActions: [read] });
  });
});

describe("Runtime context compaction", () => {
  const compaction = (
    overrides: Partial<Extract<AgentTurnItem, { type: "compaction" }>>,
  ): Extract<AgentTurnItem, { type: "compaction" }> => ({
    ...base,
    type: "compaction",
    driver: "codex",
    ...overrides,
  });

  test("keeps the Run's trigger and live start for the compaction row", () => {
    expect(projectAgentRuntimeItem(compaction({ trigger: "manual" }))).toEqual({
      type: "contextCompaction",
      id: "item",
      completed: true,
      source: "manual",
      startedAtMs: Date.parse(at),
    });
    expect(
      projectAgentRuntimeItem(compaction({ status: "running", completedAt: null })),
    ).toMatchObject({ completed: false, source: "automatic" });
  });
});

test("projects saved selected-text context even when the user sent no prose", async () => {
  const selection = { id: "selected", text: "Earlier response" };
  const prepared = prepareAgentMessage("", { text: "", selectedTextAttachments: [selection] });
  const canonical = projectAgentRuntimeItem(
    message({ text: prepared.text, context: prepared.context }),
  );
  if (!canonical) throw new Error("Expected selected-text message");
  const views = projectCodexCanonicalTurnItemViews({
    threadId: "parent",
    turnId: "parent-run",
    items: [canonical],
    observedAtMs: 1,
    turnStatus: "completed",
  });
  const entry = projectCodexItemViewToTranscriptEntry(views[0]!, "bootstrap", 1);
  expect(entry.markdownText).toBe("");
  expect(entry.textSelections?.selectedTextAttachments).toEqual([selection]);
});

describe("Runtime file changes", () => {
  const fileChange = (
    overrides: Partial<Extract<AgentTurnItem, { type: "file_change" }>>,
  ): Extract<AgentTurnItem, { type: "file_change" }> => ({
    ...base,
    type: "file_change",
    fileName: "/repo/src/app.ts",
    ...overrides,
  });
  const rows = (item: AgentTurnItem) => {
    const [view] = projectCodexCanonicalTurnItemViews({
      threadId: base.threadId,
      turnId: base.runId,
      items: [projectAgentRuntimeItem(item)!],
      observedAtMs: Date.parse(at),
      turnStatus: "completed",
    });
    return buildCodexFileChangePatchRows(view?.fileChange?.changes).map((row) => ({
      path: row.path,
      action: row.action,
      type: row.change.type,
      counts: row.summary && { additions: row.summary.additions, deletions: row.summary.deletions },
    }));
  };

  test("shows every recorded file with its own operation and measured lines", () => {
    expect(
      rows(
        fileChange({
          changes: [
            {
              operation: "modify",
              path: "/repo/src/app.ts",
              diff: "@@ -66,3 +66,4 @@\n   const a =\n-    old;\n+    new;\n+    more;\n   return a;\n",
              additions: 2,
              deletions: 1,
            },
            {
              operation: "add",
              path: "/repo/src/new.ts",
              diff: "one\ntwo\n",
              additions: 2,
              deletions: 0,
            },
            {
              operation: "move",
              oldPath: "/repo/src/old-name.ts",
              path: "/repo/src/new-name.ts",
              diff: "@@ -1 +1 @@\n-a\n+b\n",
              additions: 1,
              deletions: 1,
            },
            {
              operation: "delete",
              path: "/repo/src/gone.ts",
              diff: "bye\n",
              additions: 0,
              deletions: 1,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        path: "/repo/src/app.ts",
        action: "edit",
        type: "update",
        counts: { additions: 2, deletions: 1 },
      },
      {
        path: "/repo/src/new.ts",
        action: "create",
        type: "add",
        counts: { additions: 2, deletions: 0 },
      },
      {
        path: "/repo/src/old-name.ts",
        action: "edit",
        type: "update",
        counts: { additions: 1, deletions: 1 },
      },
      {
        path: "/repo/src/gone.ts",
        action: "delete",
        type: "delete",
        counts: { additions: 0, deletions: 1 },
      },
    ]);
  });

  test("keeps measured lines for a diff the Runtime withheld, and never invents an empty change", () => {
    expect(
      rows(
        fileChange({
          changes: [
            { operation: "modify", path: "/repo/src/app.ts", additions: 300, deletions: 12 },
          ],
        }),
      ),
    ).toEqual([
      {
        path: "/repo/src/app.ts",
        action: "edit",
        type: "nonRenderable",
        counts: { additions: 300, deletions: 12 },
      },
    ]);
    // An item recorded without its files names one file whose diff is unknown, not +0 -0.
    expect(rows(fileChange({}))).toEqual([
      { path: "/repo/src/app.ts", action: "edit", type: "nonRenderable", counts: null },
    ]);
  });

  test("prefers the lines the Runtime measured over a recount of the delivered diff", () => {
    // Past the inline parse budget a line scan would skip the removed `-- note` lines.
    const removed = Array.from({ length: 6_000 }, (_, index) =>
      index % 2 === 0 ? "--- note" : "-select 1;",
    );
    expect(
      rows(
        fileChange({
          changes: [
            {
              operation: "modify",
              path: "/repo/db/seed.sql",
              diff: `@@ -1,6000 +0,0 @@\n${removed.join("\n")}\n`,
              additions: 0,
              deletions: 6_000,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        path: "/repo/db/seed.sql",
        action: "edit",
        type: "update",
        counts: { additions: 0, deletions: 6_000 },
      },
    ]);
  });

  test("shows a failed edit's provider error where its diff would be", () => {
    const error = "String to replace not found";
    const expected = {
      type: "fileChange",
      status: "failed",
      changes: [
        { path: "/repo/src/app.ts", kind: { type: "update", move_path: null }, diff: error },
      ],
    };
    expect(projectAgentRuntimeItem(fileChange({ status: "failed", diffStr: error }))).toMatchObject(
      expected,
    );
    expect(
      projectAgentRuntimeItem(
        fileChange({
          status: "failed",
          diffStr: error,
          changes: [{ operation: "modify", path: "/repo/src/app.ts" }],
        }),
      ),
    ).toMatchObject(expected);
  });
});

describe("Runtime question history", () => {
  const question = {
    id: "choice",
    header: "Color",
    question: "Which color?",
    allowCustomAnswer: false,
    options: [{ label: "Blue", description: "Use blue" }],
  };
  const attachment = {
    type: "file",
    id: "file-answer",
    name: "answer.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  } as const;
  const request: Extract<AgentTurnItem, { type: "user_input_request" }> = {
    ...base,
    type: "user_input_request",
    requestId: "question-request",
    questions: [
      question,
      { ...question, id: "secret", question: "Private token?", isSecret: true },
    ],
    questionAnswer: {
      requestId: "question-request",
      answers: { choice: ["Blue", "Green"], secret: "private-token" },
      attachmentsByQuestionId: { choice: [attachment] },
    },
  };
  test("preserves completed questions, private metadata, answers and attachment history", () => {
    const canonical = projectAgentRuntimeItem(request)!;
    expect(canonical).toMatchObject({
      type: "userInputResponse",
      id: request.id,
      completed: true,
      answers: { choice: ["Blue", "Green"], secret: ["private-token"] },
      questionAnswer: request.questionAnswer,
    });
    const [view] = projectCodexCanonicalTurnItemViews({
      threadId: request.threadId,
      turnId: request.runId,
      turnStatus: "completed",
      items: [canonical],
      observedAtMs: 1,
    });
    const entry = projectCodexItemViewToTranscriptEntry(view!, "replay", 1);
    expect(entry.semanticKind).toBe("userInputResponse");
    expect(entry.markdownText).toBe("Asked 2 questions");
    expect(entry.userInputQuestions?.[0]?.isOther).toBe(false);
    expect(entry.userInputQuestions?.[1]?.isSecret).toBe(true);
    expect(entry.userInputAnswers).toEqual({
      choice: ["Blue", "Green"],
      secret: ["private-token"],
    });
    expect(entry.rawItem).toMatchObject({
      questionAnswer: { attachmentsByQuestionId: { choice: [attachment] } },
    });
  });
  test("projects the answering Agent and its Session into answered question history", () => {
    const answered = {
      ...request,
      questionAnswer: {
        ...request.questionAnswer!,
        respondedBy: { kind: "agent" as const, senderThreadId: "coordinator" },
      },
    };
    const canonical = projectAgentRuntimeItem(answered, "", {
      sessionId: "session",
      rootThreadId: "coordinator",
    })!;
    expect(canonical).toMatchObject({
      respondedBy: { kind: "agent", senderThreadId: "coordinator", senderSessionId: "session" },
    });
    const [view] = projectCodexCanonicalTurnItemViews({
      threadId: request.threadId,
      turnId: request.runId,
      items: [canonical],
      observedAtMs: 1,
      turnStatus: "completed",
    });
    const entry = projectCodexItemViewToTranscriptEntry(view!, "replay", 1);
    expect(entry.respondedBy).toEqual({
      kind: "agent",
      senderThreadId: "coordinator",
      senderSessionId: "session",
    });
    expect(entry.userInputAnswers).toEqual({
      choice: ["Blue", "Green"],
      secret: ["private-token"],
    });
  });

  test("keeps pending synchronous requests out of answered history", () => {
    const pending = {
      ...request,
      status: "waiting" as const,
      completedAt: null,
      questionAnswer: undefined,
    };
    expect(isAgentRuntimeItemHidden(pending)).toBe(true);
    expect(projectAgentRuntimeItem(pending)).toBeNull();
  });
});

test("Page reference-only messages project their chips without internal context markers", async () => {
  const pageReferences = [{ pageId: "page-a", titleSnapshot: "Plan", selectedBlockIds: ["b"] }];
  const prepared = prepareAgentMessage("", { text: "", pageReferences });
  const canonical = projectAgentRuntimeItem(
    message({ text: prepared.text, context: prepared.context }),
  );
  if (!canonical) throw new Error("Expected Page reference message");
  const views = projectCodexCanonicalTurnItemViews({
    threadId: "parent",
    turnId: "parent-run",
    items: [canonical],
    observedAtMs: 1,
    turnStatus: "completed",
  });
  const entry = projectCodexItemViewToTranscriptEntry(views[0]!, "bootstrap", 1);
  expect(entry.markdownText).toBe("");
  expect(entry.pageReferences).toEqual(pageReferences);
});

test("a delegated asynchronous answer resolves its parent conversation within the Session", () => {
  const canonical = projectAgentRuntimeItem(
    message({
      questionReplies: {
        replies: [{ questionId: "color", question: "Which color?", answer: "Blue" }],
      },
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: "parent-child",
      respondedBy: { kind: "agent", senderThreadId: "parent-child" },
    }),
    "",
    { sessionId: "root-session", rootThreadId: "root", parentThreadId: "parent-child" },
  );
  expect(canonical).toMatchObject({
    respondedBy: { kind: "agent", senderThreadId: "parent-child", senderSessionId: "root-session" },
  });
});

describe("Runtime pending approval projection", () => {
  test.each(["command", "file-read", "file-change", "permission", "mcp-elicitation"] as const)(
    "retains %s semantics and exact Run identity",
    async (kind) => {
      const { projectAgentPendingApproval, projectAgentRuntimeRequest } =
        await import("./agent-runtime-transcript-projection");
      const item: AgentTurnItem = {
        ...base,
        type: "approval_request",
        requestId: "request",
        requestKind: kind,
        status: "waiting",
        runId: null,
        prompt: "Read /private",
        reason: "Needs access",
        appName: "App",
        fullAccessOverride: "ask_rule",
        options: [{ decision: "decline", label: "Deny", warning: "Caution" }],
      };
      const request = {
        id: "request",
        nodeId: "approval-node",
        providerTurnId: null,
        nativeRequestRef: null,
        kind,
        status: "pending" as const,
        responseCapability: {
          type: "live" as const,
          providerSessionId: "session",
          supportsFeedback: true,
        },
        createdAt: at,
        resolvedAt: null,
      };
      expect(projectAgentPendingApproval(item, request)).toMatchObject({
        requestId: "request",
        runId: null,
        kind,
        detail: "Read /private",
        reason: "Needs access",
        appName: "App",
        options: [{ decision: "decline", label: "Decline", warning: "Caution" }],
        fullAccessOverride: "ask_rule",
        live: true,
        supportsFeedback: true,
      });
      expect(
        projectAgentPendingApproval(
          { ...item, runId: "run" },
          {
            ...request,
            responseCapability: { type: "runtime", attemptId: "attempt" },
          },
        ),
      ).toMatchObject({ live: true, runId: "run", supportsFeedback: false });
      expect(projectAgentRuntimeRequest(item, "project", null)).toBeNull();
      expect(projectAgentPendingApproval(item, { ...request, status: "resolved" })).toBeNull();
      expect(
        projectAgentPendingApproval(item, {
          ...request,
          responseCapability: { type: "not_resumable", reason: "Lost process" },
        }),
      ).toMatchObject({ live: false, supportsFeedback: false });
      expect(projectAgentPendingApproval({ ...item, status: "completed" }, request)).toBeNull();
    },
  );
});

test("suppresses the exact waiting action while preserving unrelated and completed tool rows", async () => {
  const { agentApprovalSuppressesItem } = await import("./agent-runtime-transcript-projection");
  const approval: Extract<AgentTurnItem, { type: "approval_request" }> = {
    ...base,
    id: "approval",
    type: "approval_request",
    status: "waiting",
    requestId: "request",
    requestKind: "command",
    nativeItemRef: { driver: "codex", nativeId: "tool", strength: "strong" },
    providerTurnId: "native-turn",
    providerThreadId: "native-thread",
  };
  const item: AgentTurnItem = {
    ...approval,
    id: "tool",
    type: "command_execution",
    status: "running",
    input: "pwd",
  };
  expect(agentApprovalSuppressesItem(approval, item)).toBe(true);
  expect(agentApprovalSuppressesItem(approval, { ...item, status: "completed" })).toBe(false);
  // A declined action never ran as shown; its approval's in-place record replaces the row.
  expect(
    agentApprovalSuppressesItem(
      { ...approval, status: "cancelled", decision: "decline" },
      { ...item, status: "cancelled" },
    ),
  ).toBe(true);
  expect(
    agentApprovalSuppressesItem(
      { ...approval, status: "completed", decision: "accept" },
      { ...item, status: "completed" },
    ),
  ).toBe(false);
  expect(
    agentApprovalSuppressesItem(approval, { ...item, providerTurnId: "replacement-turn" }),
  ).toBe(false);
  expect(agentApprovalSuppressesItem(approval, { ...item, nativeItemRef: null })).toBe(false);
  expect(
    agentApprovalSuppressesItem(
      { ...approval, nativeItemRef: null, parentItemId: item.id },
      { ...item, nativeItemRef: null },
    ),
  ).toBe(true);
});

test("runtime heartbeat shows instructions, uses the scheduled identity and copies only reply prose", () => {
  const prompt = buildAutomationHeartbeatPrompt(
    { id: "envelope-id", prompt: "Check the queue" },
    Date.parse(at),
  );
  const envelope =
    "<heartbeat><decision>NOTIFY</decision><message>Queue needs attention</message></heartbeat>";
  const assistant = {
    ...base,
    id: "reply",
    type: "assistant_message",
    messageId: "reply",
    text: "Three entries are stuck.\n" + envelope,
    streaming: false,
  } as const;
  const user = projectAgentRuntimeItem(message({ text: prompt, scheduledTaskId: "scheduled-id" }));
  const reply = projectAgentRuntimeItem(assistant);
  const streamingReply = projectAgentRuntimeItem({
    ...assistant,
    text: "Three entries are stuck.\n<heartb",
    streaming: true,
  });
  const views = projectCodexCanonicalTurnItemViews({
    threadId: base.threadId,
    turnId: base.runId,
    items: [user!, reply!],
    observedAtMs: Date.parse(at),
    turnStatus: "completed",
  });
  expect(views[0]).toMatchObject({
    markdownText: "Check the queue",
    userMessageOrigin: { kind: "automation", automationId: "scheduled-id" },
    rawItem: { content: [{ text: prompt }] },
  });
  expect(views[1]).toMatchObject({
    markdownText: "Three entries are stuck.",
    heartbeatReply: { decision: "NOTIFY", message: "Queue needs attention" },
    rawItem: { text: assistant.text },
  });
  expect(
    projectCodexCanonicalTurnItemViews({
      threadId: base.threadId,
      turnId: base.runId,
      items: [streamingReply!],
      observedAtMs: Date.parse(at),
      turnStatus: "inProgress",
    })[0]?.markdownText,
  ).toBe("Three entries are stuck.");

  const entries = views.map((view, index) =>
    projectCodexItemViewToTranscriptEntry(view, "replay", index),
  );
  const model = buildTurnRenderModel({
    turn: {
      threadId: base.threadId,
      turnId: base.runId,
      status: "completed",
      items: entries,
      itemIds: entries.map((item) => item.itemId),
    },
    requests: [],
    isLatestTurn: true,
    isStreamingTurn: false,
  });
  const block = model.blocks.find((item) => item.type === "assistantMessage");
  expect(
    block && "assistantMessageActions" in block && block.assistantMessageActions?.copyText,
  ).toBe("Three entries are stuck.");
  expect(model.searchUnits.map((unit) => unit.text)).toEqual([
    "Check the queue",
    "Three entries are stuck.",
  ]);
});
