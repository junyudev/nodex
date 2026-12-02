import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ModRegistry,
  type ModRegistryError,
  type RegisteredMod,
} from "../../host/mods/ModRegistry";
import { ModAuthoring, ModAuthoringError, type ModAuthoringEntry } from "./ModAuthoring";

const authoringError = ({ message }: ModRegistryError) => new ModAuthoringError({ message });
const entry = ({ record, package: pkg, diagnostics }: RegisteredMod): ModAuthoringEntry => ({
  record,
  package: pkg,
  diagnostics,
});

/** Agents author Mods through the Profile's Mod registry on this host. */
export const live = Layer.effect(
  ModAuthoring,
  Effect.gen(function* () {
    const registry = yield* ModRegistry;
    return ModAuthoring.of({
      list: registry.inventory.pipe(
        Effect.map((mods) => mods.map(entry)),
        Effect.mapError(authoringError),
      ),
      develop: (folder) =>
        registry.develop(folder).pipe(
          Effect.flatMap(({ id, diagnostics }) =>
            registry
              .readPackage(id)
              .pipe(Effect.map((mod) => ({ mod: mod ? entry(mod) : null, diagnostics }))),
          ),
          // A folder Nodex cannot read yet is a result for its author, not a tool failure.
          Effect.catchTag("ModRegistryError", (error) =>
            error.code === "invalid_input"
              ? Clock.currentTimeMillis.pipe(
                  Effect.map((now) => ({
                    mod: null,
                    diagnostics: {
                      checkedAt: new Date(now).toISOString(),
                      status: "rejected" as const,
                      messages: [{ path: folder, message: error.message }],
                    },
                  })),
                )
              : Effect.fail(authoringError(error)),
          ),
        ),
      diagnostics: (id) =>
        registry.readPackage(id).pipe(
          Effect.map((mod) => mod?.diagnostics ?? null),
          Effect.mapError(authoringError),
        ),
      remove: Effect.fn("ModAuthoring.remove")(function* (id) {
        const record = (yield* registry.list).find((candidate) => candidate.id === id);
        if (!record) return "not_found" as const;
        if (record.source.kind !== "develop") return "not_developing" as const;
        const removed = yield* registry
          .uninstall(id, "develop")
          .pipe(Effect.mapError(authoringError));
        return removed ? ("removed" as const) : ("not_found" as const);
      }),
    });
  }),
);
