import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ModRegistry } from "../../host/mods/ModRegistry";
import { McpAppSandboxRuntime } from "../host-runtime/McpAppSandboxRuntime";

/** A removed Mod's views forget what they stored, so nothing it kept outlives it. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* ModRegistry;
    const sandbox = yield* McpAppSandboxRuntime;
    yield* registry.removals.pipe(
      Stream.runForEach((id) => sandbox.clearModViewStorage(id).pipe(Effect.ignore)),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
