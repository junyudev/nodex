import { projectTurnItemForWire } from "../orchestration-v2/WireProjection.ts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import { pathToFileURL } from "node:url";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@nodex/runtime-contracts";
import type { ThreadItemEntry } from "@nodex/codex-app-server-protocol/v2";
import {
  CODEX_RESPONSE_TOO_LARGE,
  type CodexNativeInteraction,
} from "@nodex/provider-core/server/nativeInteraction";
import * as Adapter from "@nodex/provider-core/server/ProviderAdapter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import {
  ProjectionStoreV2,
  layer as projectionLayer,
} from "../orchestration-v2/ProjectionStore.ts";
import { layer as commandsLayer } from "../orchestration-v2/ThreadCommandExecutor.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as Harness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { NativeImportInput, make, makeFind } from "./NativeImport.ts";
import { openAntigravityImportSource } from "./AntigravityImportSource.ts";
import { resolveMarkdownImagePath } from "./MarkdownImagePaths.ts";
import { localMarkdownImagePaths } from "./MarkdownImages.ts";
import * as ExecutionLocation from "./ExecutionLocation.ts";
import * as Attachment from "./Attachment.ts";
import { turnItemText } from "../mcp/OrchestratorMcpService.ts";
import { buildWorkflowRunPhases } from "../orchestration-v2/workflowRunPresentation.ts";

const instanceId = ProviderInstanceId.make("codex");
const codexSourceId = "43947d2e-5d5d-4ea8-8507-5d092b7c7e08";
const adapter: Adapter.ProviderAdapterV2["Service"] = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("The import never starts a native execution"),
};
const database = Sqlite.layerMemory;
const claudeInstanceId = ProviderInstanceId.make("claude");
const antigravityInstanceId = ProviderInstanceId.make("antigravity-fixture");
const registry = Registry.layerFromAdapters([
  adapter,
  {
    ...adapter,
    instanceId: claudeInstanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
  },
  {
    ...adapter,
    instanceId: antigravityInstanceId,
    driver: ProviderDriverKind.make("antigravity"),
  },
]);
const config = Layer.effect(
  ServerConfig.ServerConfig,
  Harness.makeReplayServerConfig("codex-import"),
).pipe(Layer.provide(NodeServices.layer));
const layer = Harness.layerWithRegistry({ name: "codex-import" }, registry, {
  runEffectWorker: false,
  databaseLayer: database,
}).pipe(
  Layer.provideMerge(projectionLayer.pipe(Layer.provideMerge(database))),
  Layer.provideMerge(registry),
  Layer.provideMerge(config),
  Layer.provideMerge(commandsLayer),
  Layer.provideMerge(NodeServices.layer),
);
const input = (id = "copy") =>
  NativeImportInput.make({
    commandId: CommandId.make(`import:${id}`),
    threadId: ThreadId.make(`thread:${id}`),
    projectId: ProjectId.make("project:imports"),
    title: "Imported chat",
    backendKind: "codex",
    sourceHome: process.cwd(),
    sourceNativeThreadId: codexSourceId,
    modelSelection: { instanceId, model: "gpt-5.4" },
    cwd: process.cwd(),
  });
const user: ThreadItemEntry = {
  turnId: "turn:source",
  startedAtMs: 1_700_000_000_000,
  completedAtMs: 1_700_000_001_000,
  item: {
    type: "userMessage",
    id: "user:source",
    clientId: null,
    content: [{ type: "text", text: "Remember original-marker-492", text_elements: [] }],
  },
};
const assistant: ThreadItemEntry = {
  ...user,
  item: {
    type: "agentMessage",
    moderation: null,
    id: "assistant:source",
    text: "Stored original-marker-492",
    phase: "final_answer",
    delivery: null,
    questions: null,
    memoryCitation: null,
  },
};
const extra: ThreadItemEntry = {
  ...user,
  turnId: "turn:newer",
  item: { ...assistant.item, id: "newer:source", text: "Appended later" } as typeof assistant.item,
};

it("owns Windows Markdown locators and rejects foreign or drive-relative paths", () => {
  const urls = localMarkdownImagePaths(
    [
      "![Drive](C:/images/a.png)",
      String.raw`![Backslash](C:\images\b.png)`,
      "![UNC](//server/share/c.png)",
      "![File URL](file:///C:/images/file%20image.png)",
      "![Relative](relative%20image.png)",
      "![Remote](https://example.com/remote.png)",
      "`![Example](D:/example.png)`",
    ].join("\n\n"),
    "win32",
  );
  assert.deepEqual(urls, [
    "C:/images/a.png",
    String.raw`C:\images\b.png`,
    "//server/share/c.png",
    "file:///C:/images/file%20image.png",
    "relative%20image.png",
  ]);
  assert.deepEqual(
    urls.map((url) => resolveMarkdownImagePath(url, String.raw`C:\source`, "win32")),
    [
      String.raw`C:\images\a.png`,
      String.raw`C:\images\b.png`,
      String.raw`\\server\share\c.png`,
      String.raw`C:\images\file image.png`,
      String.raw`C:\source\relative image.png`,
    ],
  );
  for (const url of urls.slice(0, 4))
    assert.throws(
      () => resolveMarkdownImagePath(url, "/source", "posix"),
      /Windows image path this computer cannot read/,
    );
  assert.deepEqual(localMarkdownImagePaths("![Invalid](C:relative.png)", "win32"), [
    "C:relative.png",
  ]);
  assert.throws(
    () => resolveMarkdownImagePath("C:relative.png", String.raw`C:\source`, "win32"),
    /relative Windows image path/,
  );
  assert.deepEqual(
    localMarkdownImagePaths("![CDN](//cdn.example.com/image.png)\n![Local](relative.png)", "posix"),
    ["relative.png"],
  );
  assert.deepEqual(
    localMarkdownImagePaths(String.raw`![UNC](\\\\server\share\image.png)`, "posix"),
    [String.raw`\\server\share\image.png`],
  );
});

const fixture = (
  options: {
    failSecondPage?: boolean;
    missingBoundary?: boolean;
    legacy?: boolean;
    voice?: boolean;
    tool?: ThreadItemEntry;
    sourceCwd?: string;
    userEntry?: ThreadItemEntry;
    assistantEntry?: ThreadItemEntry;
    deniedImagePath?: string;
    /** Replaces the two-step history with one whose replies cannot exceed `replyBytes`. */
    history?: { readonly entries: readonly ThreadItemEntry[]; readonly replyBytes: number };
  } = {},
) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const runtimeModes: Array<typeof NativeImportInput.Type.runtimeMode> = [];
  let failSecondPage = options.failSecondPage ?? false;
  let serial = 0;
  const sourceUser = options.userEntry ?? user;
  const sourceAssistant = options.assistantEntry ?? assistant;
  const request = (method: string, params: Record<string, unknown>) =>
    Effect.suspend((): Effect.Effect<unknown, Error> => {
      calls.push({ method, params });
      if (method === "thread/read")
        return Effect.succeed({
          thread: {
            id: codexSourceId,
            ephemeral: false,
            status: { type: "idle" },
            historyMode: options.legacy ? "legacy" : "paginated",
            cwd: options.sourceCwd ?? process.cwd(),
          },
        });
      if (method === "thread/timeline/list")
        return Effect.succeed({
          data: options.voice ? [{ type: "realtime" }] : [],
          nextCursor: null,
          activeRealtimeSessionAtPageStart: null,
        });
      if (options.history && method !== "thread/timeline/list") {
        const { entries, replyBytes } = options.history;
        const start = params.cursor ? Number(params.cursor) : 0;
        if (failSecondPage && start > 0) return Effect.fail(new Error("Source disconnected"));
        const limit = Number(params.limit);
        const rows =
          params.sortDirection === "desc"
            ? entries.slice(-limit)
            : entries.slice(start, start + limit);
        const end = start + rows.length;
        const reply = {
          data:
            method === "thread/items/list"
              ? rows
              : rows.map((row) => ({
                  id: row.turnId,
                  status: "completed",
                  items: params.itemsView === "full" ? [row.item] : [],
                  startedAt: 1_700_000_000,
                  completedAt: 1_700_000_001,
                })),
          nextCursor: end < entries.length ? String(end) : null,
        };
        return JSON.stringify(reply).length <= replyBytes
          ? Effect.succeed(reply)
          : Effect.fail(
              new Adapter.ProviderAdapterProtocolError({
                driver: ProviderDriverKind.make("codex"),
                detail: `Native interaction ${method} failed`,
                reason: CODEX_RESPONSE_TOO_LARGE,
              }),
            );
      }
      if (method === "thread/turns/list" && params.sortDirection === "desc")
        return Effect.succeed({
          data: [
            {
              id: sourceUser.turnId,
              status: "completed",
              items: [sourceUser.item, sourceAssistant.item],
            },
          ],
          nextCursor: null,
        });
      if (method === "thread/turns/list")
        return Effect.succeed({
          data: [
            {
              id: user.turnId,
              status: "completed",
              items: [
                sourceUser.item,
                ...(options.tool ? [options.tool.item] : []),
                sourceAssistant.item,
              ],
              startedAt: 1_700_000_000,
              completedAt: 1_700_000_001,
            },
          ],
          nextCursor: null,
        });
      if (method !== "thread/items/list") return Effect.die(`Unexpected source mutation ${method}`);
      if (params.sortDirection === "desc")
        return Effect.succeed({ data: [sourceAssistant], nextCursor: null });
      if (params.cursor === null)
        return Effect.succeed({
          data: [sourceUser, ...(options.tool ? [options.tool] : [])],
          nextCursor: "second",
        });
      if (failSecondPage) return Effect.fail(new Error("Source disconnected"));
      return Effect.succeed({
        data: options.missingBoundary ? [extra] : [sourceAssistant, extra],
        nextCursor: null,
      });
    });
  const native = {
    initialize: Effect.succeed({ userAgent: "test" }),
    request,
    notifications: Stream.empty,
  } as unknown as CodexNativeInteraction;
  const session = { codexNative: native } as Adapter.ProviderAdapterV2SessionRuntime;
  return {
    calls,
    runtimeModes,
    recover: () => {
      failSecondPage = false;
    },
    makeImport: Effect.gen(function* () {
      const sink = yield* EventSinkV2;
      const fs = yield* FileSystem.FileSystem;
      return yield* make().pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFile: (path) =>
            path === options.deniedImagePath
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "readFile",
                    pathOrDescriptor: path,
                  }),
                )
              : fs.readFile(path),
        }),
        Effect.provide(
          Layer.mock(ProviderSessionManagerV2)({
            open: (request) =>
              Effect.gen(function* () {
                runtimeModes.push(request.runtimePolicy.runtimeMode);
                const at = yield* DateTime.now;
                yield* sink
                  .write({
                    events: [
                      {
                        id: EventId.make(`attach:${++serial}`),
                        type: "provider-session.attached",
                        threadId: request.threadId,
                        occurredAt: at,
                        payload: {
                          id: request.providerSessionId,
                          driver: ProviderDriverKind.make("codex"),
                          providerInstanceId: instanceId,
                          status: "ready",
                          cwd: request.runtimePolicy.cwd!,
                          model: request.modelSelection.model,
                          capabilities: CodexProviderCapabilitiesV2,
                          createdAt: at,
                          updatedAt: at,
                          lastError: null,
                        },
                      },
                    ],
                  })
                  .pipe(Effect.orDie);
                return session;
              }),
            close: () => Effect.void,
          }),
        ),
      );
    }),
  };
};

it.effect(
  "copies paginated history through its captured boundary and primes the first new Run",
  () =>
    Effect.gen(function* () {
      const source = fixture();
      const importThread = yield* source.makeImport;
      const target = input();
      yield* importThread(target);
      const store = yield* ProjectionStoreV2;
      const copied = yield* store.getThreadProjection(target.threadId);
      assert.deepEqual(
        copied.messages.map((message) => message.text),
        ["Remember original-marker-492", "Stored original-marker-492"],
      );
      assert.isNull(copied.thread.executionHandoff);
      assert.equal(copied.thread.historyOrigin, "native_import");
      assert.equal(copied.providerThreads.length, 0);
      assert.isFalse(
        source.calls.some(({ method }) => /start|resume|fork|delete|unarchive/.test(method)),
      );
      const before = source.calls.length;
      yield* importThread({
        ...target,
        title: "Catalog refreshed",
        modelSelection: { instanceId, model: "changed-default" },
      });
      assert.equal(source.calls.length, before);
      const writer = yield* OrchestratorV2;
      yield* writer.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:copy"),
        threadId: target.threadId,
        messageId: MessageId.make("message:copy"),
        text: "Continue",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "defer_start" },
      });
      const continued = yield* store.getThreadProjection(target.threadId);
      assert.isTrue(
        continued.contextHandoffs.some((handoff) =>
          handoff.summaryText.includes("original-marker-492"),
        ),
      );
      assert.isTrue(continued.providerThreads.every((thread) => thread.nativeThreadRef === null));
    }).pipe(Effect.provide(layer)),
);

it.effect("resumes a partial import without duplicate history or an empty destination", () =>
  Effect.gen(function* () {
    const source = fixture({ failSecondPage: true });
    const target = input("resume");
    const first = yield* source.makeImport;
    assert.equal((yield* first(target).pipe(Effect.result))._tag, "Failure");
    const store = yield* ProjectionStoreV2;
    assert.isNotNull((yield* store.getThread(target.threadId)).executionHandoff);
    const location = yield* ExecutionLocation.make;
    assert.equal(
      (yield* location
        .hold({
          threadId: target.threadId,
          operationId: `native-import:${target.commandId}`,
          action: "release",
        })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    const writer = yield* OrchestratorV2;
    assert.equal(
      (yield* writer
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:incomplete"),
          threadId: target.threadId,
          messageId: MessageId.make("message:incomplete"),
          text: "Continue",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "defer_start" },
        })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    source.recover();
    const reopened = yield* source.makeImport;
    yield* reopened(target);
    const copied = yield* store.getThreadProjection(target.threadId);
    assert.equal(copied.messages.length, 2);
    assert.equal(copied.turnItems.length, 2);
    assert.equal(source.calls.filter(({ method }) => method === "thread/turns/list").length, 1);
    const conflict = yield* reopened({
      ...target,
      sourceNativeThreadId: "345926fe-ad96-42f5-b7df-dec203dbd412",
    }).pipe(Effect.result);
    assert.equal(conflict._tag, "Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps an import sealed when the captured source history disappears", () =>
  Effect.gen(function* () {
    const source = fixture({ missingBoundary: true });
    const importThread = yield* source.makeImport;
    const target = input("changed");
    assert.equal((yield* importThread(target).pipe(Effect.result))._tag, "Failure");
    const store = yield* ProjectionStoreV2;
    assert.isNotNull((yield* store.getThread(target.threadId)).executionHandoff);
    assert.equal((yield* store.getThreadProjection(target.threadId)).messages.length, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("copies legacy history through bounded Turn pages", () =>
  Effect.gen(function* () {
    const source = fixture({ legacy: true });
    const importThread = yield* source.makeImport;
    const target = input("legacy");
    yield* importThread(target);
    assert.equal(
      (yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId)).messages.length,
      2,
    );
    assert.isFalse(source.calls.some(({ method }) => method === "thread/items/list"));
  }).pipe(Effect.provide(layer)),
);

const pictureEntry = (index: number, bytes: number): ThreadItemEntry => ({
  ...user,
  turnId: `turn:picture-${index}`,
  item: {
    type: "userMessage",
    id: `picture-${index}`,
    clientId: null,
    content: [
      { type: "text", text: `Picture ${index}`, text_elements: [] },
      {
        type: "image",
        url: `data:image/png;base64,${Buffer.alloc(bytes, index + 1).toString("base64")}`,
      },
    ],
  },
});

for (const legacy of [false, true])
  it.effect(
    `copies ${legacy ? "legacy" : "paginated"} history whose steps outgrow one reply, resuming between pages`,
    () =>
      Effect.gen(function* () {
        const pictures = Array.from({ length: 6 }, (_, index) => pictureEntry(index, 2_500_000));
        const output: ThreadItemEntry = {
          ...user,
          turnId: "turn:output",
          item: {
            type: "commandExecution",
            id: "output",
            pluginId: null,
            scriptPath: null,
            command: "make",
            cwd: process.cwd(),
            processId: null,
            source: "agent",
            status: "completed",
            commandActions: [],
            aggregatedOutput: "x".repeat(9 * 1024 * 1024),
            exitCode: 0,
            durationMs: 1,
          },
        };
        const source = fixture({
          legacy,
          failSecondPage: true,
          history: { entries: [...pictures, output], replyBytes: 12 * 1024 * 1024 },
        });
        const target = input(`large-${legacy}`);
        const store = yield* ProjectionStoreV2;
        const first = yield* source.makeImport;
        assert.equal((yield* first(target).pipe(Effect.result))._tag, "Failure");
        const partial = yield* store.getThreadProjection(target.threadId);
        assert.isAbove(partial.messages.length, 0);
        assert.isBelow(partial.messages.length, pictures.length);

        source.recover();
        yield* (yield* source.makeImport)(target);
        const copied = yield* store.getThreadProjection(target.threadId);
        assert.deepEqual(
          copied.messages.map((message) => [
            message.text,
            message.attachments.map((attachment) => attachment.sizeBytes),
          ]),
          pictures.map((_, index) => [`Picture ${index}`, [2_500_000]]),
        );
        assert.lengthOf(copied.turnItems, pictures.length + 1);
        assert.isNull(copied.thread.executionHandoff);
      }).pipe(Effect.provide(layer)),
  );

for (const [part, bytes, replyBytes, message] of [
  [
    "step",
    2_000_000,
    1_000_000,
    "One step of this conversation is larger than 32 MB and cannot be imported.",
  ],
  [
    "picture",
    10 * 1024 * 1024 + 1,
    32 * 1024 * 1024,
    "An image in this conversation is larger than 10 MB and cannot be imported.",
  ],
] as const)
  it.effect(`names the ${part} that is too large to import`, () =>
    Effect.gen(function* () {
      const source = fixture({ history: { entries: [pictureEntry(0, bytes)], replyBytes } });
      const importThread = yield* source.makeImport;
      assert.equal((yield* importThread(input(part)).pipe(Effect.flip)).message, message);
    }).pipe(Effect.provide(layer)),
  );

it.effect("deletes an incomplete import through the normal conversation lifecycle", () =>
  Effect.gen(function* () {
    const source = fixture({ failSecondPage: true });
    const importThread = yield* source.makeImport;
    const target = input("discard");
    assert.equal((yield* importThread(target).pipe(Effect.result))._tag, "Failure");
    const writer = yield* OrchestratorV2;
    yield* writer.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete:discard"),
      threadId: target.threadId,
    });
    const thread = yield* (yield* ProjectionStoreV2).getThread(target.threadId);
    assert.isNotNull(thread.deletedAt);
    assert.isNull(thread.executionHandoff);
    source.recover();
    assert.equal((yield* importThread(target).pipe(Effect.result))._tag, "Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect.each([false, true])("copies Codex web search activity (legacy history: %s)", (legacy) =>
  Effect.gen(function* () {
    const url = "https://example.com/guide";
    const source = fixture({
      legacy,
      tool: {
        ...user,
        item: {
          type: "webSearch",
          id: "web:source",
          query: "guide",
          action: { type: "findInPage", url, pattern: "guide" },
          results: [
            { type: "text_result", url, snippet: "Guide excerpt", domain: "example.com" },
            { type: "text_result", url: "", title: "Invalid result" },
            {
              type: "text_result",
              url: "https://example.com/notes",
              title: "Notes",
              snippet: null,
            },
            { type: "image_result", url: "https://example.com/thumbnail", title: "Thumbnail" },
            { url: "https://example.com/preview", snippet: "Untitled preview" },
          ],
        },
      },
    });
    const importThread = yield* source.makeImport;
    const target = input(`web-search-${legacy}`);
    yield* importThread(target);
    const copied = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    const search = copied.turnItems.find((item) => item.type === "web_search");
    assert.isDefined(search);
    assert.deepEqual(search?.action, { type: "findInPage", url, pattern: "guide" });
    assert.deepEqual(search?.results, [
      { type: "text_result", url, snippet: "Guide excerpt" },
      { type: "text_result", url: "https://example.com/notes", title: "Notes" },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("preserves tool images and result metadata as passive history", () =>
  Effect.gen(function* () {
    const data = "A".repeat(8 * 1024 * 1024 + 4);
    const source = fixture({
      tool: {
        ...user,
        item: {
          type: "mcpToolCall",
          environmentId: null,
          id: "tool:source",
          server: "assets",
          tool: "render",
          status: "completed",
          arguments: {},
          appContext: null,
          mcpAppUi: null,
          pluginId: null,
          readOnlyHint: true,
          result: {
            content: [{ type: "image", mimeType: "image/png", data }],
            structuredContent: { caption: "Result" },
            _meta: null,
          },
          error: null,
          durationMs: 10,
        },
      },
    });
    const importThread = yield* source.makeImport;
    const target = input("tool");
    yield* importThread(target);
    const copied = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    const tool = copied.turnItems.find((item) => item.type === "dynamic_tool");
    assert.isDefined(tool);
    assert.deepEqual(
      tool?.type === "dynamic_tool" ? tool.mcpToolCall?.result?.structuredContent : null,
      { caption: "Result" },
    );
    if (tool?.type !== "dynamic_tool") return assert.fail("Missing imported MCP step");
    const projected = projectTurnItemForWire(tool);
    if (projected.type !== "dynamic_tool") return assert.fail("Missing wire tool step");
    assert.deepEqual(projected.resultImages, [
      { attachmentId: "tool-result:0", mimeType: "image/png" },
    ]);
    const attachment = yield* Attachment.make;
    const image = yield* attachment({
      threadId: target.threadId,
      itemId: tool.id,
      attachmentId: "tool-result:0",
    });
    assert.equal(
      image && "dataUrl" in image ? image.dataUrl.length : null,
      data.length + "data:image/png;base64,".length,
    );
    assert.equal(copied.runtimeRequests.length, 0);
    assert.equal(copied.subagents.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses voice history without reporting an import as complete", () =>
  Effect.gen(function* () {
    const source = fixture({ voice: true });
    const importThread = yield* source.makeImport;
    const target = input("voice");
    assert.equal((yield* importThread(target).pipe(Effect.result))._tag, "Failure");
    const thread = yield* (yield* ProjectionStoreV2).getThread(target.threadId);
    assert.isNotNull(thread.executionHandoff);
    assert.equal((yield* (yield* OrchestratorV2).getReceipt(target.commandId))._tag, "None");
  }).pipe(Effect.provide(layer)),
);

it.effect.each([{ fileId: "opaque-image" }, { result: "/source/private.png" }])(
  "keeps a completed generation when its native result has no readable bytes: %j",
  (image) =>
    Effect.gen(function* () {
      const source = fixture({
        tool: {
          ...user,
          item: {
            ...image,
            type: "imageGeneration",
            id: "image:source",
            generationId: "source-generation",
            revisedPrompt: "Draw a coastline",
            status: "completed",
            failure: null,
          },
        },
      });
      const target = input(
        "fileId" in image ? "missing-generation-id" : "missing-generation-result",
      );
      yield* (yield* source.makeImport)(target);
      const projection = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
      const tool = projection.turnItems.find((item) => item.type === "dynamic_tool");
      if (tool?.type !== "dynamic_tool") return assert.fail("Missing generation step");
      assert.equal(tool.viewedImagePath, undefined);
      assert.equal(tool.attachments, undefined);
      assert.deepEqual(tool.input, { prompt: "Draw a coastline" });
      assert.deepEqual(tool.unavailableImages, [
        {
          name: "Generated image.png",
          sourcePath: `codex-image:${"fileId" in image ? image.fileId : "source-generation"}`,
          reason: "source_missing",
        },
      ]);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "retains missing message images and image inspections without borrowing the new directory",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const destination = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-missing-" });
      const sourceCwd = path.join(destination, "removed-source");
      yield* fs.writeFile(path.join(destination, "viewed.png"), new Uint8Array([1, 2, 3]));
      yield* fs.writeFile(
        path.join(destination, "relative-assistant.png"),
        new Uint8Array([1, 2, 3]),
      );
      const originalUserPath = path.join(sourceCwd, "user.png");
      const originalAssistantPath = path.join(sourceCwd, "assistant.png");
      const assistantText = `![Historical assistant image](${originalAssistantPath})\n![Relative](relative-assistant.png)`;
      const source = fixture({
        sourceCwd,
        userEntry: {
          ...user,
          item: {
            type: "userMessage",
            id: user.item.id,
            clientId: null,
            content: [{ type: "localImage", path: originalUserPath }],
          },
        },
        tool: { ...user, item: { type: "imageView", id: "view:missing", path: "viewed.png" } },
        assistantEntry: {
          ...assistant,
          item: { ...assistant.item, text: assistantText } as typeof assistant.item,
        },
      });
      const importThread = yield* source.makeImport;
      const target = { ...input("missing-images"), cwd: destination };
      yield* importThread(target);
      const store = yield* ProjectionStoreV2;
      const copied = yield* store.getThreadProjection(target.threadId);
      const opening = copied.turnItems.find((item) => item.type === "user_message")!;
      const viewed = copied.turnItems.find((item) => item.type === "dynamic_tool")!;
      const reply = copied.turnItems.find((item) => item.type === "assistant_message")!;
      assert.deepEqual(opening.unavailableImages, [
        { name: "user.png", sourcePath: originalUserPath, reason: "source_missing" },
      ]);
      assert.equal(viewed.type === "dynamic_tool" ? viewed.viewedImagePath : null, "viewed.png");
      assert.deepEqual(viewed.unavailableImages, [
        { name: "viewed.png", sourcePath: "viewed.png", reason: "source_missing" },
      ]);
      assert.equal(opening.type === "user_message" ? opening.attachments.length : -1, 0);
      assert.isUndefined(viewed.type === "dynamic_tool" ? viewed.attachments : undefined);
      assert.equal(reply.type, "assistant_message");
      if (reply.type !== "assistant_message") return;
      assert.equal(reply.text, assistantText);
      assert.isUndefined(reply.attachments);
      assert.deepEqual(reply.unavailableImages, [
        { name: "assistant.png", sourcePath: originalAssistantPath, reason: "source_missing" },
        {
          name: "relative-assistant.png",
          sourcePath: "relative-assistant.png",
          reason: "source_missing",
        },
      ]);
      assert.deepEqual(reply.importedImageLinks, [
        { sourcePath: originalAssistantPath, attachmentId: null },
        { sourcePath: "relative-assistant.png", attachmentId: null },
      ]);
      assert.equal(copied.messages[0]?.text, "");
      assert.equal(
        turnItemText(opening),
        "[Image unavailable: user.png; original source file is missing.]",
      );
      assert.isTrue(
        turnItemText(viewed)?.includes(
          "[Image unavailable: viewed.png; original source file is missing.]",
        ) ?? false,
      );
      assert.equal(
        turnItemText(reply),
        `${assistantText}\n[Image unavailable: assistant.png; original source file is missing.]\n[Image unavailable: relative-assistant.png; original source file is missing.]`,
      );
      const history = yield* store.getHandoffHistory({
        scope: "conversation",
        threadId: target.threadId,
        runIds: [],
        includeImported: true,
        includeConversationSummary: true,
        budget: 16000,
      });
      assert.isTrue(
        history.history.messages.some((message) =>
          message.text.includes("Image unavailable: user.png"),
        ),
      );
      assert.isTrue(
        history.history.messages.some((message) =>
          message.text.includes("Image unavailable: viewed.png"),
        ),
      );
      assert.isTrue(
        history.history.messages.some((message) =>
          message.text.includes("Image unavailable: assistant.png"),
        ),
      );
      assert.isTrue(
        history.conversationSummary?.sections.some((section) =>
          section.body.includes("Image unavailable: viewed.png"),
        ) ?? false,
      );
      yield* (yield* OrchestratorV2).dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue:missing-images"),
        threadId: target.threadId,
        messageId: MessageId.make("message:missing-images"),
        text: "Continue",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "defer_start" },
      });
      const continued = yield* store.getThreadProjection(target.threadId);
      assert.isTrue(
        continued.contextHandoffs.some(
          (handoff) =>
            handoff.summaryText.includes("Image unavailable: user.png") &&
            handoff.summaryText.includes("Image unavailable: viewed.png") &&
            handoff.summaryText.includes("Image unavailable: assistant.png"),
        ),
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("owns copied message and viewed images after their source directory disappears", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourceParent = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-images-" });
    const sourceCwd = path.join(sourceParent, "source");
    yield* fs.makeDirectory(sourceCwd);
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    yield* fs.writeFile(path.join(sourceCwd, "user.png"), bytes);
    yield* fs.writeFile(path.join(sourceCwd, "viewed.png"), bytes);
    const absolutePath = path.join(sourceCwd, "assistant.png");
    const encodedUrl = pathToFileURL(path.join(sourceCwd, "file image.png")).href;
    const relativeUrl = "relative%20image.png";
    for (const name of [
      "assistant.png",
      "file image.png",
      "relative image.png",
      "entity&image.png",
      "escaped(image).png",
    ])
      yield* fs.writeFile(path.join(sourceCwd, name), bytes);
    const assistantText = [
      `![Absolute](<${absolutePath}>)`,
      `![Encoded](${encodedUrl})`,
      "![Relative][saved]",
      `[saved]: ${relativeUrl}`,
      "![Entity](entity&amp;image.png)",
      "![Escaped](escaped\\(image\\).png)",
      "`![Example](/not-a-real-image.png)`",
      "```md\n![Example](unowned.png)\n```",
      "![Remote](https://example.com/remote.png)",
    ].join("\n\n");
    const source = fixture({
      sourceCwd,
      userEntry: {
        ...user,
        item: {
          type: "userMessage",
          id: user.item.id,
          clientId: null,
          content: [{ type: "localImage", path: "user.png" }],
        },
      },
      tool: { ...user, item: { type: "imageView", id: "view:available", path: "viewed.png" } },
      assistantEntry: {
        ...assistant,
        item: { ...assistant.item, text: assistantText } as typeof assistant.item,
      },
    });
    const importThread = yield* source.makeImport;
    const target = input("copied-images");
    yield* importThread(target);
    const store = yield* ProjectionStoreV2;
    const copied = yield* store.getThreadProjection(target.threadId);
    const reply = copied.turnItems.find((item) => item.type === "assistant_message");
    assert.equal(reply?.type, "assistant_message");
    if (reply?.type !== "assistant_message") return;
    assert.equal(reply.text, assistantText);
    assert.equal(reply.attachments?.length, 5);
    assert.deepEqual(
      reply.importedImageLinks,
      [absolutePath, encodedUrl, relativeUrl, "entity&image.png", "escaped(image).png"].map(
        (sourcePath, index) => ({
          sourcePath,
          attachmentId: reply.attachments![index]!.id,
        }),
      ),
    );
    yield* fs.remove(sourceCwd, { recursive: true });
    const readAttachment = yield* Attachment.make;
    const ids = [];
    for (const item of copied.turnItems) {
      if (
        item.type !== "user_message" &&
        item.type !== "dynamic_tool" &&
        item.type !== "assistant_message"
      )
        continue;
      assert.isUndefined(item.unavailableImages);
      assert.isTrue((item.attachments?.length ?? 0) > 0);
      for (const image of item.attachments ?? []) {
        ids.push(image.id);
        const resolved = yield* readAttachment({
          threadId: target.threadId,
          itemId: item.id,
          attachmentId: image.id,
        });
        assert.isTrue(resolved !== null && "path" in resolved);
        if (resolved && "path" in resolved)
          assert.deepEqual(yield* fs.readFile(resolved.path), bytes);
        assert.isTrue(turnItemText(item)?.includes(`[Image available: ${image.name};`) ?? false);
      }
    }
    const sql = yield* SqlClient.SqlClient;
    const owned = yield* sql<{ readonly attachment_id: string }>`
      SELECT DISTINCT attachment_id FROM orchestration_v2_projection_attachment_refs
      WHERE thread_id = ${target.threadId}`;
    assert.deepEqual(owned.map((row) => row.attachment_id).toSorted(), ids.toSorted());
  }).pipe(Effect.provide(layer)),
);

it.effect("copies what a reply shows only when its bytes are a picture", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourceCwd = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-embeds-" });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const mp4 = Buffer.from("\0\0\0\x18ftypmp42", "latin1");
    yield* fs.writeFile(path.join(sourceCwd, "clip.mp4"), mp4);
    yield* fs.writeFile(path.join(sourceCwd, "clip-named.png"), mp4);
    yield* fs.writeFile(path.join(sourceCwd, "picture.bin"), png);
    const assistantText =
      "![Clip](clip.mp4)\n\n![Named as a picture](clip-named.png)\n\n![Picture](picture.bin)";
    const source = fixture({
      sourceCwd,
      assistantEntry: {
        ...assistant,
        item: { ...assistant.item, text: assistantText } as typeof assistant.item,
      },
    });
    const importThread = yield* source.makeImport;
    const target = input("reply-embeds");
    yield* importThread(target);
    const copied = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    const reply = copied.turnItems.find((item) => item.type === "assistant_message");
    assert.equal(reply?.type, "assistant_message");
    if (reply?.type !== "assistant_message") return;
    assert.equal(reply.text, assistantText);
    assert.isUndefined(reply.unavailableImages);
    assert.deepEqual(
      reply.attachments?.map(({ name, mimeType }) => ({ name, mimeType })),
      [{ name: "picture.bin", mimeType: "image/png" }],
    );
    assert.deepEqual(reply.importedImageLinks, [
      { sourcePath: "picture.bin", attachmentId: reply.attachments![0]!.id },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps unreadable images as an import error instead of declaring them missing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourceCwd = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-denied-" });
    const originalPath = path.join(sourceCwd, "private.png");
    yield* fs.writeFile(originalPath, new Uint8Array([1, 2, 3]));
    const source = fixture({
      sourceCwd,
      deniedImagePath: originalPath,
      userEntry: {
        ...user,
        item: {
          type: "userMessage",
          id: user.item.id,
          clientId: null,
          content: [{ type: "localImage", path: originalPath }],
        },
      },
    });
    const importThread = yield* source.makeImport;
    const target = input("denied-image");
    const result = yield* importThread(target).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    const copied = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    assert.isNotNull(copied.thread.executionHandoff);
    assert.equal(copied.turnItems.length, 0);
  }).pipe(Effect.provide(layer)),
);

const claudeSourceId = "11111111-1111-7111-8111-111111111111";
const claudeFixture = Effect.fn("NativeImportTest.claudeFixture")(function* (
  id: string,
  count = 2,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "claude-import-" });
  const project = path.join(home, "projects", "original-project");
  yield* fs.makeDirectory(project, { recursive: true });
  const file = path.join(project, `${claudeSourceId}.jsonl`);
  const png = "iVBORw0KGgo=";
  const entries = Array.from({ length: count }, (_, index) => ({
    type: index % 2 === 0 ? "user" : "assistant",
    uuid: `message-${index}`,
    parentUuid: index === 0 ? null : `message-${index - 1}`,
    sessionId: claudeSourceId,
    cwd: path.join(home, "missing-workspace"),
    timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    message: {
      role: index % 2 === 0 ? "user" : "assistant",
      content:
        index === 0
          ? [
              { type: "text", text: "CLAUDE_ORIGINAL_CONSTRAINT" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
            ]
          : [{ type: "text", text: `Reply ${index} ![Reference](missing-image.png)` }],
    },
  }));
  const sourceText = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  yield* fs.writeFileString(file, sourceText);
  return {
    file,
    sourceText,
    entries,
    png,
    target: NativeImportInput.make({
      ...input(id),
      backendKind: "claude",
      sourceHome: home,
      sourceNativeThreadId: claudeSourceId,
      modelSelection: { instanceId: claudeInstanceId, model: "claude-sonnet-4-6" },
    }),
  };
});

const workflowScript =
  'export const meta = {name: "review-draft", phases: [{title: "Review", detail: "Check drafts"}, {title: "Publish"}]};';
const workflowRunId = "wf_fixture";
const workflowTaskId = "workflow-task";
const workflowImportFixture = Effect.fn("NativeImportTest.workflowImportFixture")(function* (
  name: string,
  options: {
    readonly script?: string | null;
    readonly notice?: boolean;
    readonly compacted?: boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* claudeFixture(name);
  const sessionDir = source.file.slice(0, -".jsonl".length);
  const reportDir = path.join(sessionDir, "workflows");
  const transcriptDir = path.join(sessionDir, "subagents", "workflows", workflowRunId);
  const scriptPath = path.join(reportDir, "scripts", `review-draft-${workflowRunId}.js`);
  yield* fs.makeDirectory(path.dirname(scriptPath), { recursive: true });
  yield* fs.makeDirectory(transcriptDir, { recursive: true });
  const writeJson = (file: string, data: unknown) => fs.writeFileString(file, JSON.stringify(data));
  const reportPath = path.join(reportDir, `${workflowRunId}.json`);
  const append = (
    index: number,
    content: unknown,
    metadata: Record<string, unknown> = {},
  ): Record<string, unknown> => {
    const role = index % 2 === 0 ? "user" : "assistant";
    return {
      ...source.entries[0],
      ...metadata,
      type: role,
      uuid: `message-${index}`,
      parentUuid: `message-${index - 1}`,
      timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(),
      message: { role, content },
    };
  };
  const toolUse = (id: string, script: string | null) => ({
    type: "tool_use",
    name: "Workflow",
    id,
    input: script === null ? {} : { script },
  });
  const lines = [
    append(2, "Check the draft."),
    append(3, [
      toolUse("workflow-call", options.script === undefined ? workflowScript : options.script),
    ]),
    append(
      4,
      [{ type: "tool_result", tool_use_id: "workflow-call", content: "Workflow started." }],
      {
        toolUseResult: {
          status: "async_launched",
          taskType: "local_workflow",
          taskId: workflowTaskId,
          runId: workflowRunId,
          workflowName: "review-draft",
          scriptPath,
          transcriptDir,
        },
      },
    ),
  ];
  const failureOffset = options.compacted ? 2 : 0;
  if (options.compacted) {
    lines.push(
      {
        ...append(5, "Conversation compacted."),
        type: "system",
        subtype: "compact_boundary",
        parentUuid: null,
        logicalParentUuid: "message-4",
        compactMetadata: { trigger: "auto", preTokens: 100_000 },
      },
      append(6, "Continue the review."),
    );
  }
  lines.push(
    append(5 + failureOffset, [toolUse("failed-launch", "bad script")]),
    append(6 + failureOffset, [
      {
        type: "tool_result",
        tool_use_id: "failed-launch",
        content: "Invalid workflow script.",
        is_error: true,
      },
    ]),
  );
  if (options.notice) {
    lines.push(
      append(7, "Waiting for the workflow."),
      append(
        8,
        [
          "<task-notification>",
          `<task-id>${workflowTaskId}</task-id>`,
          "<tool-use-id>workflow-call</tool-use-id>",
          "<status>completed</status>",
          "<summary>Completed from the notification.</summary>",
          "</task-notification>",
        ].join("\n"),
        { origin: { kind: "task-notification", producer: "session-task" } },
      ),
    );
  }
  yield* fs.writeFileString(
    source.file,
    source.sourceText + lines.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );

  const transcript = (dir: string, agentId: string) =>
    fs.writeFileString(
      path.join(dir, `agent-${agentId}.jsonl`),
      [
        { uuid: "brief", type: "user", message: { content: "Read the full member brief." } },
        {
          uuid: "tool",
          type: "assistant",
          message: {
            stop_reason: "tool_use",
            content: [
              { type: "thinking", thinking: "Reason through the draft." },
              { type: "tool_use", id: "read-1", name: "Read", input: { file_path: "draft.md" } },
            ],
          },
        },
        {
          uuid: "output",
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: "read-1", content: "Draft text." }],
          },
        },
        {
          uuid: "answer",
          type: "assistant",
          effort: "high",
          message: {
            stop_reason: "end_turn",
            content: [{ type: "text", text: "Full member answer." }],
          },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n",
    );
  return {
    target: source.target,
    sessionDir,
    transcriptDir,
    scriptPath,
    reportPath,
    writeJson,
    transcript,
  };
});

const importedWorkflow = Effect.fn("NativeImportTest.importedWorkflow")(function* (
  threadId: ThreadId,
) {
  const store = yield* ProjectionStoreV2;
  const root = yield* store.getThreadProjection(threadId);
  const rows = root.turnItems.filter((item) => item.type === "subagent");
  assert.lengthOf(rows, 1);
  const row = rows[0]!;
  const task = root.subagents.find((task) => task.id === row.subagentId);
  if (!row.childThreadId || !task?.workflow) return assert.fail("Missing imported workflow");
  const coordinator = yield* store.getThreadProjection(row.childThreadId);
  return { root, row, task, workflow: task.workflow, coordinator };
});

it.effect(
  "imports a finished Claude Workflow, with a failed member and a retried member transcript",
  () =>
    Effect.gen(function* () {
      const source = yield* workflowImportFixture("claude-workflow", { compacted: true });
      yield* source.transcript(source.transcriptDir, "retry-2");
      yield* source.writeJson(source.reportPath, {
        runId: workflowRunId,
        taskId: workflowTaskId,
        status: "completed",
        script: workflowScript,
        scriptPath: source.scriptPath,
        result: { accepted: false },
        summary: "Prepared the draft for review.",
        startTime: 1_700_000_003_000,
        timestamp: "2023-11-14T22:13:30.000Z",
        defaultModel: "claude-sonnet-4-6",
        durationMs: 7_000,
        totalTokens: 105,
        totalToolCalls: 2,
        workflowProgress: [
          { type: "workflow_phase", index: 0, title: "Review" },
          {
            type: "workflow_agent",
            index: 0,
            label: "Check sources",
            phaseIndex: 0,
            state: "error",
            resultPreview: "Source unavailable.",
            attempt: 1,
          },
          {
            type: "workflow_agent",
            index: 1,
            label: "Review draft",
            phaseIndex: 0,
            state: "done",
            agentId: "retry-2",
            resultPreview: "Short preview",
            attempt: 2,
          },
        ],
      });
      const copy = yield* make();
      yield* copy(source.target);
      const { root, row, task, workflow, coordinator } = yield* importedWorkflow(
        source.target.threadId,
      );
      const compaction = root.turnItems.find((item) => item.type === "compaction");
      if (compaction === undefined) return assert.fail("Missing compaction marker");
      assert.isBelow(row.ordinal, compaction.ordinal);
      assert.deepInclude(row.workflow, {
        name: "review-draft",
        totalTokens: 105,
        toolCalls: 2,
        durationMs: 7_000,
      });
      assert.deepEqual(row.workflow?.phases[0]?.agents, {
        queued: 0,
        running: 0,
        completed: 1,
        failed: 1,
        stopped: 0,
      });
      const raw = root.turnItems.flatMap((item) => (item.type === "dynamic_tool" ? [item] : []));
      assert.isFalse(raw.some((item) => JSON.stringify(item.output)?.includes("workflow-call")));
      assert.isTrue(
        root.turnItems.some((item) => turnItemText(item)?.includes("Invalid workflow script.")),
      );
      assert.isFalse(
        root.turnItems.some((item) => turnItemText(item)?.includes("Workflow started.")),
      );
      assert.equal(task.prompt, workflowScript);
      assert.equal(task.result, "Prepared the draft for review.");
      assert.equal(task.status, "completed");
      assert.equal(task.runId, null);
      assert.equal(workflow.runHandles?.scriptPath, source.scriptPath);
      assert.isTrue(coordinator.thread.workflowRun);
      assert.equal(coordinator.thread.lineage.parentThreadId, source.target.threadId);
      assert.equal(coordinator.thread.executionHandoff, null);
      const [review, publish] = buildWorkflowRunPhases(workflow);
      assert.deepInclude(review, { title: "Review", detail: "Check drafts", reached: true });
      assert.deepInclude(review?.agents[0], { state: "failed", result: "Source unavailable." });
      assert.deepInclude(review?.agents[1], { state: "completed", attempt: 2 });
      assert.deepEqual(publish, { title: "Publish", reached: false, agents: [] });

      const childId = review?.agents[1]?.childThreadId;
      if (childId === undefined) return assert.fail("Missing retried member thread");
      const store = yield* ProjectionStoreV2;
      const member = yield* store.getThreadProjection(childId);
      assert.equal(member.thread.lineage.parentThreadId, coordinator.thread.id);
      assert.deepEqual(
        member.turnItems.flatMap((item) =>
          item.type === "user_message" || item.type === "assistant_message" ? [item.text] : [],
        ),
        ["Read the full member brief.", "Full member answer."],
      );
      assert.isTrue(member.turnItems.some((item) => item.type === "reasoning"));
      assert.isTrue(
        member.turnItems.some(
          (item) =>
            item.type === "dynamic_tool" &&
            item.status === "completed" &&
            turnItemText(item)?.includes("Draft text."),
        ),
      );
      const overview = yield* store.getThreadSubagentOverview({ threadId: source.target.threadId });
      assert.deepEqual(
        overview.terminal.items.map(({ id }) => id),
        [task.id],
      );

      yield* copy(source.target);
      assert.deepEqual(yield* importedWorkflow(source.target.threadId), {
        root,
        row,
        task,
        workflow,
        coordinator,
      });
      assert.deepEqual(yield* store.getThreadProjection(childId), member);
    }).pipe(Effect.provide(layer)),
);

it.effect("recovers a Claude Workflow without a saved report and uses only proven outcomes", () =>
  Effect.gen(function* () {
    for (const notice of [false, true]) {
      const source = yield* workflowImportFixture(`claude-workflow-notice-${notice}`, { notice });
      const path = yield* Path.Path;
      yield* source.transcript(source.transcriptDir, "review-1");
      yield* source.writeJson(path.join(source.transcriptDir, "agent-review-1.meta.json"), {
        description: "Review draft",
        workflowPhase: "Review",
      });
      yield* (yield* make())(source.target);
      const { root, workflow, task } = yield* importedWorkflow(source.target.threadId);
      assert.equal(task.status, notice ? "completed" : "interrupted");
      assert.equal(task.result, notice ? "Completed from the notification." : null);
      assert.equal(task.prompt, workflowScript);
      assert.lengthOf(
        root.turnItems.filter(
          (item) => item.type === "dynamic_tool" && item.toolName === "Workflow",
        ),
        1, // The rejected launch is still inspectable.
      );
      assert.isFalse(
        root.turnItems.some((item) => turnItemText(item)?.includes("Workflow started.")),
      );
      assert.equal(workflow.runHandles?.transcriptDir, source.transcriptDir);
      assert.isFalse(root.messages.some(({ text }) => text.includes("<task-notification>")));
      const [review] = buildWorkflowRunPhases(workflow);
      const member = review?.agents[0];
      assert.deepInclude(member, { label: "Review draft", state: "stopped" });
      if (member?.childThreadId === undefined) return assert.fail("Missing recovered transcript");
      const child = yield* (yield* ProjectionStoreV2).getThreadProjection(member.childThreadId);
      assert.isTrue(child.messages.some(({ text }) => text === "Full member answer."));
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects Workflow artifacts linked to another Claude session in the same account", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source = yield* workflowImportFixture("claude-workflow-containment", { script: null });
    const unrelated = path.join(path.dirname(source.sessionDir), "unrelated");
    yield* fs.makeDirectory(unrelated);
    const report = path.join(unrelated, `${workflowRunId}.json`);
    const script = path.join(unrelated, "outside.js");
    yield* source.writeJson(report, {
      runId: workflowRunId,
      taskId: workflowTaskId,
      status: "completed",
      summary: "Outside summary",
    });
    yield* fs.writeFileString(script, "Outside script");
    yield* source.transcript(unrelated, "foreign");
    yield* fs.symlink(report, source.reportPath);
    yield* fs.symlink(script, source.scriptPath);
    yield* fs.symlink(
      path.join(unrelated, "agent-foreign.jsonl"),
      path.join(source.transcriptDir, "agent-foreign.jsonl"),
    );

    const copy = yield* make();
    yield* copy(source.target);
    const { task, workflow } = yield* importedWorkflow(source.target.threadId);
    assert.equal(task.status, "interrupted");
    assert.equal(task.result, null);
    assert.equal(task.prompt, "");
    assert.deepEqual(workflow.agents, []);

    // Even a real report naming a linked file cannot give access to another session.
    yield* fs.remove(source.reportPath);
    yield* source.writeJson(source.reportPath, {
      runId: workflowRunId,
      taskId: workflowTaskId,
      status: "completed",
      workflowProgress: [
        {
          type: "workflow_agent",
          index: 0,
          label: "Reported member",
          state: "done",
          agentId: "foreign",
        },
      ],
    });
    const next = {
      ...source.target,
      commandId: CommandId.make("import:second"),
      threadId: ThreadId.make("thread:second"),
    };
    yield* copy(next);
    const verified = yield* importedWorkflow(next.threadId);
    const childThreadId = verified.workflow.agents[0]?.childThreadId;
    if (childThreadId === undefined) return assert.fail("Missing reported member");
    assert.notEqual(verified.coordinator.thread.id, task.childThreadId);
    const child = yield* (yield* ProjectionStoreV2).getThreadProjection(childThreadId);
    assert.isFalse(child.messages.some(({ text }) => text === "Full member answer."));
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "copies real Claude SDK history from its captured home, owns images, and starts fresh after source deletion",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* claudeFixture("claude-copy");
      const importThread = yield* make();
      const find = yield* makeFind;
      yield* importThread(source.target);
      assert.equal(yield* fs.readFileString(source.file), source.sourceText);
      const store = yield* ProjectionStoreV2;
      const copied = yield* store.getThreadProjection(source.target.threadId);
      assert.deepEqual(
        copied.messages.map((message) => message.text),
        ["CLAUDE_ORIGINAL_CONSTRAINT", "Reply 1 ![Reference](missing-image.png)"],
      );
      assert.equal(copied.runs.length, 0);
      assert.equal(copied.providerThreads.length, 0);
      assert.isTrue(copied.turnItems.every((item) => item.nativeItemRef?.driver === "claudeAgent"));
      const request = copied.turnItems.find((item) => item.type === "user_message");
      const reply = copied.turnItems.find((item) => item.type === "assistant_message");
      if (request?.type !== "user_message" || reply?.type !== "assistant_message")
        return assert.fail("Missing imported messages");
      assert.equal(request.attachments.length, 1);
      assert.deepEqual(reply.unavailableImages, [
        { name: "missing-image.png", sourcePath: "missing-image.png", reason: "source_missing" },
      ]);
      assert.deepEqual(
        (yield* find({
          backendKind: "claude",
          sourceHome: source.target.sourceHome,
          nativeThreadIds: [claudeSourceId],
        })).imports,
        [{ sourceNativeThreadId: claudeSourceId, threadId: source.target.threadId }],
      );
      assert.deepEqual(
        (yield* find({
          backendKind: "codex",
          sourceHome: source.target.sourceHome,
          nativeThreadIds: [claudeSourceId],
        })).imports,
        [],
      );
      assert.deepEqual(
        (yield* find({
          backendKind: "claude",
          sourceHome: process.cwd(),
          nativeThreadIds: [claudeSourceId],
        })).imports,
        [],
      );
      yield* fs.remove(source.file);
      const reopened = yield* make();
      yield* reopened(source.target);
      const readAttachment = yield* Attachment.make;
      const owned = yield* readAttachment({
        threadId: source.target.threadId,
        itemId: request.id,
        attachmentId: request.attachments[0]!.id,
      });
      assert.isTrue(owned !== null && "path" in owned);
      if (owned && "path" in owned)
        assert.equal(Buffer.from(yield* fs.readFile(owned.path)).toString("base64"), source.png);
      const writer = yield* OrchestratorV2;
      yield* writer.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:claude-copy"),
        threadId: source.target.threadId,
        messageId: MessageId.make("message:claude-copy"),
        text: "Continue",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "defer_start" },
      });
      const continued = yield* store.getThreadProjection(source.target.threadId);
      assert.isTrue(continued.providerThreads.every((thread) => thread.nativeThreadRef === null));
      assert.isTrue(
        continued.contextHandoffs.some(
          (handoff) =>
            handoff.summaryText.includes("CLAUDE_ORIGINAL_CONSTRAINT") &&
            handoff.summaryText.includes("Image unavailable: missing-image.png"),
        ),
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("fences Claude retry against rewritten captured history and excludes later appends", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const source = yield* claudeFixture("claude-resume", 28);
    const failingImage = `${source.target.sourceHome}/missing-workspace/missing-image.png`;
    let reads = 0;
    const interrupted = yield* make().pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        stat: (path) =>
          path === failingImage && ++reads > 12
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "stat",
                  pathOrDescriptor: path,
                }),
              )
            : fs.stat(path),
      }),
    );
    assert.equal((yield* interrupted(source.target).pipe(Effect.result))._tag, "Failure");
    const store = yield* ProjectionStoreV2;
    assert.equal((yield* store.getThreadProjection(source.target.threadId)).messages.length, 25);
    const find = yield* makeFind;
    assert.deepEqual(
      (yield* find({
        backendKind: "claude",
        sourceHome: source.target.sourceHome,
        nativeThreadIds: [claudeSourceId],
      })).imports,
      [],
    );
    const rewritten = source.sourceText.replace(
      "CLAUDE_ORIGINAL_CONSTRAINT",
      "REWRITTEN_CONSTRAINT",
    );
    yield* fs.writeFileString(source.file, rewritten);
    const retry = yield* make();
    assert.equal((yield* retry(source.target).pipe(Effect.result))._tag, "Failure");
    assert.equal((yield* store.getThreadProjection(source.target.threadId)).messages.length, 25);
    assert.isNotNull((yield* store.getThread(source.target.threadId)).executionHandoff);
    const appended = {
      ...source.entries.at(-1)!,
      uuid: "message-appended",
      parentUuid: "message-27",
      message: { role: "assistant", content: [{ type: "text", text: "APPENDED_AFTER_CAPTURE" }] },
    };
    yield* fs.writeFileString(source.file, source.sourceText + JSON.stringify(appended) + "\n");
    yield* retry(source.target);
    const copied = yield* store.getThreadProjection(source.target.threadId);
    assert.equal(copied.messages.length, 28);
    assert.isFalse(
      copied.messages.some((message) => message.text.includes("APPENDED_AFTER_CAPTURE")),
    );
    assert.isNull(copied.thread.executionHandoff);
  }).pipe(Effect.provide(layer)),
);

it.effect("copies a Claude search and its recorded hits as one web activity", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const source = yield* claudeFixture("claude-web-search");
    const hit = { title: "Search result", url: "https://example.com/result" };
    const records = [
      source.entries[0],
      {
        ...source.entries[1],
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "search", name: "WebSearch", input: { query: "docs" } },
          ],
        },
      },
      {
        ...source.entries[0],
        uuid: "message-2",
        parentUuid: "message-1",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "search", content: "Search results" }],
        },
        toolUseResult: { query: "docs", results: [{ tool_use_id: "search", content: [hit] }] },
      },
    ];
    yield* fs.writeFileString(
      source.file,
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    );
    const importThread = yield* make();
    yield* importThread(source.target);
    const copied = yield* (yield* ProjectionStoreV2).getThreadProjection(source.target.threadId);
    const activity = copied.turnItems.filter((item) => item.type !== "user_message");
    assert.lengthOf(activity, 1);
    const search = activity[0];
    if (search?.type !== "web_search") return assert.fail("Missing copied web search");
    assert.deepEqual(search.results, [hit]);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "retains Claude thinking, tool results, unknown text records, and tool images as passive owned history",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* claudeFixture("claude-tools");
      const records = [
        source.entries[0],
        {
          ...source.entries[1],
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Inspect the local image", signature: "signature" },
              {
                type: "tool_use",
                id: "read-image",
                name: "Read",
                input: { file_path: "/original/image.png" },
              },
              {
                type: "tool_use",
                id: "screenshot",
                name: "mcp__browser__screenshot",
                input: { fullPage: true },
              },
              { type: "tool_use", id: "render-chart", name: "RenderChart", input: {} },
              { type: "future_record", text: "PRESERVED_UNKNOWN_TEXT" },
            ],
          },
        },
        {
          ...source.entries[0],
          uuid: "message-2",
          parentUuid: "message-1",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "read-image",
                content: [
                  { type: "text", text: "TOOL_OUTPUT_CONSTRAINT" },
                  {
                    type: "image",
                    source: { type: "base64", media_type: "image/png", data: source.png },
                  },
                ],
              },
              {
                type: "tool_result",
                tool_use_id: "screenshot",
                content: [
                  {
                    type: "image",
                    source: { type: "base64", media_type: "image/png", data: source.png },
                  },
                ],
              },
              {
                type: "tool_result",
                tool_use_id: "render-chart",
                content: [
                  {
                    type: "image",
                    source: { type: "base64", media_type: "image/png", data: source.png },
                  },
                ],
              },
            ],
          },
        },
        {
          ...source.entries[1],
          uuid: "message-3",
          parentUuid: "message-2",
          message: { role: "assistant", content: [{ type: "text", text: "Finished inspection" }] },
        },
      ];
      const before = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
      yield* fs.writeFileString(source.file, before);
      const importThread = yield* make();
      yield* importThread(source.target);
      assert.equal(yield* fs.readFileString(source.file), before);
      const store = yield* ProjectionStoreV2;
      const copied = yield* store.getThreadProjection(source.target.threadId);
      assert.deepEqual(
        copied.messages.map((message) => message.text),
        ["CLAUDE_ORIGINAL_CONSTRAINT", "Finished inspection"],
      );
      assert.isTrue(
        copied.turnItems.some(
          (item) => item.type === "reasoning" && item.text === "Inspect the local image",
        ),
      );
      assert.isTrue(
        copied.turnItems.some(
          (item) =>
            item.type === "dynamic_tool" &&
            item.toolName === "future_record" &&
            JSON.stringify(item.output).includes("PRESERVED_UNKNOWN_TEXT"),
        ),
      );
      const image = copied.turnItems.find(
        (item) => item.type === "dynamic_tool" && item.toolName === "Read",
      );
      if (image?.type !== "dynamic_tool") return assert.fail("Missing copied tool image");
      assert.equal(image.viewedImagePath, "/original/image.png");
      assert.include(JSON.stringify(image.output), "TOOL_OUTPUT_CONSTRAINT");
      assert.deepInclude(image.attachments?.[0], { type: "image", name: "image.png" });
      const mcp = copied.turnItems.find(
        (item) => item.type === "dynamic_tool" && item.mcpToolCall?.tool === "screenshot",
      );
      if (mcp?.type !== "dynamic_tool") return assert.fail("Missing copied screenshot step");
      assert.deepInclude(mcp.mcpToolCall, { server: "browser", arguments: { fullPage: true } });
      const projected = projectTurnItemForWire(mcp);
      if (projected.type !== "dynamic_tool") return assert.fail("Missing wire tool step");
      assert.deepEqual(projected.resultImages, [
        { attachmentId: "tool-result:0", mimeType: "image/png" },
      ]);
      assert.isUndefined(mcp.attachments);
      const rendered = copied.turnItems.find(
        (item) =>
          item.type === "dynamic_tool" &&
          item.toolName === "tool_result" &&
          JSON.stringify(item.output).includes("render-chart"),
      );
      if (rendered?.type !== "dynamic_tool") return assert.fail("Missing copied chart result");
      const renderedWire = projectTurnItemForWire(rendered);
      if (renderedWire.type !== "dynamic_tool") return assert.fail("Missing wire chart result");
      assert.deepEqual(renderedWire.resultImages, [
        { attachmentId: "tool-result:1", mimeType: "image/png" },
      ]);
      assert.isFalse(
        copied.turnItems.some(
          (item) => item.type === "dynamic_tool" && item.toolName === "imageView",
        ),
      );

      yield* fs.remove(source.file);
      const readAttachment = yield* Attachment.make;
      assert.deepEqual(
        yield* readAttachment({
          threadId: source.target.threadId,
          itemId: mcp.id,
          attachmentId: "tool-result:0",
        }),
        { dataUrl: `data:image/png;base64,${source.png}` },
      );
      assert.deepEqual(
        yield* readAttachment({
          threadId: source.target.threadId,
          itemId: rendered.id,
          attachmentId: "tool-result:1",
        }),
        { dataUrl: `data:image/png;base64,${source.png}` },
      );
      const owned = yield* readAttachment({
        threadId: source.target.threadId,
        itemId: image.id,
        attachmentId: image.attachments![0]!.id,
      });
      assert.isTrue(owned !== null && "path" in owned);
      if (owned && "path" in owned)
        assert.equal(Buffer.from(yield* fs.readFile(owned.path)).toString("base64"), source.png);
      assert.equal(copied.runs.length, 0);
      assert.equal(copied.providerThreads.length, 0);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "isolates identical Claude session IDs by captured source home and never opens an absent account's history",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const first = yield* claudeFixture("claude-account-a");
      const second = yield* claudeFixture("claude-account-b");
      yield* fs.writeFileString(
        second.file,
        second.sourceText.replace("CLAUDE_ORIGINAL_CONSTRAINT", "OTHER_ACCOUNT_CONSTRAINT"),
      );
      const importThread = yield* make();
      yield* importThread(first.target);
      yield* importThread(second.target);
      const store = yield* ProjectionStoreV2;
      assert.equal(
        (yield* store.getThreadProjection(first.target.threadId)).messages[0]?.text,
        "CLAUDE_ORIGINAL_CONSTRAINT",
      );
      assert.equal(
        (yield* store.getThreadProjection(second.target.threadId)).messages[0]?.text,
        "OTHER_ACCOUNT_CONSTRAINT",
      );
      assert.equal(
        (yield* importThread({ ...first.target, sourceHome: second.target.sourceHome }).pipe(
          Effect.result,
        ))._tag,
        "Failure",
      );
      yield* fs.remove(first.file);
      const absent = {
        ...first.target,
        commandId: CommandId.make("import:claude-absent"),
        threadId: ThreadId.make("thread:claude-absent"),
      };
      assert.equal((yield* importThread(absent).pipe(Effect.result))._tag, "Failure");
      assert.isNotNull((yield* store.getThread(absent.threadId)).executionHandoff);
      assert.equal((yield* store.getThreadProjection(absent.threadId)).messages.length, 0);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rejects unreadable Claude content returned by the real SDK while accepting an empty message",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* claudeFixture("claude-unreadable-content");
      const writeContent = (content: unknown) =>
        fs.writeFileString(
          source.file,
          [source.entries[0], { ...source.entries[1], message: { role: "assistant", content } }]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n",
        );
      yield* writeContent({ type: "future_envelope", text: "VISIBLE_CONTENT_MUST_NOT_DISAPPEAR" });
      const importThread = yield* make();
      const rejected = yield* importThread(source.target).pipe(Effect.result);
      assert.equal(rejected._tag, "Failure");
      if (rejected._tag !== "Failure") return;
      assert.equal(
        String(rejected.failure),
        "Error: A message in this conversation has no readable content.",
      );
      const store = yield* ProjectionStoreV2;
      assert.isNotNull((yield* store.getThread(source.target.threadId)).executionHandoff);
      assert.equal((yield* store.getThreadProjection(source.target.threadId)).messages.length, 0);
      yield* writeContent([]);
      yield* importThread(source.target);
      const copied = yield* store.getThreadProjection(source.target.threadId);
      assert.isNull(copied.thread.executionHandoff);
      assert.deepEqual(
        copied.messages.map((message) => message.text),
        ["CLAUDE_ORIGINAL_CONSTRAINT"],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect.each(["mixed root", "child root"] as const)(
  "uses real Claude SDK root eligibility for a %s without modifying its source",
  (kind) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* claudeFixture(`claude-${kind.replace(" ", "-")}`);
      const child = source.entries.map((entry, index) => ({
        ...entry,
        uuid: `child-${index}`,
        parentUuid: index === 0 ? "message-0" : `child-${index - 1}`,
        isSidechain: true,
        agentId: "delegated-child",
        message: { role: entry.type, content: [{ type: "text", text: `CHILD_ONLY_${index}` }] },
      }));
      const records = kind === "mixed root" ? [...source.entries, ...child] : child;
      const original = records.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
      yield* fs.writeFileString(source.file, original);
      const importThread = yield* make();
      const result = yield* importThread(source.target).pipe(Effect.result);
      assert.equal(yield* fs.readFileString(source.file), original);
      const store = yield* ProjectionStoreV2;
      const copied = yield* store.getThreadProjection(source.target.threadId);
      assert.equal(copied.runs.length, 0);
      assert.equal(copied.providerThreads.length, 0);
      if (kind === "child root") {
        assert.equal(result._tag, "Failure");
        assert.isNotNull(copied.thread.executionHandoff);
        assert.equal(copied.messages.length, 0);
        const find = yield* makeFind;
        assert.deepEqual(
          (yield* find({
            backendKind: "claude",
            sourceHome: source.target.sourceHome,
            nativeThreadIds: [claudeSourceId],
          })).imports,
          [],
        );
        return;
      }
      assert.equal(result._tag, "Success");
      assert.isNull(copied.thread.executionHandoff);
      assert.deepEqual(
        copied.messages.map((message) => message.text),
        ["CLAUDE_ORIGINAL_CONSTRAINT", "Reply 1 ![Reference](missing-image.png)"],
      );
      assert.isFalse(copied.turnItems.some((item) => JSON.stringify(item).includes("CHILD_ONLY_")));
    }).pipe(Effect.provide(layer)),
);

for (const kind of ["imageGeneration", "dynamicToolCall", "functionCallOutput"] as const) {
  it.effect(`copies ${kind} media into independent Runtime attachment ownership`, () =>
    Effect.gen(function* () {
      const payload = "AQID";
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const mediaDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "native-tool-media-" });
      const mediaPath = path.join(mediaDirectory, "tool.png");
      yield* fs.writeFile(mediaPath, new Uint8Array([1, 2, 3]));
      const tool: ThreadItemEntry = {
        ...user,
        item:
          kind === "imageGeneration"
            ? {
                generationId: null,
                type: kind,
                id: "media:source",
                status: "completed",
                result: payload,
                savedPath: "/missing/generated.png",
                revisedPrompt: "Draw a trail map",
                failure: null,
              }
            : kind === "dynamicToolCall"
              ? {
                  type: kind,
                  id: "media:source",
                  namespace: null,
                  tool: "render",
                  arguments: {},
                  status: "completed",
                  contentItems: [{ type: "inputImage", imageUrl: pathToFileURL(mediaPath).href }],
                  success: true,
                  durationMs: null,
                }
              : {
                  type: kind,
                  id: "media:source",
                  name: "render",
                  namespace: null,
                  output: [{ type: "input_image", image_url: `data:image/png;base64,${payload}` }],
                },
      };
      const source = fixture({ tool });
      const importThread = yield* source.makeImport;
      const target = input(`media-${kind}`);
      yield* importThread(target);
      yield* fs.remove(mediaPath);
      const projection = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
      const copied = projection.turnItems.find((item) => item.type === "dynamic_tool");
      assert.equal(copied?.type, "dynamic_tool");
      if (!copied || copied.type !== "dynamic_tool") return;
      assert.equal(copied.attachments?.length, 1);
      if (kind === "imageGeneration") {
        assert.equal(copied.toolName, "imageGeneration");
        assert.deepEqual(copied.input, { prompt: "Draw a trail map" });
        assert.isUndefined(copied.viewedImagePath);
      }
      const readAttachment = yield* Attachment.make;
      const retained = yield* readAttachment({
        threadId: target.threadId,
        itemId: copied.id,
        attachmentId: copied.attachments![0]!.id,
      });
      assert.isTrue(retained !== null && "path" in retained);
      if (!retained || !("path" in retained)) return;
      assert.deepEqual(
        Array.from(yield* (yield* FileSystem.FileSystem).readFile(retained.path)),
        [1, 2, 3],
      );
      yield* importThread(target);
      assert.equal(
        (yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId)).turnItems.length,
        projection.turnItems.length,
      );
    }).pipe(Effect.provide(layer)),
  );
}

it.effect("copies Native audio as independently owned bytes", () =>
  Effect.gen(function* () {
    const source = fixture({
      userEntry: {
        ...user,
        item: {
          type: "userMessage",
          id: "audio:source",
          clientId: null,
          content: [{ type: "audio", url: "data:audio/wav;base64,AQID" }],
        },
      },
    });
    const target = input("owned-audio");
    yield* (yield* source.makeImport)(target);
    const projection = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    assert.equal(projection.messages[0]?.attachments[0]?.mimeType, "audio/wav");
    assert.equal(projection.messages[0]?.attachments[0]?.type, "file");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses opaque provider media without inventing a local path", () =>
  Effect.gen(function* () {
    const opaque = fixture({
      userEntry: {
        ...user,
        item: {
          type: "userMessage",
          id: "opaque:source",
          clientId: null,
          content: [{ type: "image", fileId: "provider-owned-file" }],
        },
      },
    });
    const failure = yield* (yield* opaque.makeImport)(input("opaque-media")).pipe(Effect.flip);
    assert.match(String(failure), /resource_unavailable/);
  }).pipe(Effect.provide(layer)),
);

for (const runtimeMode of [undefined, "auto"] as const) {
  it.effect(
    `imports native history under ${runtimeMode ?? "the safe default"} without escalating its reader`,
    () =>
      Effect.gen(function* () {
        const source = fixture();
        const importThread = yield* source.makeImport;
        const target = { ...input(), ...(runtimeMode ? { runtimeMode } : {}) };
        yield* importThread(target);
        const store = yield* ProjectionStoreV2;
        assert.equal(
          (yield* store.getThreadProjection(target.threadId)).thread.runtimeMode,
          runtimeMode ?? "approval-required",
        );
        assert.deepEqual(source.runtimeModes, [runtimeMode ?? "approval-required"]);
        assert.isFalse(source.calls.some(({ method }) => /start|resume|fork/.test(method)));
      }).pipe(Effect.provide(layer)),
  );
}

it.effect("imports Antigravity image reads from the source working folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "antigravity-import-images-" });
    const imagePath = path.join(cwd, "photo.png");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    yield* fs.writeFile(imagePath, png);
    const sourceNativeThreadId = "3e5cc82a-e517-4f4e-8dad-02d900b86b7b";
    const target = NativeImportInput.make({
      ...input("antigravity-image"),
      backendKind: "antigravity",
      sourceHome: cwd,
      sourceNativeThreadId,
      sourceCwd: cwd,
      modelSelection: { instanceId: antigravityInstanceId, model: "fixture" },
    });
    const importThread = yield* make(() =>
      openAntigravityImportSource({
        cwd,
        updates: [
          {
            sessionId: sourceNativeThreadId,
            update: {
              sessionUpdate: "user_message_chunk",
              content: { type: "text", text: "Read photo.png" },
            },
          },
          {
            sessionId: sourceNativeThreadId,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "read-photo",
              title: "Read photo.png",
              kind: "read",
              status: "completed",
              rawInput: { absolute_path: "photo.png" },
              rawOutput: "Read photo",
            },
          },
        ],
      }),
    );
    yield* importThread(target);
    yield* fs.remove(imagePath);
    const { turnItems } = yield* (yield* ProjectionStoreV2).getThreadProjection(target.threadId);
    const read = turnItems.find((item) => item.type === "dynamic_tool");
    if (read?.type !== "dynamic_tool") return assert.fail("Missing imported image read");
    assert.equal(read.viewedImagePath, "photo.png");
    const copy = read.attachments?.[0];
    assert.deepInclude(copy, { type: "image", name: "photo.png" });
    const attachment = yield* Attachment.make;
    const owned = yield* attachment({
      threadId: target.threadId,
      itemId: read.id,
      attachmentId: copy!.id,
    });
    if (!owned || !("path" in owned)) return assert.fail("The imported copy is not readable");
    assert.deepEqual(Buffer.from(yield* fs.readFile(owned.path)), png);
  }).pipe(Effect.provide(layer)),
);

it.effect("resumes an Antigravity history journal only against the frozen replay prefix", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-import-antigravity-" });
    const sourceNativeThreadId = "3e5cc82a-e517-4f4e-8dad-02d900b86b7b";
    const target = NativeImportInput.make({
      ...input("antigravity-resume"),
      backendKind: "antigravity",
      sourceHome: cwd,
      sourceNativeThreadId,
      sourceCwd: cwd,
      sourceUpdatedAt: Date.UTC(2026, 10, 18, 9, 30),
      cwd,
      modelSelection: { instanceId: antigravityInstanceId, model: "fixture" },
    });
    const updates = Array.from({ length: 28 }, (_, index) => ({
      sessionId: sourceNativeThreadId,
      update: {
        sessionUpdate:
          index % 2 === 0 ? ("user_message_chunk" as const) : ("agent_message_chunk" as const),
        content: { type: "text" as const, text: `Message ${index}` },
      },
    }));
    const open = (replay: typeof updates) => openAntigravityImportSource({ cwd, updates: replay });
    const first = yield* make(() =>
      open(updates).pipe(
        Effect.map((source) => ({
          ...source,
          page: (boundary: Parameters<typeof source.page>[0], cursor: string | null) =>
            cursor === null
              ? source.page(boundary, cursor)
              : Effect.fail(new Error("Process stopped")),
        })),
      ),
    );
    assert.equal((yield* first(target).pipe(Effect.result))._tag, "Failure");
    const store = yield* ProjectionStoreV2;
    assert.lengthOf((yield* store.getThreadProjection(target.threadId)).messages, 25);
    const find = yield* makeFind;
    const lookup = () =>
      find({
        backendKind: "antigravity",
        sourceHome: target.sourceHome,
        nativeThreadIds: [sourceNativeThreadId],
      });
    assert.deepEqual((yield* lookup()).imports, []);

    const rewritten = [...updates];
    rewritten[0] = {
      ...updates[0]!,
      update: {
        ...updates[0]!.update,
        content: { type: "text", text: "Rewritten first message" },
      },
    };
    const rejected = yield* make(() => open(rewritten));
    assert.match(
      (yield* rejected(target).pipe(Effect.flip)).message,
      /source conversation changed/,
    );
    assert.lengthOf((yield* store.getThreadProjection(target.threadId)).messages, 25);

    const appended = [
      ...updates,
      {
        sessionId: sourceNativeThreadId,
        update: {
          sessionUpdate: "user_message_chunk" as const,
          content: { type: "text" as const, text: "Appended after capture" },
        },
      },
    ];
    const resumed = yield* make(() => open(appended));
    yield* resumed(target);
    const copied = (yield* store.getThreadProjection(target.threadId)).messages;
    assert.deepEqual(
      copied.map((row) => row.text),
      updates.map(({ update }) => update.content.text),
    );
    // A replay carries no times, so its history is dated at the conversation's last activity.
    assert.deepEqual(
      [...new Set(copied.map((row) => DateTime.toEpochMillis(row.createdAt)))],
      [Date.UTC(2026, 10, 18, 9, 30)],
    );
    assert.deepEqual((yield* lookup()).imports, [
      { sourceNativeThreadId, threadId: target.threadId },
    ]);
  }).pipe(Effect.provide(layer)),
);
