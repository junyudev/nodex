import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatWaitEntry } from "../../shared/chat-wait";
import { projectSessionDetailQueryOptions, projectSessionWaitsQueryOptions } from "./query-options";
import { queryKeys } from "./query-keys";
import { workspaceSessionCommands } from "./workspace-catalog-commands";

const NO_WAITS: readonly ChatWaitEntry[] = [];

export interface SessionWaitsOwner {
  /** The Waits Nodex keeps for the chat: still waiting, or waking it. */
  readonly live: readonly ChatWaitEntry[];
  /** Waits whose wake could not reach the chat, until something answers them. */
  readonly stranded: readonly ChatWaitEntry[];
  /** Whether the reader may resolve them: they may manage the chat. */
  readonly canManage: boolean;
  /**
   * Stops a live Wait without waking the chat, or dismisses a stranded one; settles once the
   * chat's Waits are read again.
   */
  readonly stop: (waitId: string) => Promise<void>;
  /** Sends a stranded Wait's wake to the chat once more. */
  readonly wakeAgain: (waitId: string) => Promise<void>;
}

/**
 * A chat's Waits as Core keeps them, read again whenever the chat changes, with Stop and Wake again
 * for a person who may manage the chat. A null chat reads nothing.
 */
export function useSessionWaits(sessionId: string | null): SessionWaitsOwner {
  const queryClient = useQueryClient();
  const enabled = sessionId !== null;
  const waits = useQuery({ ...projectSessionWaitsQueryOptions(sessionId ?? ""), enabled });
  const session = useQuery({ ...projectSessionDetailQueryOptions(sessionId ?? ""), enabled });
  const resolve = async (waitId: string, action: "stop" | "wake_again") => {
    await workspaceSessionCommands.resolveWait(waitId, action);
    if (sessionId === null) return;
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projectSessions.waits(sessionId),
      exact: true,
    });
  };
  return {
    live: waits.data?.live ?? NO_WAITS,
    stranded: waits.data?.stranded ?? NO_WAITS,
    canManage: session.data?.canManage === true,
    stop: (waitId) => resolve(waitId, "stop"),
    wakeAgain: (waitId) => resolve(waitId, "wake_again"),
  };
}
