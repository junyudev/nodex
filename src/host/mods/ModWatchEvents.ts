import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  AgentRuntimeSessionActivity,
  type AgentRuntimeActivityTransition,
  type SessionActivity,
} from "../../main/agent-runtime/AgentRuntimeSessionActivity";
import {
  ownStatusOf,
  readRunOutcome,
  terminalStatus,
} from "../../main/agent-runtime/AgentRuntimeSessionNotifications";
import { CoreAuthority } from "../../main/core-runtime/CoreAuthority";
import {
  DatabaseNotifierRuntime,
  type PageContentInvalidation,
} from "../../main/host-runtime/DatabaseNotifierRuntime";
import { LibraryModule } from "../../main/library-application/LibraryModule";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { chatContinues } from "../../shared/chat-attention-lane";
import type { ModWatch } from "../../shared/mods/manifest";
import type { ModChatEvent, ModPageEvent, ModWatchEvent } from "../../shared/mods/watch";
import { resourceLocationProjectId } from "../../shared/resource-locations";

export interface WatchedChat {
  readonly title: string;
  readonly projectId: string | null;
  /** Nodex holds a Wait that will wake the chat, so it rests without being finished. */
  readonly holdsWait: boolean;
}

type ChatPhase = "working" | "waiting" | "resting";

/** What a chat does itself, apart from a side chat that asks through it. */
function phaseOf(activity: SessionActivity | null): ChatPhase {
  const status = ownStatusOf(activity);
  if (status === "waiting") return status;
  return chatContinues(status, false) ? "working" : "resting";
}

/**
 * Says each change of what a chat does once. A Run that ends while the chat goes on, through
 * background work, a follow-up or a Wait, is no end: whatever carries the chat on says that.
 */
export const watchChats = ({
  transitions,
  readChat,
  spaceId,
}: {
  readonly transitions: Stream.Stream<AgentRuntimeActivityTransition>;
  /** Null for a chat that is not the person's own. */
  readonly readChat: (sessionId: string) => Effect.Effect<WatchedChat | null, unknown>;
  readonly spaceId: string;
}): Stream.Stream<ModChatEvent> =>
  Stream.suspend(() => {
    /** Chats on the way from one start to its end. */
    const open = new Map<string, { said: ModChatEvent["type"] | null; failed: boolean }>();
    const observe = Effect.fnUntraced(function* (transition: AgentRuntimeActivityTransition) {
      const { before, after, endedRun, sessionId } = transition;
      if ((after ?? before)?.sideChatSourceSessionId !== undefined) return null;
      const chat = open.get(sessionId) ?? { said: null, failed: false };
      const phase = phaseOf(after);
      if (phase !== "resting") open.set(sessionId, chat);
      if (endedRun) {
        const status =
          endedRun.status ?? (yield* readRunOutcome(transition, endedRun.runId))?.status ?? null;
        chat.failed = terminalStatus(status) === "failed";
      }
      if (phase === phaseOf(before)) return null;
      const facts = yield* readChat(sessionId);
      if (!facts || (phase === "resting" && facts.holdsWait)) return null;
      if (phase === "resting") open.delete(sessionId);
      const type = {
        working: "started",
        waiting: "waiting",
        resting: chat.failed ? "failed" : "finished",
      } as const satisfies Record<ChatPhase, ModChatEvent["type"]>;
      if (chat.said === type[phase]) return null;
      chat.said = type[phase];
      const { title, projectId } = facts;
      return {
        watch: "chats",
        type: type[phase],
        chat: { id: sessionId, title, projectId },
        spaceId,
      } satisfies ModChatEvent;
    });
    return transitions.pipe(
      Stream.mapEffect((transition) =>
        observe(transition).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Mods could not be told about a chat").pipe(
              Effect.annotateLogs({ sessionId: transition.sessionId, cause }),
              Effect.as(null),
            ),
          ),
        ),
      ),
      Stream.filter((event) => event !== null),
    );
  });

export type WatchedPage =
  | {
      readonly status: "present";
      readonly title: string;
      readonly projectId: string | null;
      /** Unix milliseconds. */
      readonly createdAt: number;
    }
  | {
      readonly status: "gone";
      /** Null once nothing of the Page is left to read. */
      readonly title: string | null;
      readonly projectId: string | null;
    };

/** A person who pauses this long in a Page has made one change. */
const PAGE_QUIET_MS = 3_000;
/** Someone who never pauses is still followed. */
const PAGE_LONGEST_MS = 20_000;
/** An import changes many Pages at once, and nobody waits for these reads. */
const PAGE_READS = 2;

/** Joins edits of a Page that follow each other, and then says what became of the Page. */
export const watchPages = ({
  invalidations,
  readPage,
  spaceId,
}: {
  readonly invalidations: Stream.Stream<PageContentInvalidation>;
  readonly readPage: (pageId: string) => Effect.Effect<WatchedPage, unknown>;
  readonly spaceId: string;
}): Stream.Stream<ModPageEvent> =>
  Stream.callback<ModPageEvent>((events) =>
    Effect.gen(function* () {
      const since = yield* Clock.currentTimeMillis;
      /** Pages with a follower. `first` is null once the follower took in every edit so far. */
      const followed = new Map<string, { first: number | null; last: number }>();
      /** What was last said about a Page, so a new one is new once and a removal has its title. */
      const said = new Map<string, ModPageEvent>();
      const reads = yield* Semaphore.make(PAGE_READS);
      const fork = yield* FiberSet.makeRuntime<never, void, never>();

      const say = Effect.fnUntraced(
        function* (pageId: string) {
          const page = yield* reads
            .withPermits(1)(readPage(pageId))
            .pipe(Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }));
          const last = said.get(pageId);
          const wasGone = last?.type === "removed";
          const gone = page.status === "gone";
          if (gone && wasGone) return;
          const isNew = wasGone || (!gone && !last && page.createdAt >= since);
          const event: ModPageEvent = {
            watch: "pages",
            type: gone ? "removed" : isNew ? "created" : "changed",
            page: {
              id: pageId,
              title: page.title ?? last?.page.title ?? "",
              projectId: page.projectId ?? (gone ? (last?.page.projectId ?? null) : null),
            },
            spaceId,
          };
          said.set(pageId, event);
          yield* Queue.offer(events, event);
        },
        (effect, pageId) =>
          Effect.catchCause(effect, (cause) =>
            Effect.logWarning("Mods could not be told about a Page").pipe(
              Effect.annotateLogs({ pageId, cause }),
            ),
          ),
      );

      const follow = Effect.fnUntraced(function* (
        pageId: string,
        edits: { first: number | null; last: number },
      ) {
        while (edits.first !== null) {
          const due = Math.min(edits.last + PAGE_QUIET_MS, edits.first + PAGE_LONGEST_MS);
          const wait = due - (yield* Clock.currentTimeMillis);
          if (wait > 0) {
            yield* Effect.sleep(wait);
            continue;
          }
          edits.first = null;
          yield* say(pageId);
        }
        followed.delete(pageId);
      });

      const edited = (pageId: string, now: number) => {
        const known = followed.get(pageId);
        if (known) {
          known.first ??= now;
          known.last = now;
          return;
        }
        const edits = { first: now, last: now };
        followed.set(pageId, edits);
        fork(follow(pageId, edits));
      };
      yield* invalidations.pipe(
        Stream.runForEach((change) =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            // `all` asks readers to look again after a gap. It does not say that a Page changed.
            if (change.kind === "pages") for (const id of change.pageIds) edited(id, now);
            if (change.kind === "document" && change.pageId) edited(change.pageId, now);
          }),
        ),
      );
    }),
  );

const make = Effect.gen(function* () {
  const activity = yield* AgentRuntimeSessionActivity;
  const projects = yield* ProjectWorkspace;
  const notifier = yield* DatabaseNotifierRuntime;
  const library = yield* LibraryModule;
  const spaceId = (yield* CoreAuthority).identity.libraryId;

  const chats = watchChats({
    transitions: activity.transitions,
    readChat: (sessionId) =>
      projects.getProjectSession(sessionId).pipe(
        Effect.map((session) =>
          session && !session.decisionRun
            ? {
                title: session.displayTitle,
                projectId: session.projectId,
                holdsWait: session.wait != null,
              }
            : null,
        ),
      ),
    spaceId,
  });
  const pages = watchPages({
    invalidations: notifier.pageContentInvalidations,
    readPage: Effect.fnUntraced(function* (pageId) {
      const target = yield* library.resolvePageTarget({
        routingContext: { kind: "library" },
        targetPageId: pageId,
      });
      if (target?.status !== "available") return { status: "gone", title: null, projectId: null };
      const location = yield* library.resolveResourceLocation({ kind: "page", pageId });
      const { title, lifecycle, createdAt } = target.page;
      const projectId =
        location?.status === "available" ? resourceLocationProjectId(location.segments) : null;
      return lifecycle === "archived"
        ? { status: "gone", title, projectId }
        : { status: "present", title, projectId, createdAt: Date.parse(createdAt) };
    }),
    spaceId,
  });
  return ModWatchEvents.of({ events: (watch) => (watch === "chats" ? chats : pages) });
});

/**
 * What happens to the chats and Pages of this computer's own Space, for the Mods that watch them.
 * Nodex follows a kind only while something reads its stream, and tells nothing from before.
 */
export class ModWatchEvents extends Context.Service<
  ModWatchEvents,
  { readonly events: (watch: ModWatch) => Stream.Stream<ModWatchEvent> }
>()("nodex/host/mods/ModWatchEvents") {
  static readonly live = Layer.effect(ModWatchEvents, make);
}
