import { expect, it, vi } from "@effect/vitest";
// @effect-diagnostics nodeBuiltinImport:off
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Tool } from "effect/ai";
import { HttpRouter } from "effect/http";
import { DesktopTools, makeDesktopTools } from "../desktopTools/DesktopTools.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as Registry from "../mcp/McpSessionRegistry.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../config.ts";
import { layerMemory } from "../persistence/Sqlite.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as HostBridge from "./HostBridge.ts";
import * as HostTools from "./HostTools.ts";
import * as Mcp from "./Mcp.ts";
import type { AgentRuntimeConfiguration } from "./Interface.ts";
import * as Schema from "effect/Schema";
import { TaskReadResult, TaskToolkit } from "../mcp/toolkits/task/tools.ts";
import { taskReadView } from "../mcp/TaskHistoryRead.ts";
import {
  ANTIGRAVITY_ALWAYS_LOAD,
  MCP_TOOL_EXPOSURE_HEADER,
  NODEX_APP_CORE_TOOL_NAMES,
  NODEX_APP_TASK_TOOL_NAMES,
  TOOL_CALL,
  TOOL_SEARCH,
} from "@nodex/runtime-shared/nodexAppMcp";
import { toolInputSchemaProblem } from "./ToolInputSchema.ts";

const propertyNames = (schema: unknown): ReadonlyArray<string> => {
  if (Array.isArray(schema)) return schema.flatMap(propertyNames);
  if (typeof schema !== "object" || schema === null) return [];
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" && typeof value === "object" && value !== null
      ? Object.keys(value)
      : []),
    ...propertyNames(value),
  ]);
};

it("publishes task tools without Runtime conversation routing fields", () => {
  const tools = Object.values(TaskToolkit.tools);
  expect(tools.map((tool) => tool.name).toSorted()).toEqual([
    "delegate_task",
    "list_agent_models",
    "stop_workflow",
    "task_cancel",
    "task_question",
    "task_read",
    "task_send",
    "task_status",
    "task_wait",
    "update_steps",
  ]);
  expect([...NODEX_APP_TASK_TOOL_NAMES].toSorted()).toEqual(
    tools.map((tool) => tool.name).toSorted(),
  );
  for (const tool of tools) {
    const fields = [
      ...propertyNames(Tool.getJsonSchema(tool)),
      ...propertyNames(Schema.toJsonSchemaDocument(tool.successSchema)),
    ];
    expect(
      fields.filter((field) => /thread/i.test(field)),
      tool.name,
    ).toEqual([]);
  }
});

it("publishes task tool arguments as one object every provider accepts", () => {
  for (const tool of Object.values(TaskToolkit.tools))
    expect(toolInputSchemaProblem(Tool.getJsonSchema(tool)), tool.name).toBeUndefined();
});

it("projects Task routing fields while preserving canonical diagnostic content and opaque continuations", () => {
  const content = {
    format: "json" as const,
    offset: 0,
    totalChars: 123,
    nextCursor: null,
    value: {
      source: "runtime",
      item: {
        threadId: "diagnostic-source",
        output: { senderThreadId: "producer-output", body: "complete" },
      },
    },
  };
  const result = taskReadView({
    items: [
      {
        id: "item",
        sourceThreadId: "private-source",
        senderThreadId: "private-sender",
        runId: null,
        type: "dynamic_tool",
        status: "completed",
        content,
      },
    ],
    page: { nextCursor: "opaque-page" },
  });
  expect(Object.keys(result.items[0]!)).not.toContain("sourceThreadId");
  expect(Object.keys(result.items[0]!)).not.toContain("senderThreadId");
  expect(result.items[0]!.content).toBe(content);
  expect(result.items[0]!.content.value.item).toEqual(content.value.item);
  expect(result.page.nextCursor).toBe("opaque-page");
  const schema = Schema.toJsonSchemaDocument(TaskReadResult);
  expect(propertyNames(schema).filter((field) => /thread/i.test(field))).toEqual([]);
});

it.live(
  "projects tool listings per HTTP request and routes hidden tools through normal admission",
  () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("antigravity");
      const threadId = ThreadId.make("thread:tool-exposure");
      const actor = {
        runtimeId: "runtime:test",
        runtimeGeneration: "generation:test",
        projectId: ProjectId.make("project:test"),
        threadId,
        runId: RunId.make("run:test"),
        attemptId: RunAttemptId.make("attempt:test"),
        providerInstanceId,
        providerSessionId: ProviderSessionId.make("native-session:test"),
        providerThreadId: ProviderThreadId.make("provider-thread:test"),
        nativeDriver: ProviderDriverKind.make("antigravity"),
        nativeGeneration: 1,
        nativeThreadRef: null,
        cwd: "/workspace",
      };
      const tool = (
        name: string,
        description: string,
        properties: Record<string, unknown> = {},
      ) => ({ name, description, inputSchema: { type: "object" as const, properties } });
      const contextTool = {
        ...tool("get_context", "Get context."),
        _meta: { "fixture/metadata": 1 },
      };
      const { runtimeHostToolCatalog } = yield* Effect.promise(() =>
        vi.importActual<{
          readonly runtimeHostToolCatalog: NonNullable<AgentRuntimeConfiguration["host"]>["tools"];
        }>("../../../../src/host/HostToolExecutor.ts"),
      );
      const decisionToolNames = [
        "answer_inbox_question",
        "automation_assessment_read",
        "automation_assessment_submit",
        "inbox_suggest",
      ];
      const configuration = {
        home: "/runtime",
        cwd: "/workspace",
        providers: {},
        host: {
          tools: [
            contextTool,
            tool("search", "Search content."),
            tool("fetch", "Fetch content."),
            tool("open_in_nodex", "Open a Page."),
            tool("send_to_inbox", "Send to Inbox."),
            tool("read_page", "Read a Page.", { pageId: { type: "string" } }),
            tool("wide_schema", "Wide schema.", { value: { description: "x".repeat(8_000) } }),
            tool("long_description", '🙂"'.repeat(4_000)),
            ...runtimeHostToolCatalog.filter(({ name }) => decisionToolNames.includes(name)),
          ],
        },
      } satisfies AgentRuntimeConfiguration;
      const environment = Layer.succeed(ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make(actor.runtimeId)),
      });
      let bridge!: HostBridge.HostBridge["Service"];
      bridge = yield* HostBridge.make(configuration, (event) => {
        if (event.type !== "host.request") return Effect.void;
        const output =
          event.operation === "tool.call"
            ? {
                content: [{ type: "text", text: event.tool }],
                structuredContent: {
                  input: event.input,
                  ...(event.identity.requestMetadata === undefined
                    ? {}
                    : { metadata: event.identity.requestMetadata }),
                },
              }
            : {};
        return bridge
          .accept({
            type: "host.result",
            id: event.id,
            success: true,
            output,
          })
          .pipe(Effect.orDie, Effect.asVoid);
      }).pipe(Effect.provide(environment));
      const authority = Layer.mock(ProjectionStoreV2)({
        getHostToolAuthorityContext: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId: actor.projectId,
              activeProviderThreadId: actor.providerThreadId,
              runtimeMode: "full-access",
              interactionMode: "default",
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
              forkedFrom: null,
              systemPrompt: null,
              archivedAt: null,
              deletedAt: null,
            },
            runs: [],
            providerThreads: [
              { ...actor, id: actor.providerThreadId, hasPendingBackgroundWork: false },
            ],
            providerTurns: [],
            subagents: [],
          }),
      });
      const routes = HostTools.layer(configuration).pipe(
        Layer.provide(Mcp.layer),
        Layer.provide(Layer.succeed(HostBridge.HostBridge, bridge)),
        Layer.provide(authority),
        Layer.provide(
          Layer.mock(OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            streamStoredEventsFrom: () => Stream.never,
          }),
        ),
        Layer.provide(Layer.mock(ThreadManagementService)({})),
        Layer.provide(Layer.mock(ProviderRegistry)({})),
        Layer.provide(Layer.mock(ProviderAdapterRegistryV2)({})),
        Layer.provide(Layer.mock(ProviderSessionManagerV2)({})),
        Layer.provide(Layer.mock(ServerSettingsService)({})),
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "nodex-task-config-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provide(
          Layer.sync(DesktopTools, () =>
            makeDesktopTools(configuration.home, {
              admit: () => Promise.resolve(undefined),
              observe: () => Promise.resolve(),
              ask: () => Promise.resolve("decline"),
              isAllowedForChat: () => Promise.resolve(false),
            }),
          ),
        ),
        Layer.provide(layerMemory),
      );
      const http = HttpRouter.serve(routes, { disableLogger: true }).pipe(
        Layer.provideMerge(Registry.layer),
        Layer.provide(environment),
        Layer.provide(
          NodeHttpServer.layer(createServer, {
            host: "127.0.0.1",
            port: 0,
            gracefulShutdownTimeout: 0,
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const registry = yield* Registry.McpSessionRegistry;
        const { config } = yield* registry.issue({ threadId, providerInstanceId });
        yield* bridge.registerNativeSession({ ...actor, credentialId: config.providerSessionId });
        yield* bridge.prepareTurn(actor);
        let core = true;
        const connect = Effect.fnUntraced(function* (credential: typeof config) {
          const client = new Client({ name: "tool-exposure-test", version: "1" });
          const transport = new StreamableHTTPClientTransport(new URL(credential.endpoint), {
            requestInit: { headers: { authorization: credential.authorizationHeader } },
            fetch: (input, init) => {
              const headers = new Headers(init?.headers);
              if (core) headers.set(MCP_TOOL_EXPOSURE_HEADER, "core");
              return fetch(input, { ...init, headers });
            },
          });
          yield* Effect.addFinalizer(() => Effect.promise(() => client.close()));
          yield* Effect.promise(() => client.connect(transport));
          expect(transport.sessionId).toBeDefined();
          return client;
        });
        const client = yield* connect(config);

        const list = Effect.promise(() => client.listTools());
        const call = (
          name: string,
          args: Record<string, unknown>,
          metadata?: Record<string, unknown>,
          caller = client,
        ) =>
          Effect.promise(() =>
            caller.request(
              {
                method: "tools/call",
                params: {
                  name,
                  arguments: args,
                  ...(metadata === undefined ? {} : { _meta: metadata }),
                },
              },
              CallToolResultSchema,
            ),
          );
        const search = (query: string, caller = client) =>
          call(TOOL_SEARCH, { query }, undefined, caller).pipe(
            Effect.map((result) => {
              expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
              const content = result.content[0];
              if (content?.type !== "text") throw new Error("Tool search must return text");
              expect(Buffer.byteLength(content.text, "utf8")).toBeLessThanOrEqual(8_000);
              return JSON.parse(content.text);
            }),
          );

        const coreTools = (yield* list).tools;
        expect(coreTools.map(({ name }) => name).toSorted()).toEqual(
          [...NODEX_APP_CORE_TOOL_NAMES].toSorted(),
        );
        const args = { pageId: "page:test" };
        expect((yield* call("read_page", args)).structuredContent).toMatchObject({ input: args });
        const metadata = { "fixture/metadata": "kept" };
        expect(
          (yield* call(
            TOOL_CALL,
            {
              name: "read_page",
              arguments: { ...args, __nodexExecutionCall: "transport-only" },
            },
            metadata,
          )).structuredContent,
        ).toEqual({ input: args, metadata });

        core = false;
        const all = (yield* list).tools;
        expect(all.map(({ name }) => name).toSorted()).toEqual(
          [
            // This session was not granted the steps capability.
            ...[...NODEX_APP_TASK_TOOL_NAMES].filter((name) => name !== "update_steps"),
            ...configuration.host.tools
              .map(({ name }) => name)
              .filter((name) => !decisionToolNames.includes(name)),
          ].toSorted(),
        );
        for (const descriptor of [...coreTools, ...all].filter(({ name }) =>
          NODEX_APP_CORE_TOOL_NAMES.has(name),
        )) {
          expect(descriptor._meta?.[ANTIGRAVITY_ALWAYS_LOAD], descriptor.name).toBe(true);
        }
        expect(all.find(({ name }) => name === "get_context")?._meta?.["fixture/metadata"]).toBe(1);
        const page = all.find(({ name }) => name === "read_page")!;
        expect((yield* search("read_page")).tools[0]).toEqual({
          name: page.name,
          description: page.description,
          inputSchema: page.inputSchema,
        });
        expect((yield* search("wide_schema")).tools[0]).toEqual({
          name: "wide_schema",
          description: "Wide schema.",
        });
        expect((yield* search("long_description")).tools[0]).toEqual({
          name: "long_description",
          description: expect.stringMatching(/…$/u),
        });
        expect(yield* search("tool_call")).toEqual({ tools: [] });
        const decision = yield* registry.issue({
          threadId,
          providerInstanceId,
          capabilities: new Set(["decision"]),
        });
        yield* bridge.registerNativeSession({
          ...actor,
          credentialId: decision.config.providerSessionId,
        });
        const decisionClient = yield* connect(decision.config);
        const decisionTools = (yield* Effect.promise(() =>
          decisionClient.listTools(),
        )).tools.filter(({ name }) => decisionToolNames.includes(name));
        expect(decisionTools.map(({ name }) => name).toSorted()).toEqual(decisionToolNames);
        for (const tool of decisionTools) {
          expect(tool).not.toHaveProperty("requiredCapability");
          expect(yield* search(tool.name)).toEqual({ tools: [] });
          expect((yield* search(tool.name, decisionClient)).tools[0]?.name).toBe(tool.name);
        }
        expect(
          (yield* call(TOOL_CALL, { name: "read_page", arguments: args })).structuredContent,
        ).toMatchObject({ input: args });
        for (const [target, expected] of [
          [{ name: TOOL_CALL }, "Cannot invoke"],
          [{ name: TOOL_SEARCH }, "Cannot invoke"],
          [{ name: "unknown_tool" }, "Unknown Nodex tool"],
          [{ name: "read_page", arguments: [] }, "arguments must be a JSON object"],
        ] as const) {
          expect(yield* call(TOOL_CALL, target)).toMatchObject({
            isError: true,
            content: [{ type: "text", text: expect.stringContaining(expected) }],
          });
        }
      }).pipe(Effect.provide(http));
    }).pipe(Effect.provide(NodeServices.layer)),
);
