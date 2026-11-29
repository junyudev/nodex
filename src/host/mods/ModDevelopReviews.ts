import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import type { ModPackagePreview } from "../../shared/codex-plugin-management";
import {
  ModRegistry,
  ModRegistryError,
  type AuthorizeLogo,
  type DevelopCandidate,
  type ModDevelopment,
} from "./ModRegistry";

interface PendingReview {
  readonly id: string;
  readonly sessionId: string | null;
  /** The latest read, when the Agent asks again for a folder that is still waiting. */
  candidate: DevelopCandidate;
  readonly outcome: Deferred.Deferred<ModDevelopment | null, ModRegistryError>;
  waiting: number;
}

export interface PendingModDevelopReview {
  readonly id: string;
  readonly sessionId: string | null;
  readonly preview: ModPackagePreview;
}

/**
 * Lets the person decide whether an Agent may load a folder. A Developing Mod's servers run
 * outside the chat's sandbox, so an Agent the person has not given Full access waits here. What
 * the person approves is one Mod name from one folder: the registry reloads it as it changes, and
 * the same name from another folder asks again.
 */
export const makeModDevelopReviews = Effect.fn("ModDevelopReviews.make")(function* (
  registry: Pick<ModRegistry["Service"], "inspectDevelop" | "develop" | "preview">,
) {
  const pending = new Map<string, PendingReview>();
  const events = yield* PubSub.sliding<void>(1);
  yield* Effect.addFinalizer(() => PubSub.shutdown(events));
  const emit = PubSub.publish(events, undefined);

  const join = (candidate: DevelopCandidate, sessionId: string | null) =>
    Effect.gen(function* () {
      const asked = [...pending.values()].find(
        (review) =>
          review.candidate.path === candidate.path && review.candidate.name === candidate.name,
      );
      const review: PendingReview = asked ?? {
        id: randomUUID(),
        sessionId,
        candidate,
        outcome: yield* Deferred.make<ModDevelopment | null, ModRegistryError>(),
        waiting: 0,
      };
      review.candidate = candidate;
      review.waiting++;
      pending.set(review.id, review);
      yield* emit;
      return review;
    });
  // An Agent that stopped waiting withdraws its question, so nothing loads after its turn.
  const leave = (review: PendingReview) =>
    Effect.suspend(() =>
      --review.waiting === 0 && pending.delete(review.id) ? Effect.asVoid(emit) : Effect.void,
    );

  return {
    /** Loads a folder the person approved, now or earlier. Null means they declined. */
    develop: Effect.fn("ModDevelopReviews.develop")(function* (
      folder: string,
      sessionId: string | null,
    ) {
      const candidate = yield* registry.inspectDevelop(folder);
      if (candidate.loaded) return yield* registry.develop(candidate.path, candidate);
      return yield* Effect.acquireUseRelease(
        join(candidate, sessionId),
        ({ outcome }) => Deferred.await(outcome),
        leave,
      );
    }),
    pending: (authorizeLogo?: AuthorizeLogo) =>
      Effect.sync(() =>
        [...pending.values()].map(({ id, sessionId, candidate }): PendingModDevelopReview => ({
          id,
          sessionId,
          preview: registry.preview(
            candidate.package,
            candidate.path,
            candidate.path,
            authorizeLogo,
          ),
        })),
      ),
    answer: Effect.fn("ModDevelopReviews.answer")(function* (id: string, approved: boolean) {
      const review = pending.get(id);
      if (!review)
        return yield* new ModRegistryError({
          code: "not_found",
          message: "The Agent is no longer waiting for this Mod.",
        });
      pending.delete(id);
      const outcome = approved
        ? yield* registry.develop(review.candidate.path, review.candidate).pipe(Effect.exit)
        : Exit.succeed(null);
      yield* Deferred.done(review.outcome, outcome);
      yield* emit;
      yield* outcome;
    }, Effect.uninterruptible),
    changes: Stream.fromPubSub(events),
  };
});

export class ModDevelopReviews extends Context.Service<
  ModDevelopReviews,
  Effect.Success<ReturnType<typeof makeModDevelopReviews>>
>()("nodex/host/mods/ModDevelopReviews") {
  static readonly live = Layer.effect(
    ModDevelopReviews,
    Effect.gen(function* () {
      return yield* makeModDevelopReviews(yield* ModRegistry);
    }),
  );
}
