import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ModRegistry,
  type ModRegistryError,
  type RegisteredMod,
} from "../../host/mods/ModRegistry";
import { ModDevelopReviews } from "../../host/mods/ModDevelopReviews";
import { ModAuthoring, ModAuthoringError, type ModAuthoringEntry } from "./ModAuthoring";

const authoringError = ({ message }: ModRegistryError) => new ModAuthoringError({ message });
/** What went wrong in a Mod the person installed is for them: it can quote what the Mod worked on. */
const entry = ({ record, package: pkg, diagnostics }: RegisteredMod): ModAuthoringEntry => ({
  record,
  package: pkg,
  diagnostics: record.source.kind === "develop" ? diagnostics : null,
});

/** Agents author Mods through the Profile's Mod registry on this host. */
export const live = Layer.effect(
  ModAuthoring,
  Effect.gen(function* () {
    const registry = yield* ModRegistry;
    const reviews = yield* ModDevelopReviews;
    return ModAuthoring.of({
      list: registry.inventory.pipe(
        Effect.map((mods) => mods.map(entry)),
        Effect.mapError(authoringError),
      ),
      develop: Effect.fn("ModAuthoring.develop")(
        function* (folder, { fullAccess, sessionId }) {
          const loaded = yield* fullAccess
            ? registry.develop(folder)
            : reviews.develop(folder, sessionId);
          if (!loaded) return "declined" as const;
          const mod = yield* registry.readPackage(loaded.id);
          return { mod: mod ? entry(mod) : null, diagnostics: loaded.diagnostics };
        },
        (effect, folder) =>
          effect.pipe(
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
      ),
      diagnostics: (id) =>
        registry.readPackage(id).pipe(
          Effect.map((mod) => (mod ? entry(mod).diagnostics : null)),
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
