import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { MOD_WATCHES, type ModWatch } from "../../shared/mods/manifest";
import type { ModWatchEvent } from "../../shared/mods/watch";
import { ModBackground } from "./ModBackground";
import { ModWatchEvents } from "./ModWatchEvents";

/** A Mod that falls this far behind hears only the latest events. */
const MAX_WAITING = 100;

const projectOf = (event: ModWatchEvent) =>
  event.watch === "chats" ? event.chat.projectId : event.page.projectId;

/** Tells Mods what happened, one event at a time for each Mod. Nothing waits for them. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const background = yield* ModBackground;
    const watchEvents = yield* ModWatchEvents;
    const followed = yield* FiberMap.make<ModWatch>();
    const workers = yield* FiberMap.make<string>();
    const waiting = new Map<string, Queue.Queue<ModWatchEvent>>();

    /** The Mods that watch this and apply where it happened, as they are installed now. */
    const watchersOf = (event: ModWatchEvent) =>
      background.modsFor(projectOf(event)).pipe(
        Effect.map(({ mods }) =>
          mods.filter(({ manifest }) => manifest.watch?.includes(event.watch)),
        ),
        Effect.orElseSucceed(() => []),
      );

    const tell = Effect.fnUntraced(function* (modId: string, event: ModWatchEvent) {
      const mod = (yield* watchersOf(event)).find(({ id }) => id === modId);
      if (!mod) return;
      const { watch, spaceId: _, ...told } = event;
      yield* (
        background
          .run(mod, watch, told, { projectId: projectOf(event), cause: "event" })
          // The Mod's diagnostics have what went wrong. The next event is another try.
          .pipe(Effect.ignore)
      );
    });

    const offer = Effect.fnUntraced(function* (modId: string, event: ModWatchEvent) {
      const queue = waiting.get(modId) ?? (yield* Queue.sliding<ModWatchEvent>(MAX_WAITING));
      waiting.set(modId, queue);
      yield* Queue.offer(queue, event);
      yield* FiberMap.run(
        workers,
        modId,
        Queue.take(queue).pipe(
          Effect.flatMap((next) => tell(modId, next)),
          Effect.forever,
        ),
        { onlyIfMissing: true },
      );
    });

    const follow = (watch: ModWatch) =>
      watchEvents
        .events(watch)
        .pipe(
          Stream.runForEach((event) =>
            Effect.flatMap(watchersOf(event), (mods) =>
              Effect.forEach(mods, ({ id }) => offer(id, event), { discard: true }),
            ),
          ),
        );

    yield* Stream.merge(Stream.make(undefined), background.changes).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const mods = yield* background.all.pipe(Effect.orElseSucceed(() => []));
          const watching = mods.filter(({ manifest }) => manifest.watch);
          for (const modId of waiting.keys()) {
            if (watching.some(({ id }) => id === modId)) continue;
            waiting.delete(modId);
            yield* FiberMap.remove(workers, modId);
          }
          for (const watch of MOD_WATCHES) {
            if (watching.some(({ manifest }) => manifest.watch?.includes(watch)))
              yield* FiberMap.run(followed, watch, follow(watch), { onlyIfMissing: true });
            else yield* FiberMap.remove(followed, watch);
          }
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
