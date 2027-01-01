import { PhoneRequests } from "./PhoneRequests";
import { CHAT_REPLY_PREVIEW_BATCH_LIMIT } from "../../shared/chat-reply-preview";
import { automaticModelCatalog, modelIsOn } from "../../shared/model-policy";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type { AgentCatalog, ChatActivity, ChatSummary } from "@nodex/mobile-protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { z } from "zod";
import {
  inboxDefaultChatModel,
  isInboxChatCandidate,
  resolveInboxModel as resolveFromCatalog,
  type InboxAgentChoice,
} from "../../shared/inbox";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSessionActivity } from "../../main/agent-runtime/AgentRuntimeSessionActivity";
import { summaryOf, withSessionMetadata } from "../../main/app-tools/SessionDiscovery";
import {
  type ChatListingItem,
  type ChatRuntimeMetadata,
} from "../../main/chat-search/ChatCatalogProjection";
import { ChatSearch } from "../../main/chat-search/ChatSearch";
import { CodexGitProbe } from "../../main/codex-application/CodexGitProbe";
import { CoreModuleResponseError } from "../../main/core-client/core-client";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { InboxApplication } from "../inbox-application/InboxApplication";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { ApplicationSettings } from "../../main/settings/ApplicationSettings";
import { mobileAgentChoice } from "./inbox";
import { mobileAgentModel, mobileModelEffort } from "./agent-model";
import {
  chatProgress,
  idleActivity,
  nativeActivity,
  projectRequests,
  runtimeActivity,
} from "./transcript-projection";
import { capabilityUnavailable, invalid, rpcError, unavailable, type MobileHandlers } from "./rpc";

type Providers = AgentRuntimeOperations["providers.read"]["output"];
const runtimeUnavailable = () => unavailable("The Agent catalog is temporarily unavailable.");
const listUnavailable = () => unavailable("The chat list is temporarily unavailable.");

const providerReason = (provider: Providers[number]): string | null => {
  if (!provider.enabled) return "This Agent is off.";
  if (!provider.installed) return "This Agent isn't available on your desktop.";
  if (provider.auth.status === "unauthenticated")
    return "Sign in on your desktop to use this Agent.";
  if (provider.availability === "unavailable" || provider.status === "error")
    return "This Agent is temporarily unavailable.";
  return provider.models.length ? null : "This Agent has no available models.";
};

/** The same default chat choice is shown on the phone and used when it omits a choice. */
const defaultAgentChoice = (
  providers: Providers,
  preference: InboxAgentChoice,
): InboxAgentChoice | null => {
  const preferred = resolveFromCatalog(providers, preference, "chat");
  if (preferred.kind === "ready" && !providerReason(preferred.provider))
    return {
      ...preference,
      instanceId: preferred.provider.instanceId,
      model: preferred.model.slug,
    };
  const fallback = automaticModelCatalog(providers).find(
    (provider) => isInboxChatCandidate(provider) && !providerReason(provider),
  );
  const model = fallback && inboxDefaultChatModel(fallback);
  if (!fallback || !model) return null;
  return {
    instanceId: fallback.instanceId,
    model: model.slug,
    reasoningEffort: null,
    serviceTier: null,
  };
};

export const projectAgentCatalog = (
  providers: Providers,
  preference: InboxAgentChoice,
): AgentCatalog => {
  const choice = defaultAgentChoice(providers, preference);
  const model = mobileAgentModel(providers, choice?.instanceId, choice?.model ?? undefined);
  return {
    providers: providers.map((provider) => ({
      instanceId: provider.instanceId,
      label: provider.displayName ?? provider.instanceId,
      unavailableReason: providerReason(provider),
      models: provider.models.filter(modelIsOn).map((model) => {
        const { efforts, defaultEffort } = mobileModelEffort(model);
        return { id: model.slug, label: model.name, efforts, defaultEffort };
      }),
    })),
    defaultChoice:
      choice && choice.model
        ? {
            providerInstanceId: choice.instanceId,
            model: choice.model,
            reasoningEffort: mobileModelEffort(model, choice.reasoningEffort).reasoningEffort,
          }
        : null,
  };
};

export const projectChatRow = (
  row: ChatListingItem,
  metadata: ChatRuntimeMetadata | undefined,
  live: ChatActivity | undefined,
  providers: Providers = [],
  settledReply?: string,
): ChatSummary => {
  const base = summaryOf(row);
  const entry = metadata ? withSessionMetadata(base, metadata) : base;
  return {
    ...chatRowActivity(entry, live, settledReply),
    title: entry.title,
    preview: Array.from(entry.preview).slice(0, 240).join(""),
    projectId: entry.projectId,
    projectName: entry.projectName,
    agentLabel:
      mobileAgentModel(providers, entry.agent?.providerInstanceId, entry.agent?.model)?.name ??
      entry.agent?.model ??
      (entry.binding?.kind === "native" ? "Codex" : null),
    unread: row.task.session.unread,
    unreadFromSideChat: row.task.session.unread_from_side_chat,
    pinned: row.task.session.pinned,
    archived: entry.archived,
    settledAt: row.task.session.settled_at ?? null,
    activityAt: row.task.session.activity_at,
    attentionAt: row.task.session.attention_at,
    snoozed: row.task.session.snooze != null,
    canSend: entry.binding?.kind === "runtime" && !entry.archived,
    canManage: row.task.session.can_manage,
  };
};

const chatRowActivity = (
  entry: ReturnType<typeof summaryOf>,
  live: ChatActivity | undefined,
  settledReply?: string,
): ChatActivity => {
  const activity =
    live ?? nativeActivity(entry.sessionId, entry.status.status_type, entry.status.active_flags);
  return {
    ...activity,
    progress:
      activity.progress ??
      (activity.status === "idle" || activity.status === "failed"
        ? chatProgress(settledReply)
        : null),
  };
};

const searchCursor = z.object({ scope: z.string(), lastSessionId: z.string() });

export const rankedChatPage = (
  ids: readonly string[],
  scope: string,
  cursor: string | null | undefined,
  first: number,
) => {
  let start = 0;
  if (cursor) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(cursor);
    } catch {
      return null;
    }
    const parsed = searchCursor.safeParse(decoded);
    if (!parsed.success || parsed.data.scope !== scope) return null;
    start = ids.indexOf(parsed.data.lastSessionId) + 1;
    if (start === 0) return null;
  }
  const sessionIds = ids.slice(start, start + first);
  const lastSessionId = sessionIds.at(-1);
  return {
    sessionIds,
    nextCursor:
      lastSessionId && start + sessionIds.length < ids.length
        ? JSON.stringify({ scope, lastSessionId })
        : null,
  };
};

/** Of the chats a phone asks about, the ones the chat list still shows as unread. */
export const unreadChats =
  (core: CoreModules["Service"]): MobileHandlers["chats.unread"] =>
  ({ sessionIds }) =>
    Effect.gen(function* () {
      if (sessionIds.length === 0) return { sessionIds: [] };
      // The chat list's own membership rules decide, so an archived or hidden chat is not unread.
      const response = yield* core.workspace
        .read({
          kind: "session_window",
          archived: false,
          order: "identity",
          session_ids: [...new Set(sessionIds)],
          window: { first: 100 },
        })
        .pipe(Effect.mapError(listUnavailable));
      if (response.value.kind !== "session_window") return yield* Effect.fail(listUnavailable());
      return {
        sessionIds: response.value.sessions.items
          .filter((row) => row.task.session.unread)
          .map((row) => row.task.session.id),
      };
    });

export const makeMobileCatalog = Effect.gen(function* () {
  const core = yield* CoreModules;
  const runtime = yield* AgentRuntimeApplication;
  const activity = yield* AgentRuntimeSessionActivity;
  const inbox = yield* InboxApplication;
  const workspace = yield* ProjectWorkspace;
  const settings = yield* ApplicationSettings;
  const git = yield* CodexGitProbe;
  const search = yield* Effect.serviceOption(ChatSearch);

  const readCatalog = Effect.gen(function* () {
    const [providers, snapshot] = yield* Effect.all([runtime.catalog(), settings.snapshot()]).pipe(
      Effect.mapError(runtimeUnavailable),
    );
    return {
      providers,
      preference: snapshot.inbox.chatAgent,
      snoozeOptions: [...snapshot.snoozeOptions],
    };
  });
  const agents: MobileHandlers["agents.catalog"] = () =>
    readCatalog.pipe(
      Effect.map(({ providers, preference, snoozeOptions }) => ({
        ...projectAgentCatalog(providers, preference),
        snoozeOptions,
      })),
    );
  const agentChoice = Effect.fn("MobileCatalog.agentChoice")(function* (
    choice: Parameters<MobileHandlers["chats.start"]>[0]["agent"],
  ) {
    if (choice) return mobileAgentChoice(choice);
    const { providers, preference } = yield* readCatalog;
    const fallback = defaultAgentChoice(providers, preference);
    if (fallback) return fallback;
    return yield* Effect.fail(unavailable("No Agent is ready on the Desktop Host."));
  });

  const projects: MobileHandlers["projects.list"] = () =>
    Effect.gen(function* () {
      const [projects, counts] = yield* Effect.all([workspace.listProjects, inbox.counts]).pipe(
        Effect.mapError(() => unavailable("Projects are temporarily unavailable.")),
      );
      return {
        projects: yield* Effect.forEach(
          projects,
          (project) =>
            Effect.gen(function* () {
              const location = yield* runtime
                .executionWorkspace(project.id)
                .pipe(Effect.orElseSucceed(() => null));
              const gitRoot = location?.available
                ? yield* git.readPath(location.workspaceRoot, ["rev-parse", "--show-toplevel"])
                : null;
              return {
                id: project.id,
                name: project.name,
                supportsWorktree: gitRoot !== null,
                inboxCount: counts.projects[project.id] ?? 0,
              };
            }),
          { concurrency: 4 },
        ),
        libraryInboxCount: counts.library,
      };
    });

  const unread = unreadChats(core);

  const memberActivity = Effect.fn("MobileCatalog.memberActivity")(function* (data: ChatActivity) {
    if (!data.pendingRequestCount) return data;
    const entitlement = yield* PhoneRequests;
    const requests = yield* runtime.read({ sessionId: data.sessionId }).pipe(
      Effect.flatMap(({ snapshot }) =>
        entitlement.filter(data.sessionId, projectRequests(snapshot.projection)),
      ),
      Effect.orElseSucceed(() => []),
    );
    return {
      ...data,
      pendingRequestCount: requests.length,
      attention: requests.length ? data.attention : null,
    };
  });

  const settledProgress = (sessionIds: readonly string[], archived = false) =>
    sessionIds.length === 0
      ? Effect.succeed(new Map<string, string>())
      : runtime.replyPreviews({ sessionIds, archived, presentation: "notification" }).pipe(
          Effect.map((replies) => new Map(replies.map(({ sessionId, text }) => [sessionId, text]))),
          Effect.orElseSucceed(() => new Map<string, string>()),
        );

  const readRuntimeMetadata = Effect.fnUntraced(function* (rows: readonly ChatListingItem[]) {
    const byRuntime = new Map<string, string[]>();
    for (const {
      task: { session },
    } of rows) {
      const ref = session.execution_ref;
      if (!ref) continue;
      const ids = byRuntime.get(ref.runtime_id);
      if (ids) ids.push(ref.thread_id);
      else byRuntime.set(ref.runtime_id, [ref.thread_id]);
    }
    return new Map(
      (yield* Effect.forEach(byRuntime, ([runtimeId, threadIds]) =>
        runtime.sessionMetadata({ runtimeId, threadIds }).pipe(
          Effect.map((items) =>
            items.map((item) => [`${runtimeId}\0${item.threadId}`, item] as const),
          ),
          Effect.orElseSucceed(() => []),
        ),
      )).flat(),
    );
  });

  const metadataFor = (
    row: ChatListingItem,
    metadata: ReadonlyMap<string, ChatRuntimeMetadata>,
  ) => {
    const ref = row.task.session.execution_ref;
    return ref ? metadata.get(`${ref.runtime_id}\0${ref.thread_id}`) : undefined;
  };

  const visibleActivity = (data: ChatActivity) =>
    // A Space-wide Runtime signal carries no read authority for an assistant's words.
    data.progress
      ? workspace.getProjectSession(data.sessionId).pipe(
          Effect.map((row) => (row ? data : { ...data, progress: null })),
          Effect.orElseSucceed(() => ({ ...data, progress: null })),
        )
      : Effect.succeed(data);

  const chats: MobileHandlers["chats.list"] = (input) =>
    Effect.gen(function* () {
      const query = input.query?.trim();
      if ((query?.length ?? 0) > 200 || (input.after?.length ?? 0) > 4096)
        return yield* Effect.fail(invalid("The chat search or cursor is too long."));
      const archived = input.shelf === "archived";
      const lifecycle = input.shelf === "archived" ? undefined : input.shelf;
      const first = input.first ?? 50;
      const ranked = yield* Effect.gen(function* () {
        if (!query) return null;
        const scope = JSON.stringify([
          query,
          input.shelf,
          input.projectId ?? null,
          input.projectId === null,
        ]);
        if (Option.isNone(search))
          return yield* Effect.fail(
            capabilityUnavailable("Chat search is unavailable on this Host."),
          );
        const ids = yield* search.value
          .rankSessionIds({ query, archived, lifecycle, projectId: input.projectId })
          .pipe(Effect.mapError(listUnavailable));
        const page = rankedChatPage(ids, scope, input.after, first);
        if (!page)
          return yield* Effect.fail(
            rpcError("conflict", "Refresh the chat search to continue.", true),
          );
        return page;
      });
      if (ranked && ranked.sessionIds.length === 0) return { items: [], nextCursor: null };
      const readPage = (after: string | null) =>
        core.workspace
          .read({
            kind: "session_window",
            archived,
            lifecycle,
            order: lifecycle === "settled" ? "settlement" : "conversation",
            // A new chat no message has started yet is a Composer on a desktop, not a conversation.
            exclude_drafts: true,
            chat_list_only: ranked === null,
            ...(input.projectId === null ? { projectless_only: true } : {}),
            ...(typeof input.projectId === "string" ? { project_id: input.projectId } : {}),
            ...(ranked ? { session_ids: ranked.sessionIds } : {}),
            window: { after, first },
          })
          .pipe(
            Effect.mapError((error) =>
              error.cause instanceof CoreModuleResponseError &&
              error.cause.coreError.code === "invalid_input"
                ? invalid("The chat list cursor is invalid.")
                : listUnavailable(),
            ),
          );
      const response = yield* readPage(ranked ? null : (input.after ?? null));
      if (response.value.kind !== "session_window") return yield* Effect.fail(listUnavailable());
      const page = response.value.sessions;
      let rows = [...page.items];
      if (ranked) {
        let next = page.next_cursor ?? null;
        const cursors = new Set<string>();
        while (next) {
          if (cursors.has(next)) return yield* Effect.fail(listUnavailable());
          cursors.add(next);
          const continuation = yield* readPage(next);
          if (continuation.value.kind !== "session_window")
            return yield* Effect.fail(listUnavailable());
          rows.push(...continuation.value.sessions.items);
          next = continuation.value.sessions.next_cursor ?? null;
        }
        const byId = new Map(rows.map((row) => [row.task.session.id, row]));
        rows = ranked.sessionIds.flatMap((id) => {
          const row = byId.get(id);
          return row ? [row] : [];
        });
      }
      const metadata = yield* readRuntimeMetadata(rows);
      const live = new Map(
        (yield* activity.read).items.map((item) => [item.sessionId, runtimeActivity(item)]),
      );
      const [providers, replies] = yield* Effect.all(
        [
          runtime.catalog().pipe(Effect.orElseSucceed(() => [])),
          settledProgress(
            rows.flatMap(({ task: { session } }) =>
              session.execution_ref && !live.has(session.id) ? [session.id] : [],
            ),
            archived,
          ),
        ],
        { concurrency: 2 },
      );
      return {
        items: yield* Effect.forEach(
          rows,
          (row) => {
            const summary = projectChatRow(
              row,
              metadataFor(row, metadata),
              live.get(row.task.session.id),
              providers,
              replies.get(row.task.session.id),
            );
            return memberActivity(summary).pipe(
              Effect.map((activity) => ({ ...summary, ...activity })),
            );
          },
          { concurrency: 4 },
        ),
        nextCursor: ranked ? ranked.nextCursor : (page.next_cursor ?? null),
      };
    });

  const observeActivity = (push: (data: ChatActivity) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const known = new Map<string, ChatActivity>();
      const pushCurrent = (data: ChatActivity) =>
        visibleActivity(data).pipe(Effect.flatMap(memberActivity), Effect.flatMap(push));
      const readSettledRows = (sessionIds: readonly string[], archived: boolean) =>
        core.workspace
          .read({
            kind: "session_window",
            archived,
            order: "identity",
            session_ids: [...sessionIds],
            window: { first: sessionIds.length },
          })
          .pipe(
            Effect.map(({ value }) =>
              value.kind === "session_window" ? value.sessions.items : [],
            ),
            Effect.orElseSucceed(() => []),
          );
      const pushSettled = Effect.fnUntraced(function* (ids: readonly string[]) {
        // A full activity reset can settle more chats than one catalog read admits.
        const batchSize = CHAT_REPLY_PREVIEW_BATCH_LIMIT;
        for (let offset = 0; offset < ids.length; offset += batchSize) {
          const batch = ids.slice(offset, offset + batchSize);
          const [activeRows, replies] = yield* Effect.all(
            [readSettledRows(batch, false), settledProgress(batch)],
            { concurrency: 2 },
          );
          const rows = new Map(activeRows.map((row) => [row.task.session.id, row]));
          const missing = batch.filter((id) => !rows.has(id));
          if (missing.length)
            for (const row of yield* readSettledRows(missing, true))
              rows.set(row.task.session.id, row);
          // Leaving live activity can mean a failed Run. Read the same durable status as the list.
          const metadata = yield* readRuntimeMetadata([...rows.values()]);
          yield* Effect.forEach(
            batch,
            (id) => {
              const row = rows.get(id);
              const details = row && metadataFor(row, metadata);
              const reply = replies.get(id);
              if (!row || !details) return push(idleActivity(id, reply));
              const entry = withSessionMetadata(summaryOf(row), details);
              return memberActivity(chatRowActivity(entry, undefined, reply)).pipe(
                Effect.flatMap(push),
              );
            },
            { discard: true },
          );
        }
      });
      const load = Effect.gen(function* () {
        const snapshot = yield* activity.read;
        const next = new Map(snapshot.items.map((item) => [item.sessionId, runtimeActivity(item)]));
        if (snapshot.complete) {
          yield* pushSettled([...known.keys()].filter((id) => !next.has(id)));
          known.clear();
        }
        for (const [id, data] of next) {
          known.set(id, data);
          yield* pushCurrent(data);
        }
        return snapshot.sequence;
      });
      const initial = yield* activity.read;
      for (const item of initial.items) known.set(item.sessionId, runtimeActivity(item));
      let floor = initial.sequence;
      yield* activity.activityChanges.pipe(
        Stream.runForEach((change) =>
          Effect.gen(function* () {
            if (change.sequence <= floor) return;
            if (change.type === "reset" || change.sequence !== floor + 1) {
              if (change.type === "remove" && !known.has(change.sessionId))
                yield* pushSettled([change.sessionId]);
              floor = yield* load;
              return;
            }
            floor = change.sequence;
            if (change.type === "upsert") {
              const data = runtimeActivity(change.activity);
              known.set(data.sessionId, data);
              yield* pushCurrent(data);
            } else {
              known.delete(change.sessionId);
              yield* pushSettled([change.sessionId]);
            }
          }),
        ),
      );
    });
  return { projects, agents, chats, unread, agentChoice, observeActivity };
});
