import * as Effect from "effect/Effect";
import { outcomeUnknown } from "./operations";
import { RpcFailure } from "./rpc-client";

/**
 * Commands a person sends again by hand when one may not have arrived. The same content sent again
 * is the same command: it keeps the identities it was prepared with, so its Host cannot apply it
 * twice, and the photos it already uploaded. Changed content is a new command.
 */
export function makeSubmissions<Prepared>(busy: string) {
  const attempts = new Map<string, { key: string; prepared: Prepared; running: boolean }>();
  const slotKey = (hostId: string, slot: string) => JSON.stringify([hostId, slot]);
  return {
    submit: Effect.fn("MobileSubmissions.submit")(function* <A>(
      { hostId, slot = "" }: { readonly hostId: string; readonly slot?: string },
      content: unknown,
      prepare: () => Prepared,
      send: (prepared: Prepared) => Effect.Effect<A, RpcFailure>,
    ) {
      const at = slotKey(hostId, slot);
      const previous = attempts.get(at);
      if (previous?.running) return yield* Effect.fail(new RpcFailure("conflict", busy, false));
      const key = JSON.stringify(content);
      const attempt =
        previous?.key === key ? previous : { key, prepared: prepare(), running: false };
      attempt.running = true;
      attempts.set(at, attempt);
      const settle = (known: boolean) =>
        Effect.sync(() => {
          attempt.running = false;
          if (known && attempts.get(at) === attempt) attempts.delete(at);
        });
      return yield* send(attempt.prepared).pipe(
        Effect.tap(() => settle(true)),
        Effect.tapError((failure) => settle(!outcomeUnknown(failure))),
        Effect.onInterrupt(() => settle(false)),
      );
    }),
    forgetHost: (hostId: string) => {
      for (const at of attempts.keys())
        if ((JSON.parse(at) as [string, string])[0] === hostId) attempts.delete(at);
    },
  };
}
