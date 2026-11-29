import * as Context from "effect/Context";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { AgentPluginPackage } from "../../shared/agent-plugins/types";
import type { ModDiagnostics, ModRecord } from "../../shared/mods/registry";

export interface ModAuthoringEntry {
  readonly record: ModRecord;
  readonly package: Pick<AgentPluginPackage, "mod" | "skills" | "mcpServers"> | null;
  readonly diagnostics: ModDiagnostics | null;
}

export interface ModDevelopResult {
  readonly mod: ModAuthoringEntry | null;
  /** The current read, including when no package identity could be read. */
  readonly diagnostics: Omit<ModDiagnostics, "id"> & { readonly id?: ModDiagnostics["id"] };
}

/** The chat an Agent loads a folder from. */
export interface ModDevelopCaller {
  readonly sessionId: string | null;
  /** The person already lets this Agent run anything on their computer. */
  readonly fullAccess: boolean;
}

export class ModAuthoringError extends Data.TaggedError("ModAuthoringError")<{
  /** An actionable message suitable for the Agent. */
  readonly message: string;
}> {}

/** The desktop bridge to the Profile's Mod registry. */
export interface ModAuthoringService {
  readonly list: Effect.Effect<readonly ModAuthoringEntry[], ModAuthoringError>;
  /**
   * Loads or reloads a folder in place. Without Full access, a folder the person has not approved
   * for this Mod waits for their review.
   */
  readonly develop: (
    folder: string,
    caller: ModDevelopCaller,
  ) => Effect.Effect<ModDevelopResult | "declined", ModAuthoringError>;
  readonly diagnostics: (id: string) => Effect.Effect<ModDiagnostics | null, ModAuthoringError>;
  /** Check the source kind as part of removal. The source folder remains on disk. */
  readonly remove: (
    id: string,
  ) => Effect.Effect<"removed" | "not_found" | "not_developing", ModAuthoringError>;
}

export class ModAuthoring extends Context.Service<ModAuthoring, ModAuthoringService>()(
  "nodex/main/ModAuthoring",
) {}
