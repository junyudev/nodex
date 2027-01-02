import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  externalChatId,
  type ExternalConversation,
  type ExternalHistoryState,
} from "../../shared/external-history";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { MainConfig } from "../app/MainConfig";
import { projectExternalChat, type ChatCatalogItem } from "../chat-search/ChatCatalogProjection";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import {
  folderPlacementPlaces,
  readFolderPlacements,
} from "../project-application/FolderPlacement";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";

/** A conversation continued elsewhere is found within this long even when nobody searches. */
const FOLLOW_INTERVAL: Duration.Input = "5 minutes";
/** Reading never starts execution, so a stopped Runtime is looked at again soon. */
const STOPPED_INTERVAL: Duration.Input = "15 seconds";
const FIRST_PASS_INTERVAL: Duration.Input = "2 seconds";
/** A search asks for what changed a moment ago, but typing must not ask on every key. */
const SEARCH_INTERVAL_MS = 15_000;
/** Folders move between Projects rarely, and asking about one reads its repository. */
const PLACEMENT_LIFETIME_MS = 10 * 60_000;

type Runtime = AgentRuntimeApplication["Service"];
export interface ExternalChatCatalog {
  readonly chats: readonly ChatCatalogItem[];
  /** False while the first reading is under way, so a search covers only part of them. */
  readonly covered: boolean;
}
const nothing: ExternalChatCatalog = { chats: [], covered: true };

/**
 * Conversations held outside Nodex, as Nodex's own searches and windows see them. The Runtime reads
 * and keeps them; this places them in Projects and follows what changes.
 */
export class ExternalHistory extends Context.Service<
  ExternalHistory,
  {
    readonly state: Runtime["externalHistoryState"];
    /** Granting starts the first reading. Withdrawing returns once everything read is deleted. */
    readonly setAccess: (granted: boolean) => Runtime["externalHistoryState"];
    readonly read: Runtime["readExternalConversation"];
    readonly catalog: Effect.Effect<ExternalChatCatalog>;
    readonly changes: Stream.Stream<ExternalChatCatalog>;
    /** Someone is searching, so look for conversations that went on since the last reading. */
    readonly noticeSearch: Effect.Effect<void>;
  }
>()("nodex/main/external-history/ExternalHistory") {}

export const make = Effect.gen(function* () {
  const runtime = yield* AgentRuntimeApplication;
  const projects = yield* ProjectWorkspace;
  const places = folderPlacementPlaces(yield* MainConfig);
  const current = yield* SubscriptionRef.make(nothing);
  const wake = yield* Queue.sliding<void>(1);
  let followedAt = Number.NEGATIVE_INFINITY;
  /** The catalog holds everything a finished reading found. */
  let complete = false;
  /** Counts grants, withdrawals and imports. What was read before one is never published after. */
  let decisions = 0;

  type Project = { readonly id: string; readonly name: string } | null;
  let placements = new Map<string, Project>();
  let placedAt = Number.NEGATIVE_INFINITY;
  const place = Effect.fn("ExternalHistory.place")(function* (
    conversations: readonly ExternalConversation[],
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (now - placedAt >= PLACEMENT_LIFETIME_MS) {
      placements = new Map();
      placedAt = now;
    }
    const folders = [
      ...new Set(conversations.flatMap(({ cwd }) => (cwd && !placements.has(cwd) ? [cwd] : []))),
    ];
    if (!folders.length) return;
    // Without its Project a chat is still found. Its folder name then says where it was.
    const found = yield* readFolderPlacements(projects, places, folders).pipe(
      Effect.orElseSucceed(() => []),
    );
    for (const [index, folder] of folders.entries()) {
      const placement = found[index];
      placements.set(
        folder,
        placement?.kind === "project" ? { id: placement.projectId, name: placement.name } : null,
      );
    }
  });

  /** One look at the homes. Returns when to look again. */
  const follow = Effect.gen(function* () {
    const decision = decisions;
    const found = yield* runtime.followExternalHistory;
    if (found === null) return STOPPED_INTERVAL;
    const { state, conversations } = found;
    yield* place(conversations);
    const chats = conversations.map((conversation) =>
      projectExternalChat(
        conversation,
        conversation.cwd ? (placements.get(conversation.cwd) ?? null) : null,
      ),
    );
    if (decision !== decisions) return "0 seconds";
    const known = yield* SubscriptionRef.get(current);
    // Before the catalog, because whoever sees that change may ask at once whether it is complete.
    complete = state.access === "granted" && state.covered;
    const covered = state.access === "unset" || state.covered;
    if (known.covered !== covered || JSON.stringify(known.chats) !== JSON.stringify(chats))
      yield* SubscriptionRef.set(current, { chats, covered });
    followedAt = yield* Clock.currentTimeMillis;
    // What a pass finds becomes searchable while it runs, and once more when it has ended.
    return state.access === "granted" && state.scan ? FIRST_PASS_INTERVAL : FOLLOW_INTERVAL;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("External history could not be followed").pipe(
        Effect.annotateLogs({ cause }),
        Effect.as(FOLLOW_INTERVAL),
      ),
    ),
    Effect.provideService(CoreRequestClass, "background"),
  );
  yield* follow.pipe(
    Effect.flatMap((next) => Queue.take(wake).pipe(Effect.timeoutOption(next))),
    Effect.forever,
    Effect.forkScoped,
  );

  // The copy is in search at once, so the original leaves without waiting for the next look.
  yield* runtime.importedConversations.pipe(
    Stream.runForEach((id) => {
      decisions += 1;
      return SubscriptionRef.update(current, ({ chats, covered }) => ({
        chats: chats.filter(({ sessionId }) => sessionId !== externalChatId(id)),
        covered,
      }));
    }),
    Effect.forkScoped({ startImmediately: true }),
  );

  const state = Effect.gen(function* () {
    const held = yield* runtime.externalHistoryState;
    if (held.access === "unset" || !held.covered || complete) return held;
    // Read, but not searchable before it is in the catalog. A window searches again on "covered".
    yield* Queue.offer(wake, undefined);
    return { ...held, covered: false };
  });

  return ExternalHistory.of({
    state,
    setAccess: (granted) =>
      Effect.gen(function* () {
        yield* runtime.setExternalHistoryAccess(granted);
        decisions += 1;
        complete = false;
        yield* SubscriptionRef.set(current, granted ? { chats: [], covered: false } : nothing);
        yield* Queue.offer(wake, undefined);
        return yield* state;
      }),
    read: runtime.readExternalConversation,
    catalog: SubscriptionRef.get(current),
    changes: SubscriptionRef.changes(current),
    noticeSearch: Effect.gen(function* () {
      if ((yield* Clock.currentTimeMillis) - followedAt >= SEARCH_INTERVAL_MS)
        yield* Queue.offer(wake, undefined);
    }),
  });
});

export const live = Layer.effect(ExternalHistory, make);

const unavailable: ExternalHistoryState = { access: "unset", found: false };
/** A Space host answers for other people's chats. The person's own Claude Code stays out of it. */
export const noHistory = ExternalHistory.of({
  state: Effect.succeed(unavailable),
  setAccess: () => Effect.succeed(unavailable),
  read: () => Effect.succeed(null),
  catalog: Effect.succeed(nothing),
  changes: Stream.empty,
  noticeSearch: Effect.void,
});
export const none = Layer.succeed(ExternalHistory, noHistory);
