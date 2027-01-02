import { CoreRequestClass } from "../../main/core-runtime/CoreRequestClass";
import { MainConfig } from "../../main/app/MainConfig";
import { hostPathFlavor } from "../host-paths";
import { ReplyHtmlPictures } from "../ReplyHtmlPictures";
import { mobileAgentModel, mobileModelEffort } from "./agent-model";
import { isForegroundRunStatus, type AgentSnapshot } from "@nodex/agent-runtime/contracts";
import type { ThreadItem } from "@nodex/codex-app-server-protocol/v2";
import {
  MOBILE_MAX_MESSAGE_BYTES,
  type ChatItem,
  type ChatSnapshot,
  type ChatStart,
} from "@nodex/mobile-protocol";
import * as Option from "effect/Option";
import { CodexGateway } from "../../main/codex-runtime/CodexGateway";
import { CodexNativeThreadLookup } from "../../main/codex-application/CodexNativeThreadLookup";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { PhoneRequests } from "./PhoneRequests";
import { HostInvocation } from "../HostInvocation";
import type { ProjectSession } from "../../shared/types";
import {
  agentRuntimeAgentSwitchRefusal,
  agentRuntimeModelSwitchRefusal,
} from "../../shared/agent-runtime-agent-switch";
import { CHAT_STOP_RESERVED_REASON } from "../../shared/space-connection";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSessionActivity } from "../../main/agent-runtime/AgentRuntimeSessionActivity";
import { makeSessionObservation } from "../../main/agent-runtime/AgentRuntimeSessionObservation";
import { makeNativeSessionHistory } from "../../main/app-tools/NativeSessionHistory";
import type { SessionSourceContent } from "../../main/app-tools/SessionHistoryRead";
import { DatabaseNotifierRuntime } from "../../main/host-runtime/DatabaseNotifierRuntime";
import { LibraryModule } from "../../main/library-application/LibraryModule";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { libraryContentRoute } from "../../shared/content-routing-context";
import { UserPresence } from "../UserPresence";
import type { makeMobileChatCommands } from "./chat-commands";
import {
  capabilityUnavailable,
  invalid,
  missing,
  PhoneMember,
  rpcError,
  unavailable,
  type MobileHandlers,
  type PushMobileEvent,
} from "./rpc";
import { makeStepNaming, type StepNames } from "./step-names";
import {
  WINDOW_ITEMS,
  chatItemId,
  chatPatch,
  liveOutputTask,
  nativeActivity,
  parseChatItemId,
  projectNativeItem,
  projectRequests,
  runtimeActivity,
  runtimeItemProjector,
  transcriptWindow,
  withLiveOutput,
} from "./transcript-projection";

const MAX_OPEN_CHATS = 8;
const NATIVE_WINDOW_ITEMS = 32;
const NATIVE_ITEM_PREVIEW_CHARS = 128 * 1024;
const transcriptUnavailable = () => unavailable("This transcript is temporarily unavailable.");
const itemMissing = () => missing("This chat item is unavailable.");
const itemTooLarge = () => rpcError("rejected", "This item is too large to open on the phone.");
const nativeOnly = "Continue this chat on your desktop.";
// Its host has not started it yet: an Inbox message or Page shows its start, and this chat
// follows it live once it runs.
const notStarted = "This chat hasn't started yet.";

/** What Core lets the phone's Member do with the chat itself, from its session read. */
const stewardship = (row: ProjectSession) => ({
  stopBlockedReason: row.canStop ? null : CHAT_STOP_RESERVED_REASON,
  archived: row.archived,
  settledAt: row.settledAt ?? null,
  canManage: row.canManage,
});

type Read = {
  readonly value: ChatSnapshot;
  readonly sequence: number | null;
  readonly historyRevision: number | null;
};

const projectQueued = (projection: AgentSnapshot["projection"]) =>
  new Set(
    projection.runs
      .filter((run) => run.status === "queued" || run.queuePosition != null)
      .map((run) => run.userMessageId),
  );

/** The folder a connected conversation works in, which the paths its steps name are read from. */
const nativeFolder = (row: ProjectSession): string | null =>
  row.thread?.managedWorktreePath ?? row.thread?.cwd ?? null;

const nativeItem = (
  sessionId: string,
  content: SessionSourceContent,
  steps: { readonly folder: string | null; readonly names: StepNames },
): ChatItem => {
  const { itemId, sourceThreadId, runId, updatedAt } = content.reference;
  if (content.nextTextOffset === null) {
    return projectNativeItem(
      sessionId,
      sourceThreadId,
      runId,
      JSON.parse(content.text) as ThreadItem,
      steps,
    );
  }
  return {
    kind: "notice",
    id: chatItemId(sourceThreadId, itemId, runId),
    at: updatedAt ?? new Date(0).toISOString(),
    tone: "info",
    text: "Open this item to view its content.",
  };
};

export const makeMobileTranscript = Effect.fn("MobileTranscript.make")(function* (
  chats: Pick<Effect.Success<ReturnType<typeof makeMobileChatCommands>>, "session">,
) {
  const runtime = yield* AgentRuntimeApplication;
  const activity = yield* AgentRuntimeSessionActivity;
  const observe = yield* makeSessionObservation;
  const projectRuntimeItem = runtimeItemProjector(
    hostPathFlavor((yield* MainConfig).platform),
    Option.isSome(yield* Effect.serviceOption(ReplyHtmlPictures)),
  );
  const nativeGateway = yield* Effect.serviceOption(CodexGateway);
  const nativeLookup = yield* Effect.serviceOption(CodexNativeThreadLookup);
  const resolveNative =
    Option.isSome(nativeGateway) && Option.isSome(nativeLookup)
      ? yield* makeNativeSessionHistory.pipe(
          Effect.provideService(CodexGateway, nativeGateway.value),
          Effect.provideService(CodexNativeThreadLookup, nativeLookup.value),
        )
      : null;
  const database = yield* DatabaseNotifierRuntime;
  const projects = yield* ProjectWorkspace;
  const library = yield* LibraryModule;
  const presence = yield* UserPresence;

  /** Names Agents by their models; a chat still reads while the catalog is unavailable. */
  const catalog = runtime.catalog().pipe(Effect.orElseSucceed(() => []));

  /** The folder a chat runs in; without it, its steps name files by the end of their paths. */
  const runtimeFolder = (sessionId: string) =>
    runtime.inspect({ sessionId }).pipe(
      Effect.map(({ thread }) => thread.worktreePath),
      Effect.orElseSucceed(() => null),
    );

  /** What a step calls a Page or chat it acted on, as the phone's Member may read it. */
  const stepNaming = () =>
    makeStepNaming((reference) =>
      reference.kind === "page"
        ? library
            .resolvePageTarget({
              routingContext: libraryContentRoute,
              targetPageId: reference.pageId,
            })
            .pipe(
              Effect.map((target) =>
                target?.status === "available" ? target.page.title.trim() || "Untitled" : null,
              ),
              Effect.orElseSucceed(() => null),
            )
        : chats.session(reference.sessionId).pipe(
            Effect.map((row) => row.displayTitle),
            Effect.orElseSucceed(() => null),
          ),
    );
  type Naming = ReturnType<typeof stepNaming>;

  const nativeWindow = (row: ProjectSession, named: Naming, cursor?: string) =>
    Effect.gen(function* () {
      if (!row.thread || row.thread.backendBinding.driver !== "codex")
        return { items: [], historyCursor: null };
      if (!resolveNative)
        return yield* Effect.fail(
          capabilityUnavailable("This connected conversation is unavailable on this Host."),
        );
      const { source } = yield* resolveNative(row.thread.threadId, row.thread.executionHostId).pipe(
        Effect.mapError(transcriptUnavailable),
      );
      const page = yield* source
        .page({
          ...(cursor === undefined ? {} : { cursor }),
          view: "activity",
          order: "newest_first",
          limit: NATIVE_WINDOW_ITEMS,
          maxCharsPerItem: NATIVE_ITEM_PREVIEW_CHARS,
        })
        .pipe(
          Effect.mapError((error) =>
            error.reason === "invalid_cursor"
              ? invalid("The transcript cursor is invalid.")
              : transcriptUnavailable(),
          ),
        );
      const folder = nativeFolder(row);
      const rows = yield* named((names) =>
        page.items.flatMap(({ after, initialContent }) =>
          after
            ? [
                {
                  cursor: after,
                  item: initialContent
                    ? nativeItem(row.id, initialContent, { folder, names })
                    : null,
                },
              ]
            : [],
        ),
      );
      return transcriptWindow(rows, page.nextCursor !== null);
    });

  /** Core reads why an Inbox decision has not started this chat, as the phone's Member. */
  const chatStart = (sessionId: string) =>
    projects.readSessionStart(sessionId).pipe(
      Effect.map((start): ChatStart | null =>
        start
          ? {
              state: start.state,
              reason:
                start.state === "starting"
                  ? "This chat is starting."
                  : start.failureMessage
                    ? `This chat couldn’t start: ${start.failureMessage}`
                    : null,
              retry: start.retryable
                ? { entryId: start.pageId, proposalId: start.proposalId }
                : null,
            }
          : null,
      ),
      Effect.orElseSucceed(() => null),
    );
  const snapshot = Effect.fn("MobileTranscript.snapshot")(function* (
    row: ProjectSession,
    projectName: string | null,
    named: Naming,
  ) {
    const sessionId = row.id;
    if (!row.executionRef) {
      const thread = row.thread;
      const start = thread ? null : yield* chatStart(sessionId);
      return {
        value: {
          sessionId,
          revision: 0,
          projectName,
          title: row.displayTitle,
          state: {
            status: thread
              ? nativeActivity(sessionId, thread.statusType, thread.statusActiveFlags).status
              : "idle",
            activeRunId: null,
            queuedCount: 0,
            requests: [],
            agentLabel: thread ? "Codex" : null,
            agent: null,
            agentSwitch: null,
            sendBlockedReason: thread ? nativeOnly : (start?.reason ?? notStarted),
            ...stewardship(row),
            start,
          },
          ...(yield* nativeWindow(row, named)),
        },
        sequence: null,
        historyRevision: null,
      } satisfies Read;
    }
    const { snapshot } = yield* runtime
      .read({ sessionId })
      .pipe(Effect.mapError(transcriptUnavailable));
    const projection = snapshot.projection;
    const selection = projection.thread.modelSelection;
    const providers = yield* catalog;
    const model = mobileAgentModel(providers, selection?.instanceId, selection?.model);
    const current = (yield* activity.read).items.find((entry) => entry.sessionId === sessionId);
    const entitlement = yield* PhoneRequests;
    const requests = yield* entitlement.filter(sessionId, projectRequests(projection));
    const queued = projectQueued(projection);
    const activeRunId =
      projection.runs.findLast((run) => isForegroundRunStatus(run.status))?.id ?? null;
    const newest = yield* named((names) =>
      [...projection.visibleTurnItems].reverse().map(({ item, sourceItemId, sourceThreadId }) => ({
        item: projectRuntimeItem(sessionId, item, sourceThreadId, sourceItemId, {
          queued: item.type === "user_message" && queued.has(item.messageId),
          activeRunId,
          providers,
          cwd: projection.thread.worktreePath,
          names,
        }),
        cursor: chatItemId(sourceThreadId, sourceItemId),
      })),
    );
    return {
      value: {
        sessionId,
        revision: 0,
        projectName,
        title: row.displayTitle,
        state: {
          status:
            requests.length ||
            (current?.pendingRequestCount ?? 0) > 0 ||
            projection.runs.some((run) => run.status === "waiting")
              ? "waiting"
              : current
                ? runtimeActivity(current).status
                : activeRunId
                  ? "running"
                  : "idle",
          activeRunId,
          queuedCount: queued.size,
          requests,
          agentLabel: model?.name ?? selection?.model ?? null,
          agent: selection
            ? {
                providerInstanceId: selection.instanceId,
                model: selection.model,
                reasoningEffort: mobileModelEffort(model, selection.options).reasoningEffort,
              }
            : null,
          agentSwitch: selection
            ? {
                otherAgentReason:
                  agentRuntimeAgentSwitchRefusal(projection)?.defaultMessage ?? null,
                otherModelReason:
                  agentRuntimeModelSwitchRefusal(providers, selection.instanceId)?.defaultMessage ??
                  null,
              }
            : null,
          sendBlockedReason: row.archived ? "Restore this chat to continue it." : null,
          ...stewardship(row),
        },
        ...transcriptWindow(newest, snapshot.hasMoreHistory === true),
      },
      sequence: snapshot.snapshotSequence,
      historyRevision: projection.thread.historyRevision ?? 0,
    } satisfies Read;
  });

  const history =
    (named: Naming): MobileHandlers["chat.history"] =>
    ({ sessionId, cursor }) =>
      Effect.gen(function* () {
        if (cursor.length > 12000)
          return yield* Effect.fail(invalid("The transcript cursor is invalid."));
        const row = yield* chats.session(sessionId);
        if (!row.executionRef) return yield* nativeWindow(row, named, cursor);
        const anchor = parseChatItemId(cursor);
        if (!anchor || anchor[2] !== null)
          return yield* Effect.fail(invalid("The transcript cursor is invalid."));
        const providers = yield* catalog;
        const cwd = yield* runtimeFolder(sessionId);
        let [sourceThreadId, sourceItemId] = anchor;
        let more = true;
        const rows: { item: ChatItem | null; cursor: string }[] = [];
        // A page can hold nothing the phone shows, and an answer without items would end its history.
        while (more && !rows.some(({ item }) => item !== null)) {
          const page = yield* runtime
            .timeline({
              sessionId,
              beforeItem: { sourceThreadId, sourceItemId },
              order: "newest_first",
              view: "activity",
              limit: WINDOW_ITEMS,
            })
            .pipe(Effect.mapError(transcriptUnavailable));
          if (!page.anchorFound)
            return yield* Effect.fail(
              rpcError("conflict", "Open the chat again to refresh its history."),
            );
          const found = yield* Effect.forEach(
            page.items,
            (row) =>
              runtime
                .item({ sessionId, itemId: row.sourceItemId, sourceThreadId: row.sourceThreadId })
                .pipe(
                  Effect.mapError(transcriptUnavailable),
                  Effect.map((item) => ({ ...row, item })),
                ),
            { concurrency: 3 },
          );
          rows.push(
            ...(yield* named((names) =>
              found.map((row) => ({
                item:
                  row.item &&
                  projectRuntimeItem(sessionId, row.item, row.sourceThreadId, row.sourceItemId, {
                    providers,
                    cwd,
                    names,
                  }),
                cursor: chatItemId(row.sourceThreadId, row.sourceItemId),
              })),
            )),
          );
          const oldest = page.items.at(-1);
          more = page.hasMore && oldest !== undefined;
          if (oldest) ({ sourceThreadId, sourceItemId } = oldest);
        }
        return transcriptWindow(rows, more);
      });

  const item =
    (named: Naming): MobileHandlers["chat.item"] =>
    ({ sessionId, itemId }) =>
      Effect.gen(function* () {
        const identity = parseChatItemId(itemId);
        if (!identity) return yield* Effect.fail(itemMissing());
        const row = yield* chats.session(sessionId);
        const [sourceThreadId, sourceItemId, runId] = identity;
        const selected = yield* Effect.gen(function* () {
          if (row.executionRef) {
            if (runId !== null) return yield* Effect.fail(itemMissing());
            const found = yield* runtime
              .item({ sessionId, sourceThreadId, itemId: sourceItemId, full: true })
              .pipe(Effect.mapError(itemMissing));
            if (!found) return yield* Effect.fail(itemMissing());
            const providers = yield* catalog;
            const cwd = yield* runtimeFolder(sessionId);
            const projected = yield* named((names) =>
              projectRuntimeItem(sessionId, found, sourceThreadId, sourceItemId, {
                providers,
                cwd,
                names,
              }),
            );
            if (!projected) return yield* Effect.fail(itemMissing());
            const taskId = liveOutputTask(found);
            if (taskId === null) return projected;
            const live = yield* runtime
              .backgroundOutput({ sessionId, threadId: found.threadId, taskId })
              .pipe(Effect.orElseSucceed(() => null));
            return withLiveOutput(projected, live);
          }
          if (
            !runId ||
            !row.thread ||
            row.thread.threadId !== sourceThreadId ||
            row.thread.backendBinding.driver !== "codex"
          )
            return yield* Effect.fail(itemMissing());
          if (!resolveNative)
            return yield* Effect.fail(
              capabilityUnavailable("This connected conversation is unavailable on this Host."),
            );
          const native = yield* resolveNative(sourceThreadId, row.thread.executionHostId).pipe(
            Effect.mapError(itemMissing),
          );
          const { entry } = yield* native
            .readItem({
              itemId: sourceItemId,
              sourceThreadId,
              runId,
            })
            .pipe(Effect.mapError(itemMissing));
          const folder = nativeFolder(row);
          return yield* named((names) =>
            projectNativeItem(sessionId, sourceThreadId, runId, entry.item, { folder, names }),
          );
        });
        if (Buffer.byteLength(JSON.stringify(selected)) > MOBILE_MAX_MESSAGE_BYTES - 256)
          return yield* Effect.fail(itemTooLarge());
        return selected;
      });

  return (push: PushMobileEvent) =>
    Effect.gen(function* () {
      const observation = yield* HostInvocation;
      const member = yield* PhoneMember;
      const owner = yield* Scope.Scope;
      const named = stepNaming();
      type Watched = { scope: Scope.Closeable; current: Read };
      const watching = new Map<string, Watched>();
      // A chat opened again must supersede any events still queued from its previous watch.
      let highestRevision = -1;

      const close = (sessionId: string) =>
        Effect.gen(function* () {
          const existing = watching.get(sessionId);
          if (!existing) return;
          watching.delete(sessionId);
          yield* Scope.close(existing.scope, Exit.void);
        });

      // Reads what the chat needs, and resolves to the step that starts watching it. The phone relay
      // runs that step and the answer with nothing sent in between; the read itself holds nothing.
      const open: MobileHandlers["chat.open"] = ({ sessionId }) =>
        Effect.gen(function* () {
          const existing = watching.get(sessionId);
          if (existing) return Effect.sync(() => existing.current.value);
          if (watching.size >= MAX_OPEN_CHATS)
            return yield* Effect.fail(unavailable("Close an open chat before opening another."));
          const row = yield* chats.session(sessionId);
          const projectName = row.projectId
            ? ((yield* projects
                .getProject(row.projectId)
                .pipe(Effect.mapError(transcriptUnavailable)))?.name ?? null)
            : null;
          const loaded = yield* snapshot(row, projectName, named);
          return Effect.gen(function* () {
            const scope = yield* Scope.fork(owner);
            const current: Read = {
              ...loaded,
              value: { ...loaded.value, revision: ++highestRevision },
            };
            const reads = yield* Semaphore.make(1);
            const watched: Watched = { scope, current };
            watching.set(sessionId, watched);
            // A chat the phone watches over a live channel is in front of its Member.
            if (member)
              yield* presence
                .showOnPhone({
                  memberId: member,
                  sessionId,
                  conversationId: row.executionRef?.threadId ?? row.thread?.threadId ?? null,
                  hostId: row.thread?.executionHostId,
                })
                .pipe(Scope.provide(scope));
            const apply = (next: Read, reset: boolean) =>
              Effect.suspend(() => {
                if (watching.get(sessionId) !== watched) return Effect.void;
                const previous = watched.current;
                const replace =
                  reset ||
                  previous.historyRevision !== next.historyRevision ||
                  (previous.sequence !== null &&
                    next.sequence !== null &&
                    previous.sequence > next.sequence);
                const ops = replace ? [] : chatPatch(previous.value, next.value);
                const revision = previous.value.revision + (ops.length > 0 ? 1 : 0);
                watched.current = { ...next, value: { ...next.value, revision } };
                if (replace) return push("chat.snapshot", watched.current.value);
                if (ops.length === 0) return Effect.void;
                highestRevision = Math.max(highestRevision, revision);
                return push("chat.patch", { sessionId, revision, ops });
              });
            // One read at a time for each chat, so its updates leave in order. Chats never wait for
            // each other.
            const refresh = (reset: boolean) =>
              reads
                .withPermit(
                  Effect.gen(function* () {
                    if (watching.get(sessionId) !== watched) return;
                    const session = yield* chats.session(sessionId);
                    const next = yield* snapshot(session, projectName, named);
                    yield* apply(next, reset);
                  }),
                )
                .pipe(Effect.ignore);
            // The Run's last event can arrive before its activity settles, so the end of a Run
            // reaches this chat through activity, not through the transcript.
            const activityChanges = activity.activityChanges.pipe(
              Stream.filter(
                (change) =>
                  change.type === "reset" ||
                  (change.type === "upsert" ? change.activity.sessionId : change.sessionId) ===
                    sessionId,
              ),
              Stream.groupedWithin(16, "80 millis"),
              Stream.runForEach(() => refresh(false)),
            );
            const live = Effect.forever(
              Effect.gen(function* () {
                const after = watched.current.sequence;
                if (after === null) return yield* Effect.never;
                yield* observe(sessionId, after).pipe(
                  Stream.groupedWithin(128, "80 millis"),
                  Stream.runForEach((signals) =>
                    refresh(signals.some((signal) => signal.kind === "reset")),
                  ),
                  Effect.ignore,
                );
                yield* Effect.sleep("500 millis");
                yield* refresh(true);
              }),
            );
            // A chat opened before its host started it follows the Run from the moment it starts.
            let following = false;
            const follow = Effect.suspend(() => {
              if (following || watched.current.sequence === null) return Effect.void;
              following = true;
              return Effect.forEach(
                [activityChanges, live],
                (watch) =>
                  Effect.forkIn(
                    watch.pipe(
                      Effect.provideService(HostInvocation, observation),
                      Effect.provideService(CoreRequestClass, "background"),
                    ),
                    scope,
                    {
                      startImmediately: true,
                    },
                  ),
                { discard: true },
              );
            });
            const coreChanges = database.projectSessionInvalidations.pipe(
              Stream.filter(
                ({ detailInvalidation }) =>
                  detailInvalidation.kind === "all" ||
                  detailInvalidation.sessionIds.includes(sessionId),
              ),
              Stream.groupedWithin(64, "80 millis"),
              Stream.runForEach(() =>
                refresh(watched.current.sequence === null).pipe(Effect.andThen(follow)),
              ),
            );
            yield* Effect.forkIn(
              coreChanges.pipe(
                Effect.provideService(HostInvocation, observation),
                Effect.provideService(CoreRequestClass, "background"),
              ),
              scope,
              { startImmediately: true },
            );
            yield* follow;
            return current.value;
          });
        });

      return {
        handlers: {
          "chat.open": open,
          "chat.close": ({ sessionId }) => close(sessionId).pipe(Effect.as({})),
          "chat.history": history(named),
          "chat.item": item(named),
        } satisfies Pick<MobileHandlers, "chat.open" | "chat.close" | "chat.history" | "chat.item">,
      };
    });
});
