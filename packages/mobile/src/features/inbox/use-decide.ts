import type { InboxDecision } from "@nodex/mobile-protocol";

import { useRootNavigation } from "../../navigation/types";
import { decideInbox, undoInbox } from "../../runtime";
import { RpcFailure } from "../../runtime/rpc-client";
import { lightTap } from "../../ui/primitives";
import { showFailure, showSnack } from "../../ui/snackbar";
import { decisionReversal } from "./inbox-presentation";

export function handlePassedReturnTime(cause: unknown, recover: () => void): boolean {
  if (!(cause instanceof RpcFailure) || cause.code !== "inbox_snooze_time_passed") return false;
  recover();
  return true;
}

/**
 * Runs a decision, then offers what it allows next: the chat it started, or undo. A chat a message
 * starts opens through that message, which shows it starting and opens it once its host has.
 */
export const useDecide = () => {
  const navigation = useRootNavigation();
  return async (
    entryId: string,
    decision: InboxDecision,
    done: string,
    onFailure?: (cause: unknown) => boolean,
    reverseWith?: InboxDecision,
  ): Promise<boolean> => {
    lightTap();
    try {
      const { undoToken, sessionId } = await decideInbox(entryId, decision);
      if (sessionId) {
        showSnack({
          text: done,
          action: {
            label: "Open",
            run: () =>
              decision.type === "accept" ||
              decision.type === "start_chat" ||
              decision.type === "start_batch"
                ? navigation.navigate("Message", { pageId: entryId, openChat: sessionId })
                : navigation.navigate("Chat", { sessionId }),
          },
        });
        return true;
      }
      const reversal = reverseWith ?? decisionReversal(decision);
      const undo = undoToken
        ? () => undoInbox(undoToken)
        : reversal
          ? () => decideInbox(entryId, reversal)
          : null;
      showSnack({
        text: done,
        ...(undo
          ? {
              action: {
                label: "Undo",
                run: () => {
                  undo().catch((cause: unknown) => showFailure("Could not undo", cause));
                },
              },
            }
          : {}),
      });
      return true;
    } catch (cause) {
      if (!onFailure?.(cause)) showFailure("That didn't go through", cause);
      return false;
    }
  };
};
