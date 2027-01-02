import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { ExternalConversation, ExternalHistoryState } from "../../shared/external-history";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { MainConfig } from "../app/MainConfig";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { make, type ExternalChatCatalog } from "./ExternalHistory";

const conversation: ExternalConversation = {
  id: "0a8f2f0e-4a8f-4c1e-9d7e-0f6c1f2f9b11",
  threadId: "native:claude-code:0a8f2f0e",
  home: "/home/claude",
  title: "Why do uploads fail?",
  cwd: null,
  branch: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  sourceRemovedAt: null,
};
const unset: ExternalHistoryState = { access: "unset", found: true };
const read: ExternalHistoryState = { access: "granted", scan: null, covered: true, failed: 0 };

/** A Runtime that has read everything. The next look at it answers once `answer` is released. */
const fixture = Effect.gen(function* () {
  let granted = false;
  let held: {
    readonly asked: Deferred.Deferred<void>;
    readonly answer: Deferred.Deferred<void>;
  } | null = null;
  const imported = yield* PubSub.unbounded<string>();
  const runtime = {
    importedConversations: Stream.fromPubSub(imported),
    externalHistoryState: Effect.sync(() => (granted ? read : unset)),
    setExternalHistoryAccess: (next: boolean) => Effect.sync(() => void (granted = next)),
    followExternalHistory: Effect.gen(function* () {
      const found = granted
        ? { state: read, conversations: [conversation] }
        : { state: unset, conversations: [] };
      const waiting = held;
      held = null;
      if (waiting) {
        yield* Deferred.succeed(waiting.asked, undefined);
        yield* Deferred.await(waiting.answer);
      }
      return found;
    }),
  } as unknown as AgentRuntimeApplication["Service"];
  const history = yield* make.pipe(
    Effect.provideService(AgentRuntimeApplication, runtime),
    Effect.provideService(ProjectWorkspace, {} as ProjectWorkspace["Service"]),
    Effect.provideService(MainConfig, { nodexHome: "/home/nodex" } as MainConfig["Service"]),
  );
  return {
    history,
    /** Nodex now holds a copy. Looks that began earlier still list the original. */
    importCopy: PubSub.publish(imported, conversation.id),
    holdNextLook: Effect.gen(function* () {
      held = { asked: yield* Deferred.make<void>(), answer: yield* Deferred.make<void>() };
      return held;
    }),
    titles: Effect.map(history.catalog, ({ chats }) => chats.map(({ title }) => title)),
  };
});

const found = (history: { readonly changes: Stream.Stream<ExternalChatCatalog> }, count: number) =>
  history.changes.pipe(
    Stream.filter(({ covered, chats }) => covered && chats.length === count),
    Stream.runHead,
  );

describe("External history", () => {
  it.effect("says everything is read only once a search can find it", () =>
    Effect.gen(function* () {
      const { history, holdNextLook, titles } = yield* fixture;
      const look = yield* holdNextLook;
      const state = yield* history.setAccess(true);
      assert.deepEqual(state, { ...read, covered: false });
      yield* Deferred.await(look.asked);
      assert.isFalse((yield* history.catalog).covered);
      assert.deepEqual(yield* history.state, { ...read, covered: false });

      yield* Deferred.succeed(look.answer, undefined);
      yield* found(history, 1);
      assert.deepEqual(yield* titles, ["Why do uploads fail?"]);
      assert.deepEqual(yield* history.state, read);
    }).pipe(Effect.scoped),
  );

  it.effect("never brings back what was read before access was withdrawn", () =>
    Effect.gen(function* () {
      const { history, holdNextLook, titles } = yield* fixture;
      const look = yield* holdNextLook;
      yield* history.setAccess(true);
      yield* Deferred.await(look.asked);

      assert.deepEqual(yield* history.setAccess(false), unset);
      const next = yield* holdNextLook;
      yield* Deferred.succeed(look.answer, undefined);
      // The late answer has been dealt with once the next look begins.
      yield* Deferred.await(next.asked);
      assert.deepEqual(yield* titles, []);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a conversation as soon as Nodex holds a copy of it", () =>
    Effect.gen(function* () {
      const { history, holdNextLook, importCopy, titles } = yield* fixture;
      yield* history.setAccess(true);
      yield* found(history, 1);

      // A look that began before the import still lists the original.
      const look = yield* holdNextLook;
      yield* TestClock.adjust("5 minutes");
      yield* Deferred.await(look.asked);
      yield* importCopy;
      yield* found(history, 0);
      const next = yield* holdNextLook;
      yield* Deferred.succeed(look.answer, undefined);
      yield* Deferred.await(next.asked);
      assert.deepEqual(yield* titles, []);
    }).pipe(Effect.scoped),
  );
});
