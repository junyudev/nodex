import { useRef, useState } from "react";
import { getIntl } from "@/lib/i18n";
import { toastFailure } from "@/lib/failure-toast";

interface ProjectMove {
  readonly sessionId: string;
  /** The chat's Project when the move began. */
  readonly from: string | null;
  readonly to: string | null;
  readonly landed: boolean;
}

/**
 * An unstarted chat works in its own Project: choosing another moves the chat there, so the chat
 * the person writes in is the one that starts, listed where it will run. The choice shows at once,
 * and a first message sent meanwhile waits for the move to land.
 */
export function useUnstartedChatProject({
  sessionId,
  projectId,
  move,
}: {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly move: (projectId: string | null) => Promise<void>;
}) {
  const [pending, setPending] = useState<ProjectMove | null>(null);
  const landing = useRef<Promise<void> | null>(null);
  // The chat's own Project takes over once it has left where the move began.
  const settled =
    pending !== null &&
    (pending.sessionId !== sessionId || (pending.landed && projectId !== pending.from));
  if (settled) setPending(null);
  const current = settled ? null : pending;

  function choose(next: string | null) {
    // One move at a time: the menu closes on a choice, so a second one rarely races the first.
    if (current && !current.landed) return;
    if (next === (current?.to ?? projectId)) return;
    const started: ProjectMove = { sessionId, from: projectId, to: next, landed: false };
    setPending(started);
    const moved = move(next).finally(() => {
      if (landing.current === moved) landing.current = null;
    });
    landing.current = moved;
    moved.then(
      () => setPending((value) => (value === started ? { ...started, landed: true } : value)),
      (error: unknown) => {
        setPending((value) => (value === started ? null : value));
        toastFailure(
          getIntl().formatMessage({
            id: "conversation.useUnstartedChatProject.moveFailed",
            defaultMessage: "Couldn’t change this chat’s project",
          }),
          error,
        );
      },
    );
  }

  return {
    projectId: current ? current.to : projectId,
    choose,
    /** Resolves once the chosen Project is the chat's own, and rejects if the move failed. */
    landed: () => landing.current ?? Promise.resolve(),
  };
}
