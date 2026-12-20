import { useSyncExternalStore } from "react";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { toast } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";

/** Source threads with a fork underway, whichever surface asked for it. */
const forkingThreadIds = new Set<string>();
const listeners = new Set<() => void>();

function setForking(threadId: string, forking: boolean): void {
  if (forking) forkingThreadIds.add(threadId);
  else forkingThreadIds.delete(threadId);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Forks a chat with its progress: "Forking chat…" stays from the gesture until the fork settles,
 * since the menu or command that asked for it has already closed by then. A chat forks once at a
 * time; asking again while its fork runs does nothing, as the toast already says it is underway.
 * A failure rejects, so the caller still reports it in the words of what was asked.
 */
export async function forkChatWithFeedback(
  sourceThreadId: string,
  fork: () => Promise<void>,
): Promise<void> {
  if (forkingThreadIds.has(sourceThreadId)) return;
  setForking(sourceThreadId, true);
  const progress = toast.info(
    getIntl().formatMessage({
      id: "workbench.forkChatFeedback.forking",
      defaultMessage: "Forking chat…",
    }),
    {
      duration: 0,
      dismissible: false,
      leading: <ActivitySpinnerIcon className="icon-xs" />,
    },
  );
  try {
    await fork();
  } finally {
    setForking(sourceThreadId, false);
    progress.close();
  }
}

/** Whether a fork of this chat is underway, so its Fork actions can wait for it. */
export function useChatForkPending(sourceThreadId: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => sourceThreadId !== null && forkingThreadIds.has(sourceThreadId),
  );
}
