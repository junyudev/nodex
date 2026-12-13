import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as EventSink from "../EventSink.ts";
import * as ProviderCommitBatch from "../ProviderCommitBatch.ts";

/**
 * An event sink with the given methods whose provider streams keep their real order: snapshots
 * on the shared writer, other items after their stream's snapshots. Its commit adds nothing, so
 * the mocked writes see what a stream wrote and when. Its writer outlives the layer, as the
 * process-lifetime sink outlives the Runs it observes, which keep running after they start.
 */
export const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.unwrap(
    ProviderCommitBatch.make((work) => work).pipe(
      Effect.provideService(Scope.Scope, Scope.makeUnsafe()),
      Effect.map((coordinator) =>
        Layer.mock(EventSink.EventSinkV2)({
          consumeProviderEvents: coordinator.consume,
          ...implementation,
        }),
      ),
    ),
  );
