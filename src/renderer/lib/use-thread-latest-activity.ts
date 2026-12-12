import type { AgentThreadLatestActivity } from "@nodex/agent-runtime/contracts";
import { skipToken, useQuery } from "@tanstack/react-query";
import { defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import { queryKeys } from "./query-keys";
import { invokeRendererQuery } from "./renderer-command";

/** Pass the selected live thread, or null while the view is hidden or the selection is idle. */
export function useThreadLatestActivity(threadId: string | null): AgentThreadLatestActivity | null {
  const query = useQuery({
    queryKey: queryKeys.agentRuntime.latestActivity(threadId),
    queryFn:
      threadId === null
        ? skipToken
        : () => invokeRendererQuery("agent-runtime:thread:latest-activity", { threadId }),
    refetchInterval: 2_000,
    retry: false,
  });
  return query.isSuccess ? query.data : null;
}

/** The selected thread's latest activity as one line in the reader's language. */
export function useThreadLatestActivityText(threadId: string | null): string | null {
  const intl = useIntl();
  const activity = useThreadLatestActivity(threadId);
  return activity ? formatThreadActivity(activity, intl) : null;
}

const MESSAGES = defineMessages({
  failed: { id: "lib.threadActivity.failed", defaultMessage: "Failed: {detail}" },
  stopped: { id: "lib.threadActivity.stopped", defaultMessage: "Stopped: {detail}" },
  pending: { id: "lib.threadActivity.pending", defaultMessage: "Pending: {detail}" },
  readActive: { id: "lib.threadActivity.readActive", defaultMessage: "Reading {detail}" },
  readDone: { id: "lib.threadActivity.readDone", defaultMessage: "Read {detail}" },
  runActive: { id: "lib.threadActivity.runActive", defaultMessage: "Running {detail}" },
  runDone: { id: "lib.threadActivity.runDone", defaultMessage: "Ran {detail}" },
  editActive: { id: "lib.threadActivity.editActive", defaultMessage: "Editing {detail}" },
  editDone: { id: "lib.threadActivity.editDone", defaultMessage: "Edited {detail}" },
  callActive: { id: "lib.threadActivity.callActive", defaultMessage: "Calling {detail}" },
  callDone: { id: "lib.threadActivity.callDone", defaultMessage: "Called {detail}" },
  searchActive: { id: "lib.threadActivity.searchActive", defaultMessage: "Searching for {detail}" },
  searchDone: { id: "lib.threadActivity.searchDone", defaultMessage: "Searched for {detail}" },
});

export function formatThreadActivity(activity: AgentThreadLatestActivity, intl: IntlShape): string {
  const { action, status, detail } = activity;
  if (action === "reply") return detail;
  const values = { detail };
  if (status === "failed") return intl.formatMessage(MESSAGES.failed, values);
  if (status === "cancelled" || status === "interrupted")
    return intl.formatMessage(MESSAGES.stopped, values);
  if (status === "pending" || status === "idle")
    return intl.formatMessage(MESSAGES.pending, values);
  const done = status === "completed";
  const message = {
    read: done ? MESSAGES.readDone : MESSAGES.readActive,
    run: done ? MESSAGES.runDone : MESSAGES.runActive,
    edit: done ? MESSAGES.editDone : MESSAGES.editActive,
    call: done ? MESSAGES.callDone : MESSAGES.callActive,
    search: done ? MESSAGES.searchDone : MESSAGES.searchActive,
  }[action];
  return intl.formatMessage(message, values);
}
