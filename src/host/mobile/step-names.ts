import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { NodexToolActivityReference } from "../../shared/tool-activity/nodex-tool-activity";

/** What a Page or chat is called now, or null while nothing can say. */
export type StepNames = (reference: NodexToolActivityReference) => string | null;

export const noStepNames: StepNames = () => null;

/** How long a name is shown before it is read again, in case it was renamed. */
const NAME_LIFETIME_MS = 60_000;
const NAME_READS = 8;

const referenceKey = (reference: NodexToolActivityReference): string =>
  reference.kind === "page" ? `page:${reference.pageId}` : `chat:${reference.sessionId}`;

/**
 * Projects steps with the current names of the Pages and chats they act on. A transcript carries
 * only their identities, so a projection that meets one it cannot name yet runs again once the
 * name is read. Each phone connection keeps its own names, read with its Member's access.
 */
export const makeStepNaming = <R>(
  read: (reference: NodexToolActivityReference) => Effect.Effect<string | null, never, R>,
) => {
  const known = new Map<string, { readonly name: string | null; readonly until: number }>();
  return <A>(project: (names: StepNames) => A): Effect.Effect<A, never, R> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const unread = new Map<string, NodexToolActivityReference>();
      const names: StepNames = (reference) => {
        const key = referenceKey(reference);
        const entry = known.get(key);
        if (!entry || entry.until <= now) unread.set(key, reference);
        return entry?.name ?? null;
      };
      const projected = project(names);
      if (unread.size === 0) return projected;
      yield* Effect.forEach(
        unread,
        ([key, reference]) =>
          Effect.map(read(reference), (name) =>
            known.set(key, { name, until: now + NAME_LIFETIME_MS }),
          ),
        { concurrency: NAME_READS, discard: true },
      );
      return project(names);
    });
};
