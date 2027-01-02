import { z } from "zod";
import { forgetStoredSession } from "@/features/local-conversation/conversation-snapshot-store";
import type { AgentRuntimeDeletionImpact } from "../../shared/agent-runtime-api";
import { createUuidV7 } from "../../shared/uuid-v7";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { isHostedChat } from "./hosted-chat";
import { getIntl } from "./i18n";
import { persistedAtom } from "./maitai";
import { deleteArchivedChat } from "./workbench-settings-runtime";
import { workspaceSessionCommands } from "./workspace-catalog-commands";

export interface ChatToDelete {
  /** Its Session, or its Thread when only its Agent keeps it. */
  readonly id: string;
  /** Only its Agent keeps it, so nothing in Nodex forks it or holds files sent in it. */
  readonly native?: boolean;
  readonly title: string;
}

/** A chat that still shows the history of the one it was forked from. */
export type ChatFork = AgentRuntimeDeletionImpact["forks"][number];

export interface ChatDeletionPlan {
  /** The chats to delete, each after the ones forked from it. */
  readonly chats: readonly ChatToDelete[];
  /** Chats that stay because a fork that is not being deleted still shows their history. */
  readonly held: readonly { readonly chat: ChatToDelete; readonly forks: readonly ChatFork[] }[];
  /** How many files the person sent in the chats to delete. */
  readonly fileCount: number;
  /** Agents that may keep a history of their own that Nodex cannot delete. */
  readonly historyKeptBy: readonly string[];
}

/** Whether files sent in a deleted chat go with it, as the person last chose. */
export const deleteSentFilesAtom = persistedAtom<boolean>({
  debugLabel: "delete-sent-files",
  storageKey: "nodex:delete-sent-files:v1",
  defaultValue: true,
  hydration: "eager",
  synchronization: "cross-window",
  decode: (value) => z.boolean().catch(true).parse(value),
});

/**
 * Reads what deleting the chats takes along. One chat can be deleted together with its forks, so
 * theirs is read too. A team Space's host does not tell a Member's Device any of it.
 */
export async function readChatDeletionImpact(
  chats: readonly ChatToDelete[],
): Promise<readonly AgentRuntimeDeletionImpact[]> {
  const sessionIds = chats.flatMap((chat) => (chat.native ? [] : [chat.id]));
  if (sessionIds.length === 0 || isHostedChat()) return [];
  const impacts = await agentRuntimeRuntime.deletionImpact({ sessionIds });
  const forks = chats.length === 1 ? impacts.flatMap((impact) => impact.forks) : [];
  if (forks.length === 0) return impacts;
  const ofForks = await agentRuntimeRuntime.deletionImpact({
    sessionIds: forks.map((fork) => fork.sessionId),
  });
  return [...impacts, ...ofForks];
}

/** Decides which chats go, in which order, and which have to wait for their forks. */
export function planChatDeletion(
  chosen: readonly ChatToDelete[],
  impacts: readonly AgentRuntimeDeletionImpact[],
  withForks: boolean,
): ChatDeletionPlan {
  const impactOf = new Map(impacts.map((impact) => [impact.sessionId, impact]));
  const forksOf = (chat: ChatToDelete) => impactOf.get(chat.id)?.forks ?? [];
  const going = new Map(chosen.map((chat) => [chat.id, chat]));
  if (withForks)
    for (const fork of chosen.flatMap(forksOf))
      going.set(fork.sessionId, { id: fork.sessionId, title: fork.title });
  // A chat's forks include the forks of those, so one look decides, whatever the order.
  const held = [...going.values()].flatMap((chat) => {
    const forks = forksOf(chat).filter((fork) => !going.has(fork.sessionId));
    return forks.length > 0 ? [{ chat, forks }] : [];
  });
  for (const { chat } of held) going.delete(chat.id);
  // For the same reason a chat always has more of them than any chat forked from it.
  const chats = [...going.values()].toSorted(
    (left, right) => forksOf(left).length - forksOf(right).length,
  );
  const taken = chats.flatMap((chat) => impactOf.get(chat.id) ?? []);
  return {
    chats,
    held,
    fileCount: taken.reduce((count, impact) => count + impact.files.length, 0),
    historyKeptBy: [...new Set(taken.flatMap((impact) => impact.historyKeptBy))],
  };
}

/** Deletes the chats in the order given and stops at the first one that cannot go. */
export async function deleteChats(
  chats: readonly ChatToDelete[],
  input: { readonly keepFiles: boolean },
): Promise<void> {
  for (const chat of chats) {
    if (!chat.native) {
      await workspaceSessionCommands.delete(chat.id, input);
      forgetStoredSession(chat.id);
      continue;
    }
    if (await deleteArchivedChat(chat.id)) continue;
    throw new Error(
      getIntl().formatMessage(
        { id: "settings.archivedChats.couldNotDelete", defaultMessage: "Could not delete {value}" },
        { value: chat.title },
      ),
    );
  }
}

/**
 * Deletes a side chat after what was forked from it. It goes through its own command because it may
 * live on a team Space's host.
 */
export async function deleteSideChatContent(
  sessionId: string,
  plan: ChatDeletionPlan | null,
  keepFiles: boolean,
): Promise<void> {
  await deleteChats(plan?.chats.filter((chat) => chat.id !== sessionId) ?? [], { keepFiles });
  const result = await agentRuntimeRuntime.deleteSideChat({
    sessionId,
    requestId: createUuidV7(),
    ...(keepFiles ? { keepFiles } : {}),
  });
  if (result.deleted) forgetStoredSession(sessionId);
}
