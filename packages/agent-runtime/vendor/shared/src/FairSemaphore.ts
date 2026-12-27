import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Semaphore from "effect/Semaphore";

export interface FairSemaphore extends Semaphore.Semaphore {
  /** Whether anyone is waiting for a permit now. */
  readonly contended: () => boolean;
}

interface Waiter {
  readonly permits: number;
  readonly resume: () => void;
}

/**
 * A semaphore whose waiters take their turns in the order they came.
 *
 * With Effect's own, a fiber that releases a permit and at once takes it again goes ahead of
 * everyone waiting, because waiters are only told to try again. Work that does so in a loop, such as
 * a chat recording a backlog, keeps every other waiter out until the loop ends. Here a release hands
 * its permits to whoever has waited longest, and a newcomer queues behind them.
 */
export const make = (permits: number): Effect.Effect<FairSemaphore> =>
  Effect.sync(() => makeUnsafe(permits));

const makeUnsafe = (initialPermits: number): FairSemaphore => {
  let total = initialPermits;
  let taken = 0;
  const waiting = new Set<Waiter>();
  const canTake = (permits: number) => waiting.size === 0 && total - taken >= permits;

  const serve = () => {
    for (const waiter of waiting) {
      if (total - taken < waiter.permits) return;
      waiting.delete(waiter);
      taken += waiter.permits;
      waiter.resume();
    }
  };
  // Waiters resume from a task of their own instead of inside the fiber that released.
  const release = (permits: number) =>
    Effect.withFiber<number>((fiber) => {
      taken -= permits;
      if (waiting.size > 0) fiber.currentDispatcher.scheduleTask(serve, 0);
      return Effect.succeed(total - taken);
    });

  const take = (permits: number): Effect.Effect<number> =>
    Effect.suspend(() => {
      if (canTake(permits)) {
        taken += permits;
        return Effect.succeed(permits);
      }
      return Effect.callback<number>((resume) => {
        const waiter = { permits, resume: () => resume(Effect.succeed(permits)) };
        waiting.add(waiter);
        // Runs only when the wait is interrupted: before its turn, or with a turn it never saw.
        return Effect.suspend(() => release(waiting.delete(waiter) ? 0 : permits));
      });
    });

  const withPermits =
    (permits: number) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.andThen(restore(take(permits)), Effect.ensuring(restore(effect), release(permits))),
      );

  return {
    contended: () => waiting.size > 0,
    resize: (permits) =>
      Effect.suspend(() => {
        total = permits;
        return Effect.asVoid(release(0));
      }),
    take,
    takeIfAvailable: (permits) =>
      Effect.sync(() => {
        if (!canTake(permits)) return false;
        taken += permits;
        return true;
      }),
    release,
    releaseAll: Effect.suspend(() => release(taken)),
    withPermits,
    withPermit: withPermits(1),
    withPermitsIfAvailable: (permits) => (effect) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          if (!canTake(permits)) return Effect.succeed(Option.none());
          taken += permits;
          return Effect.ensuring(restore(Effect.asSome(effect)), release(permits));
        }),
      ),
  };
};
