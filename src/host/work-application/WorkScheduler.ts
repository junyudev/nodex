import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { DatabaseNotifierRuntime } from "../../main/host-runtime/DatabaseNotifierRuntime";
import { getLogger } from "../../main/logging/logger";
import { WorkApplication } from "./WorkApplication";

/** Starts share Core and the Runtime with interactive work, so a large pass starts a few at a time. */
const STARTS_IN_FLIGHT = 4;

export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const work = yield* WorkApplication;
  const lane = yield* Semaphore.make(1);
  const logger = getLogger({ component: "work-scheduler" });
  let afterPageId: string | null = null;
  const sweep = lane.withPermits(1)(
    Effect.gen(function* () {
      const ready = yield* core.database.read(
        { kind: "ready_work", project_id: null, limit: 100, after_page_id: afterPageId },
        null,
      );
      if (ready.value.kind !== "ready_work") return;
      afterPageId = ready.value.pages.length === 100 ? ready.value.pages.at(-1)!.page_id : null;
      // Core lists only Pages whose work may start now, so paused work is never read here.
      yield* Effect.forEach(
        ready.value.pages.filter((page) => page.page_work.auto_start),
        (page) => {
          const epoch = createHash("sha256")
            .update(JSON.stringify([page.page_id, page.readiness_epoch]))
            .digest("hex");
          return work
            .startWork({
              pageId: page.page_id,
              launchId: `work:${epoch}`,
              readinessEpoch: page.readiness_epoch,
            })
            .pipe(
              Effect.catchCause(() =>
                Effect.sync(() =>
                  logger.warn("Page work awaits a later readiness pass", { pageId: page.page_id }),
                ),
              ),
            );
        },
        { concurrency: STARTS_IN_FLIGHT, discard: true },
      );
    }).pipe(Effect.catchCause(() => Effect.sync(() => logger.warn("Work readiness pass failed")))),
  );
  return { sweep };
});
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const { sweep } = yield* make;
    const notifier = yield* DatabaseNotifierRuntime;
    yield* Stream.mergeAll(
      [
        notifier.workInvalidations,
        Stream.fromSchedule(Schedule.spaced("60 seconds")).pipe(Stream.map(() => undefined)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.debounce("250 millis"),
      Stream.runForEach(() => sweep),
      Effect.forkScoped,
    );
    yield* sweep.pipe(Effect.forkScoped);
  }),
);
