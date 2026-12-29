import type { WebContents } from "electron";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/** How many hold each window awake, by the id of its WebContents. */
const holds = new Map<number, number>();

/**
 * Keeps a window at full speed until the Scope closes. Nodex slows down a window that is hidden or
 * covered, and such a window draws nothing, so one that has to answer or draw would be late or never
 * do it.
 */
export const keepWindowAwake = (
  contents: Pick<WebContents, "id" | "isDestroyed" | "setBackgroundThrottling">,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.suspend(() => {
    const { id } = contents;
    return Effect.acquireRelease(
      Effect.sync(() => {
        const held = holds.get(id) ?? 0;
        holds.set(id, held + 1);
        if (held === 0) contents.setBackgroundThrottling(false);
      }),
      () =>
        Effect.sync(() => {
          const held = (holds.get(id) ?? 1) - 1;
          if (held > 0) return void holds.set(id, held);
          holds.delete(id);
          if (!contents.isDestroyed()) contents.setBackgroundThrottling(true);
        }),
    );
  });
