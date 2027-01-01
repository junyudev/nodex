import type { ChatActivity, ChatList, ChatSummary, InboxEntry } from "@nodex/mobile-protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { persistedAtom, usePersistedAtomValue, useSetPersistedAtom } from "@/lib/maitai";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { fileSource } from "../../../shared/file-resources";
import { trimDraftEnd } from "../../../shared/nodex-markdown";
import { inboxDraftSchema } from "../inbox/inbox-capture-state";
import { recordReadback } from "../readback/readback-analytics";
import { createMiniGlanceStore } from "./mini-glances";
import { companion, miniHost, MiniCompanionError } from "./mini-host";
import {
  canSettleMiniCard,
  isMiniReminder,
  miniChatWithActivity,
  miniCards,
  miniRememberDismissals,
  miniSeenTurns,
  miniStartSettled,
  type MiniCard,
  type MiniDismissal,
  type MiniReminder,
  type MiniStart,
} from "./mini-model";

const CHATS_KEY = ["mini", "chats"] as const;
const INBOX_KEY = ["mini", "inbox"] as const;
const PROJECTS_KEY = ["mini", "projects"] as const;
const NOTHING_SEEN: ReadonlySet<string> = new Set();
const NO_CHATS: readonly ChatSummary[] = [];
const NO_INBOX: readonly InboxEntry[] = [];
/** Bounded so a long-lived Profile never grows the set without end. */
const DISMISSED_LIMIT = 200;

const dismissedAtom = persistedAtom({
  debugLabel: "mini-dismissed-cards",
  storageKey: "mini-dismissed-cards-v2",
  defaultValue: [] as readonly MiniDismissal[],
  hydration: "eager",
  synchronization: "same-window",
  writeFailure: "retain-and-error",
  decode: (value: unknown) =>
    z
      .array(z.object({ key: z.string(), version: z.string(), hidden: z.boolean().optional() }))
      .max(DISMISSED_LIMIT)
      .parse(value),
});

/** Mini's outbox of chats to start: written before the draft is cleared, so none is ever lost. */
const startsAtom = persistedAtom({
  debugLabel: "mini-starts",
  storageKey: "mini-starts-v1",
  defaultValue: [] as readonly MiniStart[],
  hydration: "eager",
  synchronization: "same-window",
  writeFailure: "retain-and-error",
  decode: (value: unknown): readonly MiniStart[] =>
    z
      .array(
        z.object({
          sessionId: z.string().min(1),
          launchId: z.string().min(1),
          messageId: z.string().min(1),
          projectId: z.string().nullable(),
          project: z.string().nullable(),
          worktree: z.boolean().default(false),
          draft: inboxDraftSchema,
          startedAt: z.number(),
          status: z.enum(["sending", "sent", "failed"]),
          sentAt: z.number().nullable(),
          error: z.string().nullable(),
        }),
      )
      .parse(value),
});

/** Sends a start to the Host: null once the Host has the chat, else why it did not take it. */
const sendStart = (start: MiniStart): Promise<{ readonly error: string | null } | null> =>
  companion("chats.start", {
    sessionId: start.sessionId,
    launchId: start.launchId,
    messageId: start.messageId,
    projectId: start.projectId,
    text: trimDraftEnd(start.draft.text).trim(),
    fileRefs: start.draft.images.map((image) => fileSource(image.fileId)),
    // Nothing chosen runs on the Inbox's chat Agent, as a chat started from the phone does.
    agent: start.draft.agent
      ? {
          providerInstanceId: start.draft.agent.instanceId,
          model: start.draft.agent.model,
          reasoningEffort: start.draft.agent.effort,
        }
      : null,
    location: start.projectId !== null && start.worktree ? "worktree" : "local",
  }).then(
    () => null,
    (error: unknown) => ({ error: error instanceof MiniCompanionError ? error.message : null }),
  );

/**
 * Reads what Mini shows from the companion session and keeps it live from its events, holds the
 * Readbacks Main shows on Mini, and owns the chats Mini starts: each is kept until the chat list
 * settles it, and one the Host has not answered is sent again with the same identities when Mini
 * comes back.
 */
export function useMiniActivity() {
  const queryClient = useQueryClient();
  const chats = useQuery({
    queryKey: CHATS_KEY,
    queryFn: () => companion("chats.list", { first: 50 }),
    staleTime: 30_000,
  });
  const inbox = useQuery({
    queryKey: INBOX_KEY,
    queryFn: () =>
      companion("inbox.window", { scope: { kind: "all" }, filter: "inbox", first: 100 }),
    staleTime: 30_000,
  });
  const projects = useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: () => companion("projects.list", {}),
    staleTime: 60_000,
  });
  const [seen, setSeen] = useState(NOTHING_SEEN);
  useEffect(() => miniHost.onSeen(({ sessionIds }) => setSeen(new Set(sessionIds))), []);
  const inboxItems = inbox.data?.items ?? NO_INBOX;
  const [glanceStore] = useState(() =>
    createMiniGlanceStore({ onAction: (action) => recordReadback("mini", action) }),
  );
  const glances = useSyncExternalStore(glanceStore.subscribe, glanceStore.getSnapshot);
  useEffect(() => miniHost.onReadback(glanceStore.apply), [glanceStore]);
  const dismissed = usePersistedAtomValue(dismissedAtom).value;
  const writeDismissed = useSetPersistedAtom(dismissedAtom);
  /** Keeps these cards away until they change. */
  const remember = (entries: readonly MiniDismissal[]) =>
    void writeDismissed((current) =>
      miniRememberDismissals(current, entries, DISMISSED_LIMIT),
    ).catch(() => undefined);
  // A Turn whose chat is in front of the person is seen as it stands, also one that changes while
  // they look, as a chat's news is read; its card stays away once they look elsewhere.
  useEffect(() => {
    const seenTurns = miniSeenTurns(inboxItems, seen);
    if (seenTurns.length === 0) return;
    void writeDismissed((current) =>
      miniRememberDismissals(current, seenTurns, DISMISSED_LIMIT),
    ).catch(() => undefined);
  }, [inboxItems, seen, writeDismissed]);
  const starts = usePersistedAtomValue(startsAtom);
  const writeStarts = useSetPersistedAtom(startsAtom);
  const updateStart = (sessionId: string, change: (start: MiniStart) => MiniStart) =>
    writeStarts((current) =>
      current.map((start) => (start.sessionId === sessionId ? change(start) : start)),
    ).catch(() => undefined);

  const deliver = (start: MiniStart): Promise<unknown> =>
    sendStart(start).then((failure) =>
      failure
        ? updateStart(start.sessionId, (current) => ({
            ...current,
            status: "failed",
            error: failure.error,
          }))
        : updateStart(start.sessionId, (current) => ({
            ...current,
            status: "sent",
            sentAt: Date.now(),
            error: null,
          })).then(() => {
            // The person sees the chat take, until it says what it will do.
            glanceStore.start(start.sessionId);
            return queryClient.invalidateQueries({ queryKey: CHATS_KEY });
          }),
    );

  useEffect(
    () =>
      miniHost.onCompanionEvent((message) => {
        if (message.event === "changed") {
          const topics = new Set(message.data.topics);
          if (topics.has("chats")) void queryClient.invalidateQueries({ queryKey: CHATS_KEY });
          if (topics.has("inbox")) void queryClient.invalidateQueries({ queryKey: INBOX_KEY });
          if (topics.has("projects"))
            void queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
          return;
        }
        if (message.event === "chat.activity") {
          // A chat's live status updates its row in place, and a new status, or a chat new to the
          // list, is read again; when it last changed stays the Host's to say, on that read.
          const activity: ChatActivity = message.data;
          let reread = true;
          queryClient.setQueryData<ChatList>(CHATS_KEY, (current) => {
            if (!current) return current;
            return {
              ...current,
              items: current.items.map((chat): ChatSummary => {
                if (chat.sessionId !== activity.sessionId) return chat;
                reread = chat.status !== activity.status;
                return miniChatWithActivity(chat, activity);
              }),
            };
          });
          if (reread) void queryClient.invalidateQueries({ queryKey: CHATS_KEY });
        }
      }),
    [queryClient],
  );

  // Let go of starts the chat list has settled, and glances whose Run it shows has ended, whenever
  // it is read or patched.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        const [owner, name] = event.query.queryKey;
        if (event.type !== "updated" || owner !== CHATS_KEY[0] || name !== CHATS_KEY[1]) return;
        const list = event.query.state.data as ChatList | undefined;
        if (!list) return;
        const readAt = event.query.state.dataUpdatedAt;
        void writeStarts((current) => {
          const kept = current.filter((start) => !miniStartSettled(start, list.items, readAt));
          return kept.length === current.length ? current : kept;
        }).catch(() => undefined);
        glanceStore.settle(list.items);
      }),
    [queryClient, writeStarts, glanceStore],
  );

  // A start sent just before Mini last closed may never have reached the Host; its identities make
  // sending it again safe.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || starts.status !== "ready") return;
    resumed.current = true;
    for (const start of starts.value) if (start.status === "sending") void deliver(start);
  });

  const projectNames = useMemo(
    () => new Map((projects.data?.projects ?? []).map((project) => [project.id, project.name])),
    [projects.data],
  );
  const { cards, hidden, working } = useMemo(
    () =>
      miniCards({
        chats: chats.data?.items ?? NO_CHATS,
        chatsReadAt: chats.dataUpdatedAt,
        inbox: inboxItems,
        starts: starts.value,
        glances,
        dismissed,
        seen,
        projectName: (projectId) => projectNames.get(projectId) ?? null,
      }),
    [
      chats.data,
      chats.dataUpdatedAt,
      inboxItems,
      starts.value,
      glances,
      dismissed,
      seen,
      projectNames,
    ],
  );

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: CHATS_KEY }),
      queryClient.invalidateQueries({ queryKey: INBOX_KEY }),
    ]);
  const hide = (entries: readonly MiniCard[]) => {
    const reminders = entries.filter(isMiniReminder);
    if (reminders.length)
      remember(reminders.map(({ key, version }) => ({ key, version, hidden: true })));
    for (const card of entries) {
      if (card.kind === "chat" && card.glance) glanceStore.close(card.glance.id, "dismissed");
    }
  };

  return {
    cards,
    hidden,
    hide,
    reveal: () =>
      void writeDismissed((current) =>
        current.filter(
          (entry) =>
            !entry.hidden ||
            !hidden.some((card) => card.key === entry.key && card.version === entry.version),
        ),
      ).catch(() => undefined),
    /** Chats at work with nothing to glance at, for the list the person opens. */
    working,
    /** What is worth a glance now, each until its clock runs out. */
    glances,
    expireGlance: (id: string) => glanceStore.close(id, "expired"),
    /**
     * What the person did from a card. Opening or answering a Page Turn, or a glance, lets its card
     * go until it changes, and a glance's Stop is noted; a chat's news is read once opened.
     */
    acted: (card: MiniCard, action: "opened" | "replied" | "stopped") => {
      // A Turn opened or answered from Mini is in hand, wherever it leads.
      if (card.kind === "turn") {
        if (action !== "stopped") remember([card]);
        return;
      }
      if (card.kind !== "chat" || !card.glance) return;
      if (action === "stopped") glanceStore.stopped(card.glance.id);
      else glanceStore.close(card.glance.id, action);
    },
    /** The chats and Inbox rows Mini follows, as last read. */
    chats: chats.data?.items ?? NO_CHATS,
    inbox: inboxItems,
    /** Null until read, so a stored Project is never taken for one that is gone. */
    projects: projects.data?.projects ?? null,
    loaded: chats.isSuccess && inbox.isSuccess,
    markRead: async (card: MiniReminder) => {
      if (card.sessionId) await companion("chat.markRead", { sessionId: card.sessionId });
      if (card.kind === "turn") remember([card]);
      await refresh();
    },
    snooze: async (card: MiniReminder, until: string | null) => {
      const operationId = createUuidV7();
      if (card.kind === "turn") {
        await companion("inbox.decide", {
          operationId,
          entryId: card.entryId,
          decision: { type: "snooze", episode: card.episode, until },
        });
      } else {
        await companion("chat.snooze", { operationId, sessionId: card.sessionId, until });
      }
      await refresh();
    },
    settle: async (card: MiniCard) => {
      if (!canSettleMiniCard(card)) return null;
      const { sessionId } = card;
      const operationId = createUuidV7();
      // A Turn can still be the person's move after they read its chat, even off the first page.
      const unread =
        card.kind === "chat" ||
        (await companion("chats.unread", { sessionIds: [sessionId] })).sessionIds.includes(
          sessionId,
        );
      if (card.kind === "turn") {
        await companion("inbox.decide", {
          operationId,
          entryId: card.entryId,
          decision: { type: "turn_settle", episode: card.episode },
        });
      } else {
        await companion("chat.setSettled", { operationId, sessionId, settled: true });
      }
      await refresh();
      return { sessionId, unread };
    },
    undoSettle: async ({ sessionId, unread }: { sessionId: string; unread: boolean }) => {
      await companion("chat.setSettled", {
        sessionId,
        settled: false,
        restoreUnread: unread,
        operationId: createUuidV7(),
      });
      await refresh();
    },
    /**
     * Starts a chat: the start is stored first, so the caller may clear its draft once this
     * resolves, then sent. Rejects, leaving nothing stored, when the start could not be stored.
     */
    start: async (start: MiniStart): Promise<void> => {
      await writeStarts((current) => [...current, start]);
      void deliver(start);
    },
    retryStart: (sessionId: string) => {
      const start = starts.value.find((candidate) => candidate.sessionId === sessionId);
      if (!start) return;
      void updateStart(sessionId, (current) => ({ ...current, status: "sending", error: null }));
      void deliver(start);
    },
    /** Takes a start that failed back out of the outbox, for its draft to return to the composer. */
    takeBackStart: async (sessionId: string): Promise<MiniStart | null> => {
      const start = starts.value.find((candidate) => candidate.sessionId === sessionId) ?? null;
      if (!start) return null;
      await writeStarts((current) => current.filter((entry) => entry.sessionId !== sessionId));
      return start;
    },
  };
}
