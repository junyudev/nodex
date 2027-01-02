import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { ModNodexToolName } from "../../shared/mods/nodex-tools";

/** Who is calling: an installed Mod, on behalf of the person. */
export interface ModNodexToolCaller {
  readonly modId: string;
  /** The Project it runs for, or null outside a Project. */
  readonly projectId: string | null;
  /** The person started it, or the Mod did because something happened. */
  readonly cause: "person" | "event";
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
