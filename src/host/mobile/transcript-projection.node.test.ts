import type { AgentSnapshot, AgentTurnItem } from "@nodex/agent-runtime/contracts";
import type { ThreadItem } from "@nodex/codex-app-server-protocol/v2";
import type { ChatItem, ChatSnapshot } from "@nodex/mobile-protocol";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import { makeStepNaming } from "./step-names";
import {
  approvalOptions,
  boundChatItem,
  chatItemId,
  chatPatch,
  parseChatItemId,
  projectNativeItem,
  projectRequests,
  runtimeItemProjector,
  runtimeActivity,
  transcriptWindow,
  utf8Tail,
} from "./transcript-projection";

const projectRuntimeItem = runtimeItemProjector("posix", true);
import type { MobileProviders } from "./agent-model";
import { parseAttachmentRef } from "./files";

const at = "2026-11-04T12:00:00.000Z";
const base = {
  id: "item",
  threadId: "thread",
  runId: "run",
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
} as const;

const assistant = (id: string, text: string): ChatItem => ({
  kind: "assistant",
  id,
  at,
  text,
  streaming: true,
  truncated: false,
  unavailableImages: [],
});
const snapshot = (items: ChatItem[]): ChatSnapshot => ({
  sessionId: "chat",
  revision: 0,
  title: "Title",
  projectName: null,
  items,
  historyCursor: null,
  state: {
    status: "running",
    activeRunId: "run",
    queuedCount: 0,
    requests: [],
    agentLabel: null,
    agent: null,
    agentSwitch: null,
    sendBlockedReason: null,
    stopBlockedReason: null,
    archived: false,
    settledAt: null,
    canManage: true,
  },
});

describe("Mobile transcript", () => {
  test.each([
    [{ ...base, type: "command_execution", input: "echo hi", output: "hi" }, "command"],
    [{ ...base, type: "file_change", fileName: "a.md", diffStr: "+ added" }, "file"],
    [{ ...base, type: "file_search", pattern: "notes" }, "search"],
    [{ ...base, type: "web_search", patterns: ["notes"] }, "web"],
    [
      { ...base, type: "dynamic_tool", toolName: "read_page", input: {}, output: { id: 3 } },
      "tool",
    ],
    [
      {
        ...base,
        type: "subagent",
        subagentId: "child",
        childThreadId: "child-thread",
        driver: "codex",
        providerInstanceId: "codex",
        origin: "app_owned",
        prompt: "Read the Page",
        result: "Done",
      },
      "agent",
    ],
    [
      {
        ...base,
        type: "todo_list",
        planId: "plan",
        steps: [{ id: "a", text: "A", status: "running" }],
      },
      "plan",
    ],
  ] as const)("projects a work category", (item, category) => {
    expect(projectRuntimeItem("chat", item satisfies AgentTurnItem)).toMatchObject({
      kind: "activity",
      category,
      at,
    });
  });

  test("a message reads as arriving only while its own run is live", () => {
    const message = {
      ...base,
      type: "assistant_message",
      messageId: "message",
      text: "Half a repl",
      streaming: true,
    } satisfies AgentTurnItem;
    const streaming = (activeRunId: string | null) =>
      projectRuntimeItem("chat", message, undefined, undefined, { activeRunId });
    expect(streaming(message.runId)).toMatchObject({ kind: "assistant", streaming: true });
    expect(streaming("the-run-that-resumed-it")).toMatchObject({ streaming: false });
    expect(streaming(null)).toMatchObject({ streaming: false });
  });

  test("preserves queued messages and inherited item coordinates", () => {
    const item = projectRuntimeItem(
      "chat",
      {
        ...base,
        type: "user_message",
        createdBy: "user",
        creationSource: "mobile",
        inputIntent: "queued_turn",
        messageId: "message",
        text: "Read this file first, then answer.",
        mods: { written: "Read this", changes: [] },
        attachments: [],
      },
      "ancestor",
      "source-item",
      { queued: true },
    );
    expect(item).toMatchObject({
      kind: "user",
      messageId: "message",
      text: "Read this",
      queued: true,
      files: [],
    });
    if (!item) throw new Error("A user message is always shown");
    expect(parseChatItemId(item.id)).toEqual(["ancestor", "source-item", null]);
    expect(parseChatItemId(item.id + "=")).toBeNull();
    expect(chatItemId("ancestor", "source-item")).toBe(item.id);
  });

  test("keeps valid UTF-8 tails and makes the older window resumable", () => {
    expect(utf8Tail("a🙂b", 4)).toEqual({ text: "b", truncated: true });
    expect(utf8Tail("a🙂b", 5)).toEqual({ text: "🙂b", truncated: true });
    const rows = Array.from({ length: 100 }, (_, index) => ({
      item: assistant(String(index), "a"),
      cursor: String(index),
    }));
    const small = transcriptWindow(rows, false);
    expect(small.items).toHaveLength(80);
    expect(small.items[0]?.id).toBe("79");
    expect(small.items.at(-1)?.id).toBe("0");
    expect(small.historyCursor).toBe("79");
    // Steps the phone leaves out still lead to what came before them.
    const hidden = rows.map(({ cursor }) => ({ item: null, cursor }));
    expect(transcriptWindow(hidden, true)).toEqual({ items: [], historyCursor: "99" });
    expect(transcriptWindow(hidden, false)).toEqual({ items: [], historyCursor: null });
    const large = transcriptWindow(
      rows.map((row) => ({
        ...row,
        item: assistant(row.item.id, "a".repeat(80 * 1024) + "tail"),
      })),
      false,
    );
    expect(large.items).toHaveLength(3);
    expect(large.historyCursor).toBe("2");
    expect(large.items[0]).toMatchObject({ kind: "assistant", truncated: true });
    expect(Buffer.byteLength(JSON.stringify(large.items))).toBeLessThan(256 * 1024);
    const command = projectRuntimeItem("chat", {
      ...base,
      type: "command_execution",
      input: "echo",
      output: "x".repeat(4096) + "tail",
    });
    if (!command) throw new Error("A command is always shown");
    expect(boundChatItem(command)).toMatchObject({
      outputTruncated: true,
      output: expect.stringMatching(/tail$/u),
    });
  });

  test("appends a UTF-16 suffix and upserts after replacement or settlement", () => {
    const previous = snapshot([assistant("item", "🙂")]);
    const added = assistant("item", "🙂 more");
    expect(chatPatch(previous, snapshot([added]))).toEqual([
      { op: "append", itemId: "item", offset: 2, text: " more" },
    ]);
    const replaced = assistant("item", "Different");
    expect(chatPatch(previous, snapshot([replaced]))).toEqual([{ op: "upsert", item: replaced }]);
    const done = { ...added, streaming: false };
    expect(chatPatch(previous, snapshot([done]))).toEqual([{ op: "upsert", item: done }]);
  });

  test("preserves provider option identities and elevates a pending approval", () => {
    const options = approvalOptions({
      ...base,
      type: "approval_request",
      requestId: "request",
      requestKind: "command",
      options: [
        { label: "Allow once", decision: "accept", optionId: "once" },
        { label: "Allow this workspace", decision: "accept", optionId: "workspace" },
      ],
    });
    expect(options.map(({ optionId }) => optionId)).toEqual(["once", "workspace"]);
    expect(options[0]?.id).not.toBe(options[1]?.id);
    expect(
      runtimeActivity({
        sessionId: "chat",
        threadId: "thread",
        status: "running",
        activeRunId: "run",
        pendingRequestCount: 1,
        approvalPrompt: "Run git status?",
        backgroundTasks: [],
        providerInstanceId: "agent",
        model: "model",
        updatedAt: at,
      }),
    ).toEqual({
      sessionId: "chat",
      status: "waiting",
      pendingRequestCount: 1,
      attention: "Run git status?",
      progress: null,
    });
  });
});

describe("what a step says it did", () => {
  const cwd = "/work/repo";
  const step = (item: Record<string, unknown>) => {
    const projected = projectRuntimeItem(
      "chat",
      { ...base, ...item } as AgentTurnItem,
      undefined,
      undefined,
      { cwd },
    );
    if (projected?.kind !== "activity") throw new Error("Expected a step");
    return projected;
  };
  const command = (input: string, rest: Record<string, unknown> = {}) =>
    step({ type: "command_execution", input, ...rest });
  const tool = (toolName: string, input: unknown, rest: Record<string, unknown> = {}) =>
    step({ type: "dynamic_tool", toolName, input, ...rest });

  test("a command is named by what ran, on one line, and kept whole in its detail", () => {
    const script = `cd ${cwd} && vp test run \\\n  --config config/vitest.ts`;
    expect(command(script, { exitCode: 0 })).toMatchObject({
      title: "Ran vp test run \\ --config config/vitest.ts",
      detail: script,
      action: { type: "command", line: "vp test run \\ --config config/vitest.ts", exitCode: 0 },
    });
    // The shell a provider wraps a command in is not what the Agent ran.
    expect(command("/bin/zsh -lc 'git status'").title).toBe("Ran git status");
    // Another folder changes what the command means, so it stays.
    expect(command("cd /elsewhere && ls").title).toBe("Ran cd /elsewhere && ls");
  });

  test.each([
    ["running", {}, "Running npm test", "running"],
    ["completed", { exitCode: 1 }, "Command failed (npm test)", "failed"],
    ["failed", {}, "Command failed (npm test)", "failed"],
    ["interrupted", {}, "Stopped npm test", "declined"],
  ])("a %s command says how it went", (status, rest, title, shown) => {
    expect(command("npm test", { status, ...rest })).toMatchObject({ title, status: shown });
  });

  test("a command that only looked around reads as what it looked at", () => {
    const commandActions = [
      { type: "read", command: "sed a.ts", name: "a.ts", path: "src/a.ts" },
      { type: "read", command: "sed a.ts", name: "a.ts", path: "src/a.ts" },
      { type: "search", command: "rg x", query: "x", path: `${cwd}/docs` },
      { type: "listFiles", command: "ls", path: "/other/place/for/files" },
    ];
    expect(command("sed a.ts; rg x docs", { commandActions })).toMatchObject({
      title: "Read a.ts, searched for x in docs, listed files in …/for/files",
      detail: "sed a.ts; rg x docs",
      action: { type: "explore", subjects: ["read", "read", "search", "list"] },
    });
    expect(
      command("cat a.ts && npm test", {
        commandActions: [commandActions[0], { type: "unknown", command: "npm test" }],
      }).title,
    ).toBe("Ran cat a.ts && npm test");
  });

  test("a Skill an Agent reads is named as the Skill", () => {
    const path = `${cwd}/.agents/skills/design-guidelines/SKILL.md`;
    expect(
      command(`cat ${path}`, {
        commandActions: [{ type: "read", command: `cat ${path}`, name: "SKILL.md", path }],
      }),
    ).toMatchObject({
      title: "Loaded the Design Guidelines Skill",
      action: { type: "explore", subjects: ["skill"] },
    });
  });

  test("what a command wrote reads as its terminal left it", () => {
    const item = command("build", { output: "\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\ndone" });
    expect(item.output).toBe("ok\n100%\ndone");
  });

  test("an edit names its files and measures them, with diffs only in the opened step", () => {
    const item = step({
      type: "file_change",
      fileName: "a.ts",
      changes: [
        { operation: "add", path: `${cwd}/src/new.ts`, diff: "one\ntwo\n" },
        {
          operation: "modify",
          path: "src/a.ts",
          diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y",
          additions: 1,
          deletions: 1,
        },
      ],
    });
    expect(item).toMatchObject({
      title: "Edited 2 files",
      output: null,
      action: {
        type: "edit",
        files: [
          { path: "src/new.ts", change: "add", additions: 2, deletions: 0, diff: "+one\n+two" },
          { path: "src/a.ts", change: "edit", additions: 1, diff: "@@ -1 +1 @@\n-x\n+y" },
        ],
        lines: { additions: 3, deletions: 1 },
      },
    });
    // A folder at the root of a disk is one a path can be inside too.
    const atRoot = projectRuntimeItem(
      "chat",
      {
        ...base,
        type: "file_change",
        fileName: "a.ts",
        changes: [{ operation: "add", path: "/src/a.ts", diff: "one" }],
      } as unknown as AgentTurnItem,
      undefined,
      undefined,
      { cwd: "/" },
    );
    expect(atRoot).toMatchObject({ action: { files: [{ path: "src/a.ts" }] } });
    const bounded = boundChatItem(item);
    expect(bounded).toMatchObject({
      action: {
        files: [
          { additions: 2, diff: null },
          { additions: 1, diff: null },
        ],
      },
    });
  });

  test.each([
    [{ operation: "add", path: "src/a.ts" }, "completed", "Created a.ts"],
    [{ operation: "delete", path: "src/a.ts" }, "completed", "Deleted a.ts"],
    [{ operation: "modify", path: "src/a.ts" }, "running", "Editing a.ts"],
    [{ operation: "modify", path: "src/a.ts" }, "cancelled", "Didn't edit a.ts"],
    [
      { operation: "move", oldPath: "src/a.ts", path: "src/b.ts" },
      "completed",
      "Moved a.ts to b.ts",
    ],
    [
      { operation: "move", oldPath: "src/a.ts", path: "lib/a.ts" },
      "completed",
      "Moved a.ts to lib",
    ],
  ])("one file's change says what happened to it: %o", (change, status, title) => {
    expect(step({ type: "file_change", fileName: "a.ts", status, changes: [change] }).title).toBe(
      title,
    );
  });

  test("a failed edit says why instead of showing a diff it never made", () => {
    expect(
      step({
        type: "file_change",
        fileName: "src/a.ts",
        status: "failed",
        diffStr: "String to replace not found",
      }),
    ).toMatchObject({
      title: "Couldn't edit a.ts",
      output: "String to replace not found",
      action: { files: [{ path: "src/a.ts", diff: null }] },
    });
  });

  test("a web search lists the pages it found, and a page read by its address is named", () => {
    const results = [
      { type: "text_result", url: "https://example.com/release", title: "Release [notes]" },
      { url: "https://example.com/preview", snippet: "Page contents" },
    ];
    expect(step({ type: "web_search", patterns: ["release notes"], results })).toMatchObject({
      title: "Searched the web for release notes",
      output: "- [Release \\[notes\\]](<https://example.com/release>) · example.com",
      outputFormat: "markdown",
    });
    expect(
      step({
        type: "web_search",
        patterns: ["https://www.example.com/docs/"],
        results: [{ snippet: "Page contents" }],
      }),
    ).toMatchObject({ title: "Read example.com/docs", output: "Page contents" });
    expect(
      projectNativeItem("session", "thread", "turn", {
        type: "webSearch",
        id: "search",
        query: "release notes",
        action: null,
        results,
      }),
    ).toMatchObject({ category: "web", title: "Searched the web for release notes" });
  });

  test("a plan counts what is done and is never itself under way", () => {
    expect(
      step({
        type: "todo_list",
        status: "running",
        steps: [
          { id: "a", text: "Explore", status: "completed" },
          { id: "b", text: "Build", status: "running" },
          { id: "c", text: "Check", status: "pending" },
        ],
      }),
    ).toMatchObject({
      title: "Steps · 1 of 3 done",
      status: "done",
      output: "- [x] Explore\n- [ ] **Build**\n- [ ] Check",
    });
  });

  test("a proposed plan reads as the reply it is", () => {
    const plan = { ...base, type: "proposed_plan", planId: "plan", markdown: "## Steps" } as const;
    expect(projectRuntimeItem("chat", { ...plan, streaming: false })).toMatchObject({
      kind: "assistant",
      text: "## Steps",
    });
  });

  test("an Agent's own reading tools are named by what they looked at", () => {
    expect(tool("Read", { file_path: `${cwd}/src/a.ts` }, { output: "text" })).toMatchObject({
      category: "search",
      title: "Read a.ts",
      detail: `${cwd}/src/a.ts`,
      output: "text",
      action: { type: "explore", subjects: ["read"] },
    });
    expect(tool("Grep", { pattern: "foo", path: `${cwd}/src` }).title).toBe(
      "Searched for foo in src",
    );
  });

  test("a Nodex tool says what it did, and opens on the text it read", () => {
    const output = {
      resource: { type: "page", id: "page-1", title: { markdown: "Release plan" } },
      content: { format: "markdown", markdown: "# Ship it" },
    };
    const read = { output: [{ type: "text", text: JSON.stringify(output) }] };
    expect(tool("mcp__nodex_app__fetch", { id: "page-1" }, read)).toMatchObject({
      title: "Read “Release plan”",
      output: "# Ship it",
      outputFormat: "markdown",
      action: { type: "tool", source: null, subject: "page", repeat: "Read {count} pages" },
    });
  });

  it.effect("a Page a step acted on goes by the name it has now, read once for every step", () =>
    Effect.gen(function* () {
      const names: Record<string, string> = { "page-1": "Release plan" };
      const reads: string[] = [];
      const named = makeStepNaming((reference) =>
        Effect.sync(() => {
          const id = reference.kind === "page" ? reference.pageId : reference.sessionId;
          reads.push(id);
          return names[id] ?? null;
        }),
      );
      const update = (pageId: string) =>
        named((known) =>
          projectRuntimeItem(
            "chat",
            {
              ...base,
              type: "dynamic_tool",
              toolName: "mcp__nodex_app__update_page",
              input: { pageId, body: { kind: "replace", markdown: "Done" } },
            } as AgentTurnItem,
            undefined,
            undefined,
            { names: known },
          ),
        );
      expect(yield* update("page-1")).toMatchObject({ title: "Updated “Release plan”" });
      // A Page its Member cannot read is never named by its identity.
      expect(yield* update("page-2")).toMatchObject({ title: "Updated page" });
      expect(yield* update("page-1")).toMatchObject({ title: "Updated “Release plan”" });
      expect(reads).toEqual(["page-1", "page-2"]);
    }),
  );

  test("calls another row already accounts for are left out", () => {
    const call = (toolName: string, status = "completed") =>
      projectRuntimeItem("chat", {
        ...base,
        type: "dynamic_tool",
        toolName,
        input: {},
        status,
      } as AgentTurnItem);
    expect(call("mcp__nodex_app__task_wait")).toBeNull();
    expect(call("mcp__nodex_app__delegate_task")).toBeNull();
    expect(call("mcp__nodex_app__delegate_task", "failed")).not.toBeNull();
  });

  test("an integration's call leads with the integration", () => {
    const mcpToolCall = {
      type: "mcpToolCall",
      id: "call",
      server: "linear",
      tool: "list_issues",
      status: "completed",
      arguments: { query: "login bug" },
      result: { content: [{ type: "text", text: "[]" }] },
      error: null,
    };
    expect(tool("mcp__linear__list_issues", { query: "login bug" }, { mcpToolCall })).toMatchObject(
      {
        title: "Linear · List issues · login bug",
        detail: '{\n  "query": "login bug"\n}',
        action: { type: "tool", source: "Linear" },
      },
    );
    expect(
      projectNativeItem("session", "thread", "turn", {
        ...mcpToolCall,
        environmentId: null,
        appContext: null,
        mcpAppUi: null,
        pluginId: null,
        readOnlyHint: null,
        durationMs: 1200,
      } as ThreadItem),
    ).toMatchObject({ title: "Linear · List issues · login bug", durationMs: 1200 });
  });

  test("an integration's call reads as under way until it ends", () => {
    const run = (status: string, reported: string) =>
      tool(
        "mcp__node_repl__js",
        { code: "1" },
        {
          status,
          mcpToolCall: {
            type: "mcpToolCall",
            id: "call",
            server: "node_repl",
            tool: "js",
            status: reported,
            arguments: { code: "1" },
            result: null,
            error: null,
          },
        },
      ).title;
    expect(run("running", "inProgress")).toBe("Running JavaScript");
    expect(run("completed", "completed")).toBe("Ran JavaScript");
  });

  test("a preparation notice is not a command anyone ran", () => {
    expect(
      projectRuntimeItem("chat", {
        ...base,
        type: "command_execution",
        title: "Preparing the worktree",
        input: "worktree",
        noticeCode: "worktree",
      }),
    ).toMatchObject({ kind: "notice", tone: "info", text: "Preparing the worktree" });
  });
});

describe("a step's pictures", () => {
  const PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGPQzrkJRwzEcQBLchcBrdrRDQAAAABJRU5ErkJggg==";
  const tool = (fields: Record<string, unknown>) =>
    ({
      ...base,
      id: "tool-item",
      threadId: "fork",
      type: "dynamic_tool",
      toolName: "screenshot",
      input: {},
      ...fields,
    }) as AgentTurnItem;
  const project = (item: AgentTurnItem) => {
    const projected = projectRuntimeItem("chat", item, "source-thread", "source-item");
    if (projected?.kind !== "activity") throw new Error("A tool call is a step");
    return projected;
  };
  const located = (images: readonly { ref: string }[]) =>
    images.map(({ ref }) => parseAttachmentRef(ref));

  const returned = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      attachmentId: `tool-result:${index + 1}`,
      mimeType: "image/png",
    }));

  test("a tool's returned pictures are named as every Runtime read lists them, never as text", () => {
    const screenshot = "A".repeat(2 * 1024 * 1024);
    // A full read still holds the bytes; the Runtime names the pictures it would serve.
    const step = project(
      tool({
        mcpToolCall: {
          type: "mcpToolCall",
          id: "call",
          server: "browser",
          tool: "screenshot",
          status: "completed",
          arguments: {},
          result: {
            content: [
              { type: "text", text: "Captured the page." },
              { type: "image", data: screenshot, mimeType: "image/png" },
            ],
            structuredContent: null,
          },
        },
        resultImages: returned(1),
      }),
    );
    expect(step).toMatchObject({ category: "tool", title: "Browser · Screenshot" });
    expect(step.output).toBe("Captured the page.");
    expect(step.images).toEqual([
      { ref: expect.any(String), name: "Tool output", mimeType: "image/png", size: null },
    ]);
    // The host's attachment owner reads the recorded block at that position, for the Member.
    expect(located(step.images)).toEqual([
      ["chat", "source-thread", "source-item", "tool-result:1"],
    ]);
    expect(Buffer.byteLength(JSON.stringify(step))).toBeLessThan(4 * 1024);
  });

  test("a transcript window names a few of a step's pictures, and the opened step the rest", () => {
    // A window item has no output, only the names.
    const step = project(tool({ outputOmitted: true, resultImages: returned(12) }));
    expect(located(step.images).map((locator) => locator?.[3])).toEqual(
      returned(8).map(({ attachmentId }) => attachmentId),
    );
    const windowed = boundChatItem(step);
    if (windowed.kind !== "activity") throw new Error("A step stays a step");
    expect(located(windowed.images).map((locator) => locator?.[3])).toEqual([
      "tool-result:1",
      "tool-result:2",
      "tool-result:3",
      "tool-result:4",
    ]);
    expect(step.output).toBeNull();
  });

  test("a picture an Agent viewed shows the copy it kept, in the window as in the step", () => {
    const copy = {
      type: "image",
      id: "viewed-copy",
      name: "chart.png",
      mimeType: "image/png",
      sizeBytes: 68,
    };
    const viewed = tool({
      toolName: "Read",
      title: "Read chart.png",
      viewedImagePath: "/Users/someone/original.png",
      resultImages: returned(1),
      attachments: [
        copy,
        { type: "file", id: "notes", name: "notes.txt", mimeType: "text/plain", sizeBytes: 3 },
      ],
    });
    const full = project({
      ...viewed,
      output: [{ type: "image", data: PNG, mimeType: "image/png" }],
    } as AgentTurnItem);
    // A transcript window carries no tool output; the copy is the item's own attachment.
    const window = project({ ...viewed, outputOmitted: true } as AgentTurnItem);
    for (const step of [full, window]) {
      expect(step).toMatchObject({
        category: "image",
        imageAction: "view",
        title: "Viewed chart.png",
      });
      expect(step.images).toEqual([
        { ref: expect.any(String), name: "chart.png", mimeType: "image/png", size: 68 },
      ]);
      expect(located(step.images)).toEqual([
        ["chat", "source-thread", "source-item", "viewed-copy"],
      ]);
    }
    expect(window.output).toBeNull();
  });

  test("a missing inspected picture keeps its description and the reason it is unavailable", () => {
    const viewedImagePath = String.raw`C:\gone\chart.png`;
    const unavailableImages = [
      { name: "chart.png", sourcePath: viewedImagePath, reason: "source_missing" },
    ];
    expect(project(tool({ toolName: "Read", viewedImagePath, unavailableImages }))).toMatchObject({
      category: "image",
      imageAction: "view",
      title: "Viewed chart.png",
      images: [],
      unavailableImages: [{ name: "chart.png", reason: "Its original file is missing." }],
    });
    expect(
      project(
        tool({
          toolName: "imageView",
          unavailableImages: [{ ...unavailableImages[0], name: "" }],
        }),
      ),
    ).toMatchObject({ category: "image", imageAction: "view", title: "Viewed an image" });
  });

  test("a file read without an inspected picture keeps its title and any tool result pictures", () => {
    const step = project(
      tool({
        toolName: "Read",
        title: "Read notes.txt",
        viewedImagePath: "/tmp/notes.txt",
        resultImages: returned(1),
      }),
    );
    expect(step).toMatchObject({ category: "tool", title: "Read notes.txt" });
    expect(step.imageAction).toBeUndefined();
    expect(step.images).toMatchObject([{ name: "Tool output" }]);
    expect(located(step.images)).toEqual([
      ["chat", "source-thread", "source-item", "tool-result:1"],
    ]);
  });

  test.each([
    ["running", "running", "Generating image"],
    ["completed", "done", "Generated image"],
    ["failed", "failed", "Couldn't generate image"],
  ])("a Runtime image generation step reads as %s", (status, projectedStatus, title) => {
    const step = project(
      tool({
        toolName: "imageGeneration",
        status,
        input: { prompt: "A lighthouse at dusk" },
        attachments:
          status === "completed"
            ? [
                {
                  type: "image",
                  id: "generated-copy",
                  name: "lighthouse.png",
                  mimeType: "image/png",
                  sizeBytes: 68,
                },
              ]
            : [],
        resultImages: returned(1),
      }),
    );
    expect(step).toMatchObject({
      category: "image",
      imageAction: "generate",
      title,
      status: projectedStatus,
      detail: "A lighthouse at dusk",
      images: status === "completed" ? [{ name: "Generated image" }] : [],
    });
    expect(located(step.images)).toEqual(
      status === "completed" ? [["chat", "source-thread", "source-item", "generated-copy"]] : [],
    );
  });

  test("a result whose shape matters keeps it, without the picture's bytes", () => {
    const step = project(
      tool({
        output: {
          content: [{ type: "image", data: PNG, mimeType: "image/png" }],
          structuredContent: { width: 4 },
        },
      }),
    );
    expect(JSON.parse(step.output ?? "null")).toEqual({ width: 4 });
    // The attachment owner reads only an MCP result or a list of blocks, so none is offered.
    expect(step.images).toEqual([]);
  });
});

describe("a connected conversation's pictures", () => {
  const PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGPQzrkJRwzEcQBLchcBrdrRDQAAAABJRU5ErkJggg==";
  const project = (item: Record<string, unknown>, runId: string | null = "run") =>
    projectNativeItem("chat", "codex-thread", runId, item as unknown as ThreadItem);
  const located = (images: readonly { ref: string }[]) =>
    images.map(({ ref }) => parseAttachmentRef(ref) ?? ref);

  test("its desktop reads the pictures a message carries, by their place in it", () => {
    const message = project({
      type: "userMessage",
      id: "message",
      content: [
        { type: "text", text: "Compare these", text_elements: [] },
        { type: "localImage", path: "/Users/someone/Desktop/before.png" },
        { type: "image", url: `data:image/png;base64,${PNG}` },
        { type: "image", url: "https://example.test/after.png" },
        { type: "localImage", path: "screens/relative.png" },
      ],
    });
    if (message.kind !== "user") throw new Error("A message is a message");
    expect(message.messageId).toBeNull();
    expect(message.text).toBe("Compare these");
    expect(located(message.files)).toEqual([
      ["chat", "codex-thread", "message", "input:1", "run"],
      ["chat", "codex-thread", "message", "input:2", "run"],
      "https://example.test/after.png",
    ]);
    expect(message.files.map(({ name }) => name)).toEqual([
      "before.png",
      "Attached image",
      "Attached image",
    ]);
    expect(message.unavailableImages).toEqual([
      { name: "relative.png", reason: "This picture isn't saved where the desktop can read it." },
    ]);
  });

  test("a step shows what the Agent viewed, generated or got back, never as text", () => {
    const viewed = project({ type: "imageView", id: "view", path: "/tmp/chart.png" });
    expect(viewed).toMatchObject({
      kind: "activity",
      category: "image",
      imageAction: "view",
      title: "Viewed chart.png",
      detail: "/tmp/chart.png",
      images: [{ name: "chart.png" }],
    });
    if (viewed.kind !== "activity") throw new Error("A view is a step");
    expect(located(viewed.images)).toEqual([["chat", "codex-thread", "view", "image", "run"]]);

    const returned = project({
      type: "mcpToolCall",
      id: "call",
      server: "browser",
      tool: "screenshot",
      status: "completed",
      arguments: {},
      result: {
        content: [
          { type: "text", text: "Captured." },
          { type: "image", data: PNG.repeat(4096), mimeType: "image/png" },
        ],
        structuredContent: null,
      },
      error: null,
    });
    if (returned.kind !== "activity") throw new Error("A tool call is a step");
    expect(returned).toMatchObject({
      category: "tool",
      title: "Browser · Screenshot",
      images: [{ name: "Tool output" }],
    });
    expect(returned.output).toBe("Captured.");
    expect(located(returned.images)).toEqual([
      ["chat", "codex-thread", "call", "content:1", "run"],
    ]);
    expect(Buffer.byteLength(JSON.stringify(returned))).toBeLessThan(4 * 1024);
  });

  test.each([
    ["in_progress", "running", "Generating image"],
    ["completed", "done", "Generated image"],
    ["failed", "failed", "Couldn't generate image"],
  ])("a native image generation step reads as %s", (status, projectedStatus, title) => {
    const step = project({
      type: "imageGeneration",
      id: "generated",
      status,
      revisedPrompt: "A lighthouse at dusk",
      failure: null,
      ...(status === "completed" ? { result: PNG } : { fileId: "file-provider" }),
    });
    expect(step).toMatchObject({
      kind: "activity",
      category: "image",
      imageAction: "generate",
      title,
      status: projectedStatus,
      detail: "A lighthouse at dusk",
      images: status === "completed" ? [{ name: "Generated image" }] : [],
      unavailableImages: [],
    });
    if (step.kind !== "activity") throw new Error("A generation is a step");
    expect(located(step.images)).toEqual(
      status === "completed" ? [["chat", "codex-thread", "generated", "image", "run"]] : [],
    );
  });

  test("native image steps name pictures their desktop cannot read and give the reason", () => {
    const generated = project({
      type: "imageGeneration",
      id: "generated",
      status: "completed",
      revisedPrompt: "A lighthouse at dusk",
      failure: null,
      fileId: "file-provider",
    });
    expect(generated).toMatchObject({
      kind: "activity",
      title: "Generated image",
      detail: "A lighthouse at dusk",
      images: [],
      unavailableImages: [
        {
          name: "Generated image",
          reason: "Codex keeps this picture with its provider; the desktop has no copy.",
        },
      ],
    });
    // Without its Run, the item cannot be read again to fetch the picture.
    expect(project({ type: "imageView", id: "view", path: "/tmp/chart.png" }, null)).toMatchObject({
      title: "Viewed chart.png",
      images: [],
      unavailableImages: [{ name: "chart.png" }],
    });
    expect(
      project({ type: "imageView", id: "view", path: `data:image/png;base64,${PNG}` }),
    ).toMatchObject({
      title: "Viewed an image",
      detail: null,
      images: [{ name: "Image" }],
    });
  });
});

describe("an imported conversation's pictures", () => {
  test("an imported reply shows the copies the Runtime kept, and names a gone picture", () => {
    const copy = (id: string, name: string) => ({
      type: "image",
      id,
      name,
      mimeType: "image/png",
      sizeBytes: 64,
    });
    const reply = projectRuntimeItem(
      "chat",
      {
        ...base,
        id: "reply",
        type: "assistant_message",
        messageId: "reply",
        streaming: false,
        text: [
          "Before ![Old chart](/Users/me/before.png) and ![After][after].",
          "Gone: ![Lost](/Users/me/lost.png)",
          "[after]: /Users/me/after%20one.png",
        ].join("\n\n"),
        attachments: [
          copy("copy-before", "before.png"),
          copy("copy-after", "after one.png"),
          copy("generated", "generated.png"),
        ],
        importedImageLinks: [
          { sourcePath: "/Users/me/before.png", attachmentId: "copy-before" },
          { sourcePath: "/Users/me/after%20one.png", attachmentId: "copy-after" },
          { sourcePath: "/Users/me/lost.png", attachmentId: null },
        ],
        unavailableImages: [
          { name: "lost.png", sourcePath: "/Users/me/lost.png", reason: "source_missing" },
        ],
      } as unknown as AgentTurnItem,
      "source-thread",
      "source-item",
    );
    if (reply?.kind !== "assistant") throw new Error("A reply is a reply");
    const pictures = [...reply.text.matchAll(/!\[([^\]]*)\]\(<?([^)>]+)>?\)/gu)].map(
      ([, alt, url]) => [alt, parseAttachmentRef(url ?? "")?.[3] ?? url],
    );
    // Each picture shows from the copy, through the chat's one attachment owner; the reply's own
    // attachment that no link names still follows it once.
    expect(pictures).toEqual([
      ["Old chart", "copy-before"],
      ["After", "copy-after"],
      ["", "generated"],
    ]);
    // A reference's definition line shows nothing; no picture still names a local file.
    expect(reply.text).not.toMatch(/!\[[^\]]*\]\(<?\/Users/u);
    expect(reply.unavailableImages).toEqual([
      { name: "lost.png", reason: "Its original file is missing." },
    ]);
  });

  test("a moderated reply reads as the provider's verdict on the phone", () => {
    const reply = (moderation: unknown) =>
      projectRuntimeItem(
        "chat",
        {
          ...base,
          id: "reply",
          type: "assistant_message",
          messageId: "reply",
          streaming: false,
          text: "The answer.",
          moderation,
        } as unknown as AgentTurnItem,
        "source-thread",
        "source-item",
      );
    const blocked = reply({
      moderated: true,
      display: { mode: "block", version: 1, reason: { kind: "cyber" } },
    });
    expect(blocked).toMatchObject({ kind: "notice", tone: "warning" });
    expect(blocked?.kind === "notice" && blocked.text).not.toContain("The answer.");
    const helpline = reply({
      moderated: true,
      display: {
        mode: "show",
        version: 1,
        trustedContacts: "check",
        annotation: { kind: "wellbeingHelpline", subject: "answer" },
      },
    });
    if (helpline?.kind !== "assistant") throw new Error("A shown reply stays a reply");
    expect(helpline.text.startsWith("The answer.\n\n_")).toBe(true);
  });

  test("a reply's own pictures from this host's files are read from the host", () => {
    const reply = projectRuntimeItem(
      "chat",
      {
        ...base,
        id: "reply",
        type: "assistant_message",
        messageId: "reply",
        streaming: false,
        text: [
          "![Luna](/srv/crew/luna-star.png) beside ![Plot](plot.png)",
          "and ![Web](https://example.com/web.png)",
        ].join("\n\n"),
        attachments: [],
      } as unknown as AgentTurnItem,
      "source-thread",
      "source-item",
    );
    if (reply?.kind !== "assistant") throw new Error("A reply is a reply");
    const pictures = [...reply.text.matchAll(/!\[([^\]]*)\]\(<?([^)>]+)>?\)/gu)].map(
      ([, alt, url]) => [alt, parseAttachmentRef(url ?? "") ?? url],
    );
    // A phone has none of the host's files; it reads each picture from the host as the Member.
    expect(pictures).toEqual([
      ["Luna", ["chat", "source-thread", "source-item", "reply-picture:/srv/crew/luna-star.png"]],
      ["Plot", ["chat", "source-thread", "source-item", "reply-picture:plot.png"]],
      ["Web", "https://example.com/web.png"],
    ]);
  });

  test("an imported message names each picture whose file was already gone", () => {
    const message = projectRuntimeItem("chat", {
      ...base,
      type: "user_message",
      createdBy: "user",
      creationSource: "import",
      inputIntent: "turn",
      messageId: "message",
      text: "Before",
      attachments: [],
      unavailableImages: [
        { name: "before.png", sourcePath: "/gone/before.png", reason: "source_missing" },
      ],
    } as unknown as AgentTurnItem);
    expect(message).toMatchObject({
      kind: "user",
      messageId: "message",
      unavailableImages: [{ name: "before.png", reason: "Its original file is missing." }],
    });
  });
});

describe("pending requests", () => {
  // A real snapshot carries its items only as display rows.
  const snapshotOf = (items: readonly unknown[], requests: readonly unknown[]) =>
    ({
      turnItems: [],
      visibleTurnItems: (items as readonly { id: string }[]).map((item) => ({
        item,
        sourceItemId: item.id,
        sourceThreadId: "thread",
      })),
      runtimeRequests: requests,
    }) as unknown as AgentSnapshot["projection"];
  const live = (id: string, status = "pending") => ({
    id,
    status,
    responseCapability: { type: "live" },
  });
  const approval = (overrides: Record<string, unknown> = {}) => ({
    ...base,
    id: "approval",
    type: "approval_request",
    requestId: "request",
    requestKind: "command",
    prompt: "touch ~/file",
    status: "waiting",
    ...overrides,
  });

  test("finds an approval in the snapshot's rows, refusal first and the exact command shown", () => {
    const [request] = projectRequests(
      snapshotOf(
        [
          approval({
            options: [
              { decision: "accept", label: "Approve once" },
              { decision: "cancel", label: "Cancel" },
            ],
          }),
        ],
        [live("request")],
      ),
    );
    expect(request).toMatchObject({ kind: "approval", requestId: "request", runId: "run" });
    if (request?.kind !== "approval") throw new Error("Expected an approval");
    expect(request.detail).toBe("touch ~/file");
    expect(request.options.map(({ label, tone }) => [label, tone])).toEqual([
      ["Decline and stop", "danger"],
      ["Approve", "primary"],
    ]);
  });

  test("offers every decision when the provider advertises none", () => {
    const [request] = projectRequests(snapshotOf([approval()], [live("request")]));
    if (request?.kind !== "approval") throw new Error("Expected an approval");
    expect(request.options.map(({ label }) => label)).toEqual([
      "Decline",
      "Approve",
      "Allow for this chat",
      "Decline and stop",
    ]);
  });

  test("ignores an approval that was answered or can no longer be answered", () => {
    expect(projectRequests(snapshotOf([approval()], [live("request", "resolved")]))).toEqual([]);
    expect(
      projectRequests(
        snapshotOf([approval()], [{ ...live("request"), responseCapability: { type: "gone" } }]),
      ),
    ).toEqual([]);
  });

  test("keeps a question for a secret on the desktop", () => {
    const question = { id: "q", question: "Token?", header: "", options: [], isSecret: true };
    expect(
      projectRequests(
        snapshotOf(
          [
            {
              ...base,
              id: "input",
              type: "user_input_request",
              requestId: "request",
              questions: [question],
            },
          ],
          [live("request")],
        ),
      ),
    ).toEqual([]);
  });
});

test("says which model a chat continued on, by the name its Agent gives it", () => {
  const handoff = {
    ...base,
    type: "handoff",
    toProviderInstanceId: "claudeAgent",
    toModel: "claude-opus-5-6",
    strategy: "full_thread_summary",
  };
  const providers = [
    {
      instanceId: "claudeAgent",
      models: [{ slug: "claude-opus-5-6", name: "Claude Opus 5.6" }],
    },
  ] as unknown as MobileProviders;
  const read = (change: object) =>
    projectRuntimeItem(
      "chat",
      { ...handoff, ...change } as unknown as AgentTurnItem,
      undefined,
      undefined,
      { providers },
    );
  expect(read({})).toMatchObject({ kind: "notice", text: "Context handoff to Claude Opus 5.6" });
  // A model its Agent no longer lists keeps the name the chat recorded.
  expect(read({ toModel: "retired" })).toMatchObject({ text: "Context handoff to retired" });
  expect(read({ status: "failed" })).toMatchObject({ tone: "danger" });
});

describe("what the transcript leaves out", () => {
  test.each([
    { type: "approval_request", requestId: "r", requestKind: "command" },
    { type: "checkpoint" },
    { type: "user_input_request", requestId: "r", questions: [], status: "waiting" },
  ])("hides $type", (item) => {
    expect(
      projectRuntimeItem("chat", { ...base, id: "i", ...item } as unknown as AgentTurnItem),
    ).toBeNull();
  });
});
