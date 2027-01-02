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
import { ModPreview } from "../mods/ModPreview";
import { make as makeModTrial } from "../mods/ModTrial";
import { modPreviewResult } from "../mods/mod-preview-result";
import { captureHostedAppToolAuthority } from "./AppToolCaller";
import { make as makeFullAccess } from "./AppToolFullAccess";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";

function summarize({ record, package: pkg }: ModAuthoringEntry) {
  const mod = pkg?.mod;
  return {
    id: record.id,
    name: record.name,
    sourceKind: record.source.kind,
    enabled: record.enabled,
    // A system prompt's words are in its file, and can be far longer than the rest.
    contributions: mod
      ? {
          ...mod,
          systemPrompts: mod.systemPrompts.map(({ text, ...prompt }) => ({
            ...prompt,
            characters: text?.length ?? null,
          })),
        }
      : null,
  };
}

export const make = Effect.gen(function* () {
  const authoring = Option.getOrUndefined(yield* Effect.serviceOption(ModAuthoring));
  const previews = Option.getOrUndefined(yield* Effect.serviceOption(ModPreview));
  const trial = yield* makeModTrial;
  const hasFullAccess = yield* makeFullAccess;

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
          const authority = yield* captureHostedAppToolAuthority(input.caller);
          const fullAccess = yield* hasFullAccess(authority);
          if (!input.caller.isActive()) return toolFailure("call_withdrawn");
          const developed = yield* authoring.develop(args.folder, {
            sessionId: authority?.runtime?.sessionId ?? null,
            fullAccess,
          });
          if (developed === "declined")
            return toolFailure(
              "review_declined",
              "The person chose not to load this Mod. Ask before you load it again.",
            );
          const { mod, diagnostics } = developed;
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
        case "preview": {
          if (!previews)
            return toolFailure("preview_unavailable", "This host cannot draw a preview.");
          const { operation: _, ...request } = args;
          return yield* previews.preview(request).pipe(
            Effect.map((result) => modPreviewResult(request, result)),
            Effect.catch((error) => Effect.succeed(toolFailure("preview_failed", error.message))),
          );
        }
        case "try": {
          if (!trial) return toolFailure("try_unavailable", "This host cannot run a Mod's code.");
          const { operation: _, ...request } = args;
          return yield* trial(request).pipe(
            Effect.map((result) => toolSuccess({ ...result })),
            Effect.catch(({ message }) => Effect.succeed(toolFailure("try_failed", message))),
          );
        }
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
