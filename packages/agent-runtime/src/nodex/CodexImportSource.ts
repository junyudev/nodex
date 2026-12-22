import { nativeHistoryItems } from "./NativeHistoryItems.ts";
import { randomUUID } from "node:crypto";
import * as nodePath from "node:path";
import type {
  InlineThreadItemsListResponse,
  InlineThreadTurnsListResponse,
} from "@nodex/codex-app-server-protocol/inline-history";
import type { ThreadTimelineListResponse } from "@nodex/codex-app-server-protocol/v2";
import {
  isCodexResponseTooLarge,
  type CodexNativeInteraction,
} from "@nodex/provider-core/server/nativeInteraction";
import type { ProviderAdapterV2Error } from "@nodex/provider-core/server/ProviderAdapter";
import { EventId, NARROWEST_RUNTIME_MODE, ProviderSessionId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { importIdentity } from "./NativeImportHistory.ts";
import { isAgentRuntimeCodexThreadSource } from "./CodexThreadSource.ts";
import type { NativeImportInput } from "./NativeImport.ts";
import type { NativeImportBoundary } from "./NativeImportSource.ts";
const fail = (message: string) => Effect.fail(new Error(message));

/**
 * Codex sizes a page by count, but one reply holds at most 32 MB, which a few pictures can fill.
 * The reader asks for fewer entries until they fit, and for more again once pages are small.
 */
const historyPageReader = (maximum: number) => {
  let limit = maximum;
  return Effect.fnUntraced(function* <A>(
    read: (limit: number) => Effect.Effect<A, ProviderAdapterV2Error>,
  ) {
    let shrunk = false;
    while (true) {
      const page = yield* read(limit).pipe(
        Effect.catchIf(isCodexResponseTooLarge, () => Effect.succeed(null)),
      );
      if (page !== null) {
        if (!shrunk) limit = Math.min(maximum, limit * 2);
        return page;
      }
      if (limit === 1)
        return yield* fail(
          "One step of this conversation is larger than 32 MB and cannot be imported.",
        );
      limit = Math.floor(limit / 2);
      shrunk = true;
    }
  });
};

export class NativeImportSourceBusyError extends Schema.TaggedError<NativeImportSourceBusyError>()(
  "NativeImportSourceBusyError",
  { reason: Schema.Literal("active_source_busy"), message: Schema.String },
) {}

export const openCodexImportSource = Effect.fn("CodexImportSource.open")(function* (
  input: typeof NativeImportInput.Type,
) {
  const sink = yield* EventSinkV2;
  const sessions = yield* ProviderSessionManagerV2;
  const runtimePolicy = {
    runtimeMode: input.runtimeMode ?? NARROWEST_RUNTIME_MODE,
    interactionMode: "default" as const,
    cwd: input.cwd,
  };
  const sourceSessionId = ProviderSessionId.make(`native-import:${importIdentity(input.threadId)}`);
  let sourceClosed = false;
  const closeSource = Effect.fn("NativeImport.closeSource")(function* () {
    if (sourceClosed) return;
    yield* sessions.close(sourceSessionId);
    const closedAt = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make(randomUUID()),
          type: "provider-session.detached",
          threadId: input.threadId,
          occurredAt: closedAt,
          payload: {
            providerSessionId: sourceSessionId,
            detachedAt: closedAt,
            reason: "Codex import history reader released",
          },
        },
      ],
    });
    sourceClosed = true;
  });
  const session = yield* Effect.acquireRelease(
    sessions.open({
      threadId: input.threadId,
      providerSessionId: sourceSessionId,
      modelSelection: input.modelSelection,
      runtimePolicy,
    }),
    () => closeSource().pipe(Effect.orDie),
  );
  const native = session.codexNative;
  if (!native) return yield* fail("The Codex Agent does not expose native import capabilities.");
  yield* native.initialize;
  const readTurns = historyPageReader(20);
  const readItems = historyPageReader(50);
  return {
    capture: Effect.fn("CodexImportSource.capture")(function* () {
      const source = (yield* native.request("thread/read", {
        threadId: input.sourceNativeThreadId,
        includeTurns: false,
      })).thread;
      if (source.id !== input.sourceNativeThreadId)
        return yield* fail("Codex returned a different source conversation.");
      if (!nodePath.isAbsolute(source.cwd))
        return yield* fail(
          "This conversation has no recorded working folder, so it can’t be imported.",
        );
      if (source.parentThreadId || isAgentRuntimeCodexThreadSource(source.threadSource))
        return yield* fail(
          "This is a subagent conversation or one Nodex runs itself, so it can’t be imported.",
        );
      if (source.ephemeral || (!input.sideChatCapture && source.status.type === "active"))
        return yield* new NativeImportSourceBusyError({
          reason: "active_source_busy",
          message: "This Native conversation is still running. Continue after it finishes.",
        });
      const paginated = source.historyMode === "paginated";
      if (paginated) yield* assertOrdinaryHistory(native, input.sourceNativeThreadId);
      const latestTurns = yield* historyPageReader(1)((limit) =>
        native.request("thread/turns/list", {
          threadId: input.sourceNativeThreadId,
          limit,
          sortDirection: "desc",
          itemsView: paginated ? "notLoaded" : "full",
        }),
      );
      const turn = latestTurns.data[0];
      if (!input.sideChatCapture && turn?.status === "inProgress")
        return yield* new NativeImportSourceBusyError({
          reason: "active_source_busy",
          message: "This Native conversation is still running. Continue after it finishes.",
        });
      // One item bounds a paginated history, however much its latest turn holds.
      const latestItems = paginated
        ? yield* historyPageReader(1)((limit) =>
            native.request("thread/items/list", {
              threadId: input.sourceNativeThreadId,
              limit,
              sortDirection: "desc",
            }),
          )
        : { data: nativeHistoryItems(latestTurns, "legacy").slice(-1) };
      const boundary = latestItems.data[0];
      if (turn && !boundary)
        return yield* fail("Codex could not read the latest turn of this conversation.");
      return {
        boundaryItemId: boundary?.item.id ?? null,
        boundaryTurnId: boundary?.turnId ?? null,
        historyMode: source.historyMode,
        sourceCwd: source.cwd,
        sourceRevision: null,
      };
    }),
    page: Effect.fn("CodexImportSource.page")(function* (
      boundary: NativeImportBoundary,
      cursor: string | null,
    ) {
      const nativePage: InlineThreadItemsListResponse | InlineThreadTurnsListResponse =
        boundary.boundaryItemId === null
          ? { data: [], nextCursor: null, backwardsCursor: null }
          : boundary.historyMode === "legacy"
            ? yield* readTurns((limit) =>
                native.request("thread/turns/list", {
                  threadId: input.sourceNativeThreadId,
                  cursor,
                  limit,
                  sortDirection: "asc",
                  itemsView: "full",
                }),
              )
            : yield* readItems((limit) =>
                native.request("thread/items/list", {
                  threadId: input.sourceNativeThreadId,
                  cursor,
                  limit,
                  sortDirection: "asc",
                }),
              );
      const entries = nativeHistoryItems(
        nativePage,
        boundary.historyMode === "legacy" ? "legacy" : "paginated",
      );
      return { data: entries, nextCursor: nativePage.nextCursor };
    }),
    close: closeSource(),
  };
});

const assertOrdinaryHistory = Effect.fn("NativeImport.assertOrdinaryHistory")(function* (
  native: CodexNativeInteraction,
  threadId: string,
) {
  let cursor: string | null = null;
  const seen = new Set<string>();
  const readTimeline = historyPageReader(100);
  do {
    const page: ThreadTimelineListResponse = yield* readTimeline((limit) =>
      native.request("thread/timeline/list", { threadId, cursor, limit }),
    );
    if (
      page.activeRealtimeSessionAtPageStart ||
      page.data.some((entry) => entry.type === "realtime")
    )
      return yield* fail("Voice conversations cannot yet be copied into Nodex.");
    if (page.nextCursor !== null && (page.nextCursor === cursor || seen.has(page.nextCursor)))
      return yield* fail("Codex import timeline repeated a continuation cursor.");
    cursor = page.nextCursor;
    if (cursor !== null) seen.add(cursor);
  } while (cursor !== null);
});
