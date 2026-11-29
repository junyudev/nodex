import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { isAbsolute } from "node:path";
import { modsSchema } from "../../shared/nodex-app-tools/mod-schema";
import { ModAuthoring, type ModAuthoringEntry, type ModAuthoringError } from "../mods/ModAuthoring";
/** The guide is read only when an Agent asks for it, so it stays out of startup. */
const authoringGuide = Effect.promise(() =>
  import("../mods/authoring-guide").then(({ AUTHORING_GUIDE }) => AUTHORING_GUIDE),
);
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";

function summarize({ record, package: pkg }: ModAuthoringEntry) {
  return {
    id: record.id,
    name: record.name,
    sourceKind: record.source.kind,
    enabled: record.enabled,
    contributions: pkg?.mod ?? null,
  };
}

export const make = Effect.gen(function* () {
  const authoring = Option.getOrUndefined(yield* Effect.serviceOption(ModAuthoring));

  return Effect.fn("ModAppTools.execute")(
    function* (input: AppToolInvocation): Effect.fn.Return<CallToolResult, ModAuthoringError> {
      const parsed = parseAppToolArguments(modsSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      const args = parsed.data;
      if (args.operation === "guide")
        return { content: [{ type: "text", text: yield* authoringGuide }] };
      if (!authoring || input.caller.hostId !== "local")
        return toolFailure("mods_unavailable", "The Mod registry is unavailable on this host.");

      switch (args.operation) {
        case "list":
          return toolSuccess({
            mods: (yield* authoring.list).map((mod) => ({
              ...summarize(mod),
              diagnostics: mod.diagnostics,
            })),
          });
        case "develop": {
          if (!isAbsolute(args.folder) || args.folder.includes("\0"))
            return toolFailure("invalid_arguments", "Supply the absolute path to the Mod folder.", {
              issues: [{ path: ["folder"], message: "Expected an absolute folder path." }],
            });
          const { mod, diagnostics } = yield* authoring.develop(args.folder);
          return toolSuccess({
            status: diagnostics.status,
            mod: mod
              ? {
                  ...summarize(mod),
                  skills: mod.package?.skills.map(({ name, valid }) => ({ name, valid })) ?? [],
                  servers:
                    mod.package?.mcpServers.map(({ key, transport }) => ({
                      key,
                      transport: transport.type,
                    })) ?? [],
                }
              : null,
            diagnostics,
          });
        }
        case "diagnostics":
          return toolSuccess({ id: args.id, diagnostics: yield* authoring.diagnostics(args.id) });
        case "remove": {
          const status = yield* authoring.remove(args.id);
          if (status === "not_developing")
            return toolFailure("not_developing", "Only a Developing Mod can be removed here.");
          return toolSuccess({ id: args.id, status });
        }
      }
    },
    Effect.catch((error) => Effect.succeed(toolFailure("mod_operation_failed", error.message))),
  );
});
