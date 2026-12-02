import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { ModNodexToolName } from "../../shared/mods/nodex-tools";

/** Who is calling: an installed Mod's view, on behalf of the person using it. */
export interface ModNodexToolCaller {
  readonly modId: string;
  /** The Project the view was opened in, or null for one opened outside a Project. */
  readonly projectId: string | null;
}

/**
 * Runs the Nodex tools a Mod declares. Callers check the declaration; this service only executes.
 * A tool failure is returned as an `isError` result, as an MCP server would.
 */
export interface ModNodexToolsService {
  readonly call: (
    caller: ModNodexToolCaller,
    name: ModNodexToolName,
    args: Record<string, unknown> | undefined,
  ) => Effect.Effect<CallToolResult>;
}

export class ModNodexTools extends Context.Service<ModNodexTools, ModNodexToolsService>()(
  "nodex/main/ModNodexTools",
) {}
