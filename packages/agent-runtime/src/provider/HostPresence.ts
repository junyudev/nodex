/**
 * Whether someone is at a Nodex window, as the Host last reported it. Checks that only keep what
 * people see current wait for this, so an unattended computer starts no Agents to look.
 *
 * @module provider/HostPresence
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export class HostPresence extends Context.Service<
  HostPresence,
  {
    readonly report: (atWindow: boolean) => Effect.Effect<void>;
    /** Completes at once when someone is there already. */
    readonly awaitSomeoneAtWindow: Effect.Effect<void>;
  }
>()("nodex/runtime/provider/HostPresence") {}

const layerStartingAt = (atWindow: boolean) =>
  Layer.effect(
    HostPresence,
    Effect.gen(function* () {
      const current = yield* SubscriptionRef.make(atWindow);
      return HostPresence.of({
        report: (next) => SubscriptionRef.set(current, next),
        awaitSomeoneAtWindow: SubscriptionRef.changes(current).pipe(
          Stream.filter((present) => present),
          Stream.runHead,
          Effect.asVoid,
        ),
      });
    }),
  );

/** Nobody is there until the Host says so. */
export const layer = layerStartingAt(false);

export const layerTest = layerStartingAt;
