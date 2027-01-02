import type { EngineDescription } from "@nodex/mod/protocol";
import * as Effect from "effect/Effect";
import { z } from "zod";
import type { ModManifest } from "../../shared/mods/manifest";
import type { ModModules } from "../../shared/mods/module-loader";
import { MOD_PLACES } from "../../shared/mods/places";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import type { ModEngine } from "./ModEngine";

/** The module's own code can change this answer, which then only misleads its author. */
const description = z
  .object({ commands: z.array(z.string()), places: z.array(z.string()) })
  .catch({ commands: [], places: [] });

/** What the manifest promises and the module has no function for. */
function missingFunctions(
  { commands, message, watch }: ModManifest,
  path: string,
  described: z.output<typeof description>,
): readonly ModDiagnosticMessage[] {
  const declared: readonly EngineDescription["places"][number][] = [
    ...(message?.guard ? (["guard"] as const) : []),
    ...(message?.rewrite ? (["rewrite"] as const) : []),
    ...(watch ?? []),
  ];
  return [
    ...commands
      .filter(({ id, server }) => server === undefined && !described.commands.includes(id))
      .map(({ id }) => `commands["${id}"]`),
    ...declared
      .filter((place) => !described.places.includes(place))
      .map((place) => MOD_PLACES[place].handler),
  ].map((handler) => ({
    path,
    message: `mod.json needs the function ${handler}, which the module does not have.`,
  }));
}

/** Starts a compiled module once, to name what its author would otherwise find out in use. */
export const inspectModMain =
  (engine: ModEngine["Service"]) => (digest: string, program: ModModules, manifest: ModManifest) =>
    engine
      .run({
        instance: digest,
        once: true,
        program,
        fn: "describe",
        input: null,
        stored: Effect.succeed({ values: {}, revision: 0 }),
        language: "en",
        budgetMs: 1_000,
        deadlineMs: 5_000,
      })
      .pipe(
        Effect.map((described) =>
          missingFunctions(manifest, program.entry, description.parse(described)),
        ),
        Effect.catch(({ message, path = program.entry }) => Effect.succeed([{ path, message }])),
      );
