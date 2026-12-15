import { useCallback, useRef } from "react";
import { decideInbox, setChatSettled, useHosts } from "../../runtime";
import { lightTap } from "../../ui/primitives";
import { showFailure, showSnack } from "../../ui/snackbar";

type Change =
  | {
      readonly settled: true;
      readonly turn?: { readonly pageId: string; readonly episode: string };
    }
  | { readonly settled: false };

/** A Turn settles only the episode on screen. Undo always reopens the original chat. */
export const useChatSettlement = () => {
  const { activeHostId } = useHosts();
  const pending = useRef(false);
  return useCallback(
    async (sessionId: string, change: Change): Promise<boolean> => {
      if (!activeHostId || pending.current) return false;
      pending.current = true;
      lightTap();
      try {
        if (change.settled && change.turn) {
          const { pageId, episode } = change.turn;
          await decideInbox(pageId, { type: "turn_settle", episode });
        } else {
          await setChatSettled(activeHostId, sessionId, change.settled);
        }
        showSnack({
          text: change.settled ? "Chat settled" : "Chat reopened",
          action: change.settled
            ? {
                label: "Undo",
                run: () => {
                  setChatSettled(activeHostId, sessionId, false).catch((cause: unknown) =>
                    showFailure("Couldn’t reopen chat", cause),
                  );
                },
              }
            : undefined,
        });
        return true;
      } catch (cause) {
        showFailure(change.settled ? "Couldn’t settle chat" : "Couldn’t reopen chat", cause);
        return false;
      } finally {
        pending.current = false;
      }
    },
    [activeHostId],
  );
};
