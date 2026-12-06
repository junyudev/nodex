import { expect, it, vi } from "@effect/vitest";
import { EnvironmentId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpServer } from "effect/ai";
import { NODEX_APP_CORE_TOOL_NAMES, isMcpDiscoveryTool } from "@nodex/runtime-shared/nodexAppMcp";
import { DesktopTools, makeDesktopTools } from "../desktopTools/DesktopTools.ts";
import { OrchestratorMcpService } from "../mcp/OrchestratorMcpService.ts";
import * as Exposure from "../mcp/McpToolExposure.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { HostBridge } from "./HostBridge.ts";
import * as HostTools from "./HostTools.ts";
import type { AgentHostTool } from "./Interface.ts";
import { layerTaskRegistration } from "./Mcp.ts";
import { toolInputSchemaProblem } from "./ToolInputSchema.ts";
import budget from "./agentContextBudget.json" with { type: "json" };

// Load the real Desktop catalog at test runtime. The Host and Agent Runtime use separate
// TypeScript projects, so the Runtime's typecheck must not follow the Host's implementation.
const hostTools = Effect.promise(async () => {
  const catalog = await vi.importActual<{
    readonly runtimeHostToolCatalog: readonly AgentHostTool[];
  }>("../../../../src/host/HostToolExecutor.ts");
  return catalog.runtimeHostToolCatalog;
});

// Registration does not execute handlers or start a provider or a database.
const unusedDesktopPort = () => Promise.reject(new Error("Tool handlers are outside this test."));
const layerTools = Layer.unwrap(
  Effect.map(hostTools, (tools) =>
    HostTools.layer({
      home: "/unused",
      cwd: "/unused",
      providers: {},
      host: { tools },
    }),
  ),
).pipe(
  Layer.provide(Layer.merge(layerTaskRegistration, Exposure.layer)),
  Layer.provideMerge(McpServer.McpServer.layer),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(HostBridge)({
        runtimeId: EnvironmentId.make("context-budget"),
        runtimeGeneration: "context-budget",
      }),
      Layer.sync(DesktopTools, () =>
        makeDesktopTools("/unused", {
          admit: unusedDesktopPort,
          observe: unusedDesktopPort,
          ask: unusedDesktopPort,
          isAllowedForChat: unusedDesktopPort,
        }),
      ),
      Layer.mock(ProviderSessionManagerV2)({}),
      Layer.mock(OrchestratorMcpService)({}),
      Layer.mock(ThreadManagementService)({}),
    ),
  ),
);

const listTools = McpServer.McpServer.pipe(
  Effect.map((server) => server.tools),
  Effect.provide(layerTools),
);

const listingBytes = (
  tools: ReadonlyArray<McpServer.McpServer["Service"]["tools"][number]["tool"]>,
) =>
  Buffer.byteLength(
    JSON.stringify(
      tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    ),
    "utf8",
  );

// Every Agent pays for its listing in context. Antigravity also keeps every injected tool only
// while a session's whole catalog, its own MCP servers included, stays small: about 51 KB kept
// every tool, about 84 KB dropped the larger ones. The core listing must stay far below that.
it.effect("the nodex_app listings match their committed context budget", () =>
  Effect.map(listTools, (registered) => {
    const tools = registered
      .filter(({ annotations }) => Exposure.hasToolCapability(annotations, undefined))
      .map(({ tool }) => tool);
    const measured = {
      completeBytes: listingBytes(tools.filter(({ name }) => !isMcpDiscoveryTool(name))),
      coreBytes: listingBytes(tools.filter(({ name }) => NODEX_APP_CORE_TOOL_NAMES.has(name))),
    };
    expect(
      measured,
      `Review any growth in the nodex_app tool listings, then set agentContextBudget.json's nodexApp to ${JSON.stringify(measured)}. Update it when a listing shrinks, too.`,
    ).toEqual(budget.nodexApp);
  }),
);

it.effect("registered inputs keep an object root and document transformed task fields", () =>
  Effect.map(listTools, (registered) => {
    const tools = registered.map(({ tool }) => tool);
    for (const tool of tools)
      expect(toolInputSchemaProblem(tool.inputSchema), tool.name).toBeUndefined();
    const properties = (name: string) =>
      tools.find((tool) => tool.name === name)?.inputSchema.properties;
    expect(properties("delegate_task")?.task).toMatchObject({
      type: "string",
      description: "Self-contained prompt for one delegated task.",
      maxLength: 120_000,
    });
    for (const name of ["task_status", "task_wait"]) {
      expect(properties(name)?.taskId, name).toMatchObject({
        type: "string",
        description: expect.stringContaining("delegate_task"),
      });
    }
  }),
);
