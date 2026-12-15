import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatWaitEntry } from "../../shared/chat-wait";
import { projectSessionDetailQueryOptions, projectSessionWaitsQueryOptions } from "./query-options";
import { queryKeys } from "./query-keys";
import { workspaceSessionCommands } from "./workspace-catalog-commands";

const NO_WAITS: readonly ChatWaitEntry[] = [];

export interface SessionWaitsOwner {
  /** The Waits Nodex keeps for the chat: still waiting, or waking it. */
  readonly live: readonly ChatWaitEntry[];
  /** Whether the reader may stop them: they may manage the chat. */
  readonly canStop: boolean;
  /** Stops a Wait without waking the chat; settles once the chat's Waits are read again. */
  readonly stop: (waitId: string) => Promise<void>;
}

/**
 * A chat's Waits as Core keeps them, read again whenever the chat changes, with Stop for a person
 * who may manage the chat. A null chat reads nothing.
 */
export function useSessionWaits(sessionId: string | null): SessionWaitsOwner {
  const queryClient = useQueryClient();
  const enabled = sessionId !== null;
  const waits = useQuery({ ...projectSessionWaitsQueryOptions(sessionId ?? ""), enabled });
  const session = useQuery({ ...projectSessionDetailQueryOptions(sessionId ?? ""), enabled });
  return {
    live: waits.data?.live ?? NO_WAITS,
    canStop: session.data?.canManage === true,
    stop: async (waitId) => {
      await workspaceSessionCommands.cancelWait(waitId);
      if (sessionId === null) return;
      await queryClient.invalidateQueries({
        queryKey: queryKeys.projectSessions.waits(sessionId),
        exact: true,
      });
    },
  };
}
