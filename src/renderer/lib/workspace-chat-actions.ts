import type { ChatSnoozeRequest } from "../../shared/chat-snooze";
import type { QueryClient } from "@tanstack/react-query";
import type { SidebarSectionItemPlacement } from "../../shared/sidebar-sections";
import type { ProjectSession, ProjectSessionSummary } from "../../shared/types";
import { createUuidV7 } from "../../shared/uuid-v7";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import type { IntentReceipt } from "./local-intents";
import {
  readPresentedChat,
  seedProjectSessionDetail,
  settledSessionPatch,
} from "./project-session-query-cache";
import { queryKeys } from "./query-keys";
import { invokeRendererQuery } from "./renderer-command";
import { workspaceSessionCommands, workspaceSidebarCommands } from "./workspace-catalog-commands";
import { workspaceIntentsFor, type ChatChange, type SectionPlace } from "./workspace-intents";

/*
 * What a person does to their chats. Each change shows with the gesture in every list and in the
 * open chat, mirrors what Core changes along with it, and is taken back if Core refuses it. The
 * promises settle with Core's answer, for what a gesture still has to say or undo afterwards.
 */

type ChatPatch = Partial<ProjectSessionSummary>;

/** Where chats sat in their Sections, for the Undo of a gesture that took them out. */
export type SectionPlaces = ReadonlyMap<string, SectionPlace>;

interface ChatGesture {
  readonly patch?: ChatPatch;
  readonly place?: SectionPlace;
  /** The Sections Core still has the chats in, which list them again. */
  readonly returnTo?: SectionPlaces;
}

let lastPinnedOrder = 0;
/** After every pin Core has ordered, and after the pins made just before this one. */
export function nextPinnedOrder(): number {
  lastPinnedOrder = Math.max(Date.now(), lastPinnedOrder + 1);
  return lastPinnedOrder;
}

/** The change one gesture makes to the chats a list knows; Core still hears of the others. */
export function chatChanges(
  queryClient: QueryClient,
  sessionIds: readonly string[],
  change: ChatGesture,
): ChatChange[] {
  return sessionIds.flatMap((sessionId): ChatChange[] => {
    const seen = readPresentedChat(queryClient, sessionId);
    if (!seen) return [];
    const place = change.place ?? change.returnTo?.get(sessionId);
    return [
      {
        kind: "session",
        seen: seen.chat,
        seenSectionId: seen.sectionId,
        patch: change.patch ?? {},
        ...(place ? { place } : {}),
      },
    ];
  });
}

export const chatSubject = (sessionId: string): string => `session:${sessionId}`;
export const sectionSubject = (sectionId: string): string => `section:${sectionId}`;

function submitChats<Value>(
  queryClient: QueryClient,
  sessionIds: readonly string[],
  change: ChatGesture,
  send: () => Promise<IntentReceipt<Value>>,
): Promise<Value> {
  return workspaceIntentsFor(queryClient).submit({
    change: { items: chatChanges(queryClient, sessionIds, change) },
    subjects: [
      ...sessionIds.map(chatSubject),
      // A Section made just now has to exist before a chat moves into it.
      ...(change.place?.sectionId ? [sectionSubject(change.place.sectionId)] : []),
    ],
    send,
  });
}

const detailFilter = (sessionId: string) =>
  ({ queryKey: queryKeys.projectSessions.detail(sessionId), exact: true }) as const;

/** The opened record takes Core's answer before the gesture stops showing over it. */
async function sendAndSeed(
  queryClient: QueryClient,
  sessionId: string,
  send: () => Promise<IntentReceipt<ProjectSession | null>>,
): Promise<IntentReceipt<ProjectSession | null>> {
  const receipt = await send();
  // A read begun before the command would bring the old record back.
  await queryClient.cancelQueries(detailFilter(sessionId));
  seedProjectSessionDetail(queryClient, receipt.value);
  return receipt;
}

async function patchDetail(queryClient: QueryClient, sessionId: string, patch: ChatPatch) {
  const { queryKey } = detailFilter(sessionId);
  if (!queryClient.getQueryData<ProjectSession | null>(queryKey)) return;
  await queryClient.cancelQueries(detailFilter(sessionId));
  queryClient.setQueryData<ProjectSession | null>(queryKey, (current) =>
    current ? { ...current, ...patch } : current,
  );
}

/** For commands that answer without a position: one read after them stands at or past it. */
async function positionAfter<Value>(
  sessionId: string,
  command: () => Promise<Value>,
): Promise<IntentReceipt<Value>> {
  const value = await command();
  // The command stands even when that read fails; lists then follow Core's change events alone.
  const commitSeq = await invokeRendererQuery("workspace:tasks:rows", [sessionId], 0).then(
    ({ projectionRevision }) => projectionRevision,
    () => 0,
  );
  return { value, commitSeq };
}

/** Pins a chat at the end of its reader's pins, which takes it out of its Section, or unpins it. */
export function setChatPinned(
  queryClient: QueryClient,
  sessionId: string,
  pinned: boolean,
): Promise<ProjectSession | null> {
  const change = pinned
    ? {
        patch: {
          pinned,
          pinnedOrder: nextPinnedOrder(),
          settledAt: null,
          snooze: null,
        },
        place: { sectionId: null, placement: { kind: "end" } } satisfies SectionPlace,
      }
    : { patch: { pinned, pinnedOrder: null } };
  return submitChats(queryClient, [sessionId], change, () =>
    sendAndSeed(queryClient, sessionId, () =>
      workspaceSessionCommands.setPinned(sessionId, { pinned }),
    ),
  );
}

export function renameChat(
  queryClient: QueryClient,
  sessionId: string,
  title: string,
): Promise<ProjectSession | null> {
  const displayTitle = title.trim();
  // Core keeps the title it has when none is given.
  return submitChats(
    queryClient,
    [sessionId],
    { patch: displayTitle ? { displayTitle } : {} },
    () =>
      sendAndSeed(queryClient, sessionId, () =>
        workspaceSessionCommands.rename(sessionId, { title }),
      ),
  );
}

const unreadPatch = (unread: boolean): ChatPatch =>
  unread ? { unread, settledAt: null } : { unread, wokeAt: null };

/** Marks a chat unread or read; `recordWithOwner` tells an Agent that keeps its own read state. */
export function setChatUnread(
  queryClient: QueryClient,
  sessionId: string,
  unread: boolean,
  recordWithOwner?: () => Promise<void>,
): Promise<ProjectSession | null> {
  return submitChats(queryClient, [sessionId], { patch: unreadPatch(unread) }, async () => {
    await recordWithOwner?.();
    return sendAndSeed(queryClient, sessionId, () =>
      workspaceSessionCommands.markUnread(sessionId, { unread }),
    );
  });
}

/** Sets a chat aside, which ends its pin, or brings it back now with null. */
export function setChatSnooze(
  queryClient: QueryClient,
  sessionId: string,
  snooze: ChatSnoozeRequest | null,
): Promise<ProjectSession | null> {
  const patch: ChatPatch = snooze
    ? {
        snooze: { ...snooze, setAt: Date.now() },
        wokeAt: null,
        pinned: false,
        pinnedOrder: null,
      }
    : { snooze: null };
  return submitChats(queryClient, [sessionId], { patch }, () =>
    sendAndSeed(queryClient, sessionId, () =>
      workspaceSessionCommands.setSnooze(sessionId, { snooze }),
    ),
  );
}

/** Settles chats for their reader, or reopens them; resolves with the ones that changed. */
export function setChatsSettled(
  queryClient: QueryClient,
  sessionIds: readonly string[],
  settled: boolean,
  returnTo?: SectionPlaces,
): Promise<readonly string[]> {
  const patch: ChatPatch = settled ? settledSessionPatch(Date.now()) : { settledAt: null };
  return submitChats(queryClient, sessionIds, { patch, returnTo }, async () => {
    const { value, commitSeq } = await workspaceSessionCommands.setSettled({ sessionIds, settled });
    await Promise.all(value.changedSessionIds.map((id) => patchDetail(queryClient, id, patch)));
    return { value: value.changedSessionIds, commitSeq };
  });
}

export function archiveChat(queryClient: QueryClient, sessionId: string): Promise<void> {
  const patch = { archived: true, archivedAt: new Date().toISOString() };
  return submitChats(queryClient, [sessionId], { patch }, async () => {
    const { commitSeq } = await workspaceSessionCommands.archive(sessionId);
    queryClient.removeQueries(detailFilter(sessionId));
    return { value: undefined, commitSeq };
  });
}

export function unarchiveChat(
  queryClient: QueryClient,
  sessionId: string,
  returnTo?: SectionPlaces,
): Promise<void> {
  const patch = { archived: false, archivedAt: null };
  return submitChats(queryClient, [sessionId], { patch, returnTo }, async () => {
    const { commitSeq } = await workspaceSessionCommands.unarchive(sessionId);
    await patchDetail(queryClient, sessionId, patch);
    return { value: undefined, commitSeq };
  });
}

/** Moves a chat into a Section, which ends its pin, or back to its Project's list or Chats. */
export function moveChatToSection(
  queryClient: QueryClient,
  sessionId: string,
  sectionId: string | null,
  placement: SidebarSectionItemPlacement = { kind: "end" },
): Promise<void> {
  const patch = { pinned: false, pinnedOrder: null };
  return submitChats(
    queryClient,
    [sessionId],
    { patch, place: { sectionId, placement } },
    async () => {
      const { commitSeq } = await workspaceSidebarCommands.moveItem({
        item: { kind: "session", sessionId },
        sectionId,
        placement,
      });
      await patchDetail(queryClient, sessionId, patch);
      return { value: undefined, commitSeq };
    },
  );
}

/** Moves a chat into a Project, or out of every Project, through the owner of its execution. */
export function moveChatToProject<Value = void>(
  queryClient: QueryClient,
  sessionId: string,
  projectId: string | null,
  move: () => Promise<IntentReceipt<Value>>,
): Promise<Value> {
  const patch = { projectId };
  return submitChats(queryClient, [sessionId], { patch }, async () => {
    const receipt = await move();
    await patchDetail(queryClient, sessionId, patch);
    return receipt;
  });
}

/** The Project move of a chat Nodex runs. */
export function moveRuntimeChat(
  sessionId: string,
  projectId: string | null,
): Promise<IntentReceipt<unknown>> {
  return positionAfter(sessionId, () =>
    agentRuntimeRuntime.moveSession({
      operationId: `session-move:${createUuidV7()}`,
      sessionId,
      projectId,
    }),
  );
}
