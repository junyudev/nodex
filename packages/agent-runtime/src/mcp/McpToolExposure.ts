import {
  ANTIGRAVITY_ALWAYS_LOAD,
  NODEX_APP_CORE_TOOL_NAMES,
  TOOL_CALL,
  TOOL_SEARCH,
  isMcpDiscoveryTool,
} from "@nodex/runtime-shared/nodexAppMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";
import { McpInvocationContext, type McpCapability } from "./McpInvocationContext.ts";
import { advertiseMcpTool } from "./McpToolAdvertisement.ts";

type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];

export const RequiredToolCapability = Context.Reference<McpCapability | undefined>(
  "nodex/runtime/mcp/RequiredToolCapability",
  { defaultValue: () => undefined },
);

export const hasToolCapability = (
  annotations: Registration["annotations"],
  capabilities: ReadonlySet<McpCapability> | undefined,
): boolean => {
  const required = Context.get(annotations, RequiredToolCapability);
  return required === undefined || capabilities?.has(required) === true;
};

/**
 * The one seam every `nodex_app` tool registers through: a compact declaration, then the
 * catalog policy. `parameters` is the decoder's own schema when the tool has one.
 */
export const advertiseTool = (
  registration: Registration,
  parameters?: Schema.Constraint,
): Registration => {
  const { annotations } = registration;
  const tool = advertiseMcpTool(registration.tool, parameters);
  const core = NODEX_APP_CORE_TOOL_NAMES.has(tool.name);
  const enabled = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  return {
    ...registration,
    tool: core
      ? // oxlint-disable-next-line typescript/no-misused-spread -- Reconstructs the MCP descriptor with its original prototype and merged metadata.
        new McpSchema.Tool({ ...tool, _meta: { ...tool._meta, [ANTIGRAVITY_ALWAYS_LOAD]: true } })
      : tool,
    annotations: Context.add(annotations, McpSchema.EnabledWhen, (profile) => {
      if (enabled?.(profile) === false) return false;
      // Effect 4.0.6 shares EnabledWhen between listing and calling. The HTTP RPC
      // fiber inherits ingress context, so only its list requests apply exposure.
      const fiber = Fiber.getCurrent();
      const invocation = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
      if (invocation?.request?.method !== "tools/list") return true;
      if (!hasToolCapability(annotations, invocation.capabilities)) return false;
      if (invocation.thread !== undefined && invocation.request.toolExposure === "core")
        return core;
      return !isMcpDiscoveryTool(tool.name);
    }),
  };
};

const maxResults = 10;
// Keep the inline result below clients' roughly 10 KB truncation threshold.
const maxResultBytes = 8_000;
type SearchMatch = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: McpSchema.Tool["inputSchema"];
};

function searchCatalog(tools: ReadonlyArray<Registration["tool"]>, query: string): string {
  const terms = new Set(
    query
      .toLowerCase()
      .split(/[^a-z0-9_]+/u)
      .filter(Boolean),
  );
  const ranked = tools
    .filter(({ name }) => !isMcpDiscoveryTool(name))
    .map(({ name, description = "", inputSchema }) => {
      const toolName = name.toLowerCase();
      const summary = description.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (term === toolName) score += 100;
        else if (toolName.includes(term)) score += 3;
        else if (summary.includes(term)) score += 1;
      }
      return { score, match: { name, description, inputSchema } };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.match.name.localeCompare(b.match.name))
    .slice(0, maxResults);

  const matches: SearchMatch[] = [];
  const fits = (match: SearchMatch) =>
    Buffer.byteLength(JSON.stringify({ tools: [...matches, match] }), "utf8") <= maxResultBytes;
  for (const { match } of ranked) {
    if (fits(match)) {
      matches.push(match);
      continue;
    }
    const summary = { name: match.name, description: match.description };
    if (fits(summary)) {
      matches.push(summary);
      continue;
    }
    if (!fits({ ...summary, description: "…" })) continue;
    const characters = Array.from(summary.description);
    let lower = 0;
    let upper = characters.length;
    const truncate = (length: number) => characters.slice(0, length).join("") + "…";
    while (lower < upper) {
      const midpoint = Math.ceil((lower + upper) / 2);
      if (fits({ ...summary, description: truncate(midpoint) })) lower = midpoint;
      else upper = midpoint - 1;
    }
    matches.push({ ...summary, description: truncate(lower) });
  }
  return JSON.stringify({ tools: matches });
}

const textResult = (text: string, isError = false) =>
  new McpSchema.CallToolResult({ isError, content: [{ type: "text", text }] });
const maxQueryLength = 500;
const searchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(maxQueryLength)),
});
const decodeSearchInput = Schema.decodeUnknownEffect(searchInput);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    yield* server.addTool(
      advertiseTool({
        tool: new McpSchema.Tool({
          name: TOOL_SEARCH,
          description:
            "Find Nodex tools missing from your tool list, with their input schemas. Run one with tool_call.",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string", maxLength: maxQueryLength } },
            required: ["query"],
          },
          annotations: { readOnlyHint: true },
        }),
        annotations: Context.empty(),
        handle: (input: unknown) =>
          Effect.withFiber((fiber) => {
            const invocation = Context.getOrUndefined(fiber.context, McpInvocationContext);
            if (invocation?.thread === undefined) {
              return Effect.succeed(
                textResult("tool_search requires a Nodex chat credential.", true),
              );
            }
            return decodeSearchInput(input).pipe(
              Effect.map(({ query }) =>
                textResult(
                  searchCatalog(
                    server.tools
                      .filter(({ annotations }) =>
                        hasToolCapability(annotations, invocation.capabilities),
                      )
                      .map(({ tool }) => tool),
                    query,
                  ),
                ),
              ),
              Effect.orElseSucceed(() =>
                textResult(`query must be a string of at most ${maxQueryLength} characters.`, true),
              ),
            );
          }),
      }),
    );
    yield* server.addTool(
      advertiseTool({
        tool: new McpSchema.Tool({
          name: TOOL_CALL,
          description: "Run a Nodex tool by its exact name, with arguments matching its schema.",
          inputSchema: {
            type: "object",
            properties: { name: { type: "string" }, arguments: { type: "object" } },
            required: ["name"],
          },
        }),
        annotations: Context.empty(),
        // Ingress dispatches the underlying tool on authenticated HTTP requests.
        handle: () =>
          Effect.succeed(textResult("tool_call requires a Nodex chat credential.", true)),
      }),
    );
  }),
);
