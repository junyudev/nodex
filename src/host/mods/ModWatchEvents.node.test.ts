import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vitest";
import type {
  AgentRuntimeActivityTransition,
  SessionActivity,
} from "../../main/agent-runtime/AgentRuntimeSessionActivity";
import type { PageContentInvalidation } from "../../main/host-runtime/DatabaseNotifierRuntime";
import type { AgentRuntimeProcessConnection } from "../../main/platform/node/AgentRuntimeProcess";
import { watchChats, watchPages, type WatchedChat, type WatchedPage } from "./ModWatchEvents";

const spaceId = "space";

describe("a Mod that watches chats", () => {
  const settings = { title: "Write the report", projectId: "work", holdsWait: false };
  const activity = (
    status: SessionActivity["status"],
    overrides: Partial<SessionActivity> = {},
  ): SessionActivity => ({
    sessionId: "chat",
    threadId: "thread",
    status,
    activeRunId: status === "running" || status === "waiting" ? "run" : null,
    pendingRequestCount: status === "waiting" ? 1 : 0,
    backgroundTasks: [],
    providerInstanceId: "provider",
    model: "model",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  });
  const connection = {
    request: () => Effect.succeed({ status: "failed" }),
  } as unknown as AgentRuntimeProcessConnection;
  type Step = readonly [
    after: SessionActivity | null,
    /** How the Run that ends here ended; null when Nodex has to ask. */
    ended?: string | null,
    chat?: Partial<WatchedChat> | null,
  ];
  /** What a Mod hears while a chat goes through these states, each following the one before. */
  const heard = (from: SessionActivity | null, steps: readonly Step[]) => {
    let chat: WatchedChat | null = settings;
    let before = from;
    return watchChats({
      spaceId,
      readChat: () => Effect.sync(() => chat),
      transitions: Stream.fromIterable(steps).pipe(
        // Each state is read before the next one arrives, as it happens live.
        Stream.rechunk(1),
        Stream.map(([after, ended, facts]): AgentRuntimeActivityTransition => {
          chat = facts === null ? null : { ...settings, ...facts };
          const transition = {
            connection,
            sessionId: "chat",
            rootThreadId: "thread",
            before,
            after,
            endedRun: ended === undefined ? null : { runId: "run", status: ended },
          };
          before = after;
          return transition;
        }),
      ),
    }).pipe(
      Stream.runCollect,
      Effect.map((events) => events.map(({ type }) => type)),
    );
  };

  it.effect("hears each start, question and end once", () =>
    Effect.gen(function* () {
      expect(
        yield* heard(null, [
          [activity("running")],
          [activity("running", { model: "another" })],
          [activity("waiting")],
          [activity("waiting", { pendingRequestCount: 2 })],
          [activity("running")],
          [null, "completed"],
          [activity("running")],
          [null, "interrupted"],
        ]),
      ).toEqual(["started", "waiting", "started", "finished", "started", "finished"]);
      const [event] = yield* watchChats({
        spaceId,
        readChat: () => Effect.succeed(settings),
        transitions: Stream.make({
          connection,
          sessionId: "chat",
          rootThreadId: "thread",
          before: null,
          after: activity("running"),
          endedRun: null,
        }),
      }).pipe(Stream.runCollect);
      expect(event).toEqual({
        watch: "chats",
        type: "started",
        chat: { id: "chat", title: "Write the report", projectId: "work" },
        spaceId,
      });
    }),
  );

  it.effect("hears a failure only when the chat stops at it", () =>
    Effect.gen(function* () {
      expect(yield* heard(activity("running"), [[null, "failed"]])).toEqual(["failed"]);
      expect(yield* heard(activity("running"), [[null, null]])).toEqual(["failed"]);
      // The next Run took over, so only its end counts.
      expect(
        yield* heard(activity("running"), [
          [activity("running", { activeRunId: "next" }), "failed"],
          [null, "completed"],
        ]),
      ).toEqual(["finished"]);
    }),
  );

  it.effect("hears no end while background work or a Wait carries the chat on", () =>
    Effect.gen(function* () {
      expect(
        yield* heard(null, [
          [activity("running")],
          [activity("background"), "completed"],
          [null, undefined, { holdsWait: true }],
          [activity("running")],
          [null, "completed"],
        ]),
      ).toEqual(["started", "finished"]);
    }),
  );

  it.effect("hears nothing of side chats and chats that are not the person's", () =>
    Effect.gen(function* () {
      const side = { sideChatSourceSessionId: "source" };
      expect(
        yield* heard(null, [[activity("running", side)], [activity("waiting", side)], [null]]),
      ).toEqual([]);
      expect(yield* heard(null, [[activity("running"), undefined, null]])).toEqual([]);
      // A side chat asks through its source, which itself goes on working.
      expect(
        yield* heard(activity("running"), [[activity("waiting", { ownStatus: "running" })]]),
      ).toEqual([]);
    }),
  );
});

describe("a Mod that watches Pages", () => {
  const present = (title: string, createdAt = -1): WatchedPage => ({
    status: "present",
    title,
    projectId: "work",
    createdAt,
  });
  const open = Effect.gen(function* () {
    const invalidations = yield* PubSub.unbounded<PageContentInvalidation>();
    const pages = new Map<string, WatchedPage>();
    const reads: string[] = [];
    const heard: string[] = [];
    yield* watchPages({
      spaceId,
      invalidations: Stream.fromPubSub(invalidations),
      readPage: (pageId) =>
        Effect.suspend(() => {
          reads.push(pageId);
          const page = pages.get(pageId);
          return page ? Effect.succeed(page) : Effect.fail(new Error("Core is not ready"));
        }),
    }).pipe(
      Stream.runForEach(({ type, page }) =>
        Effect.sync(() => heard.push(`${type} ${page.id} ${page.title} ${page.projectId}`)),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* TestClock.adjust(0);
    const edit = (change: PageContentInvalidation) =>
      PubSub.publish(invalidations, change).pipe(Effect.andThen(TestClock.adjust(0)));
    return {
      pages,
      reads,
      type: (pageId: string) => edit({ kind: "document", documentId: `of ${pageId}`, pageId }),
      edit,
      /** What it heard since the last time. */
      heard: Effect.sync(() => heard.splice(0)),
    };
  });

  it.effect("hears edits that follow each other as one change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { pages, reads, type, edit, heard } = yield* open;
        pages.set("a", present("Draft")).set("b", present("Other"));
        yield* type("a");
        yield* TestClock.adjust("2 seconds");
        yield* type("a");
        yield* edit({ kind: "pages", pageIds: ["b"] });
        yield* edit({ kind: "all" });
        yield* edit({ kind: "document", documentId: "canvas", pageId: null });
        yield* TestClock.adjust("2900 millis");
        expect(yield* heard).toEqual([]);
        yield* TestClock.adjust("100 millis");
        expect((yield* heard).sort()).toEqual(["changed a Draft work", "changed b Other work"]);

        // Someone who types without a pause is heard of before they stop.
        for (let second = 0; second < 30; second++) {
          yield* type("a");
          yield* TestClock.adjust("1 second");
        }
        expect(yield* heard).toEqual(["changed a Draft work"]);
        yield* TestClock.adjust("1 minute");
        expect(yield* heard).toEqual(["changed a Draft work"]);
        expect(reads.sort()).toEqual(["a", "a", "a", "b"]);
      }),
    ),
  );

  it.effect("hears of a new Page and a removed one once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { pages, type, heard } = yield* open;
        const settle = TestClock.adjust("3 seconds").pipe(Effect.andThen(heard));
        pages.set("a", present("New", 1));
        yield* type("a");
        expect(yield* settle).toEqual(["created a New work"]);
        yield* type("a");
        expect(yield* settle).toEqual(["changed a New work"]);
        pages.set("a", { status: "gone", title: null, projectId: null });
        yield* type("a");
        expect(yield* settle).toEqual(["removed a New work"]);
        yield* type("a");
        expect(yield* settle).toEqual([]);
        pages.set("a", present("New", 1));
        yield* type("a");
        expect(yield* settle).toEqual(["created a New work"]);
      }),
    ),
  );

  it.effect("keeps following a Page it could not read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { pages, type, heard } = yield* open;
        yield* type("a");
        yield* TestClock.adjust("10 seconds");
        expect(yield* heard).toEqual([]);
        pages.set("a", present("Back"));
        yield* type("a");
        yield* TestClock.adjust("3 seconds");
        expect(yield* heard).toEqual(["changed a Back work"]);
      }),
    ),
  );
});
