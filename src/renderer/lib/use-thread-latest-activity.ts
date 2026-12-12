import type { AgentThreadLatestActivity } from "@nodex/agent-runtime/contracts";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useIntl, type IntlShape } from "@/lib/i18n";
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

/** One line in the reader's language: the verb comes from here, the subject from the thread. */
export function formatThreadActivity(activity: AgentThreadLatestActivity, intl: IntlShape): string {
  const { action, status, detail } = activity;
  if (action === "reply") return detail;
  const values = { detail };
  if (status === "failed")
    return intl.formatMessage(
      { id: "lib.threadActivity.failed", defaultMessage: "Failed: {detail}" },
      values,
    );
  if (status === "cancelled" || status === "interrupted")
    return intl.formatMessage(
      { id: "lib.threadActivity.stopped", defaultMessage: "Stopped: {detail}" },
      values,
    );
  if (status === "pending" || status === "idle")
    return intl.formatMessage(
      { id: "lib.threadActivity.pending", defaultMessage: "Pending: {detail}" },
      values,
    );
  const done = status === "completed";
  switch (action) {
    case "read":
      return done
        ? intl.formatMessage(
            { id: "lib.threadActivity.readDone", defaultMessage: "Read {detail}" },
            values,
          )
        : intl.formatMessage(
            { id: "lib.threadActivity.readActive", defaultMessage: "Reading {detail}" },
            values,
          );
    case "run":
      return done
        ? intl.formatMessage(
            { id: "lib.threadActivity.runDone", defaultMessage: "Ran {detail}" },
            values,
          )
        : intl.formatMessage(
            { id: "lib.threadActivity.runActive", defaultMessage: "Running {detail}" },
            values,
          );
    case "edit":
      return done
        ? intl.formatMessage(
            { id: "lib.threadActivity.editDone", defaultMessage: "Edited {detail}" },
            values,
          )
        : intl.formatMessage(
            { id: "lib.threadActivity.editActive", defaultMessage: "Editing {detail}" },
            values,
          );
    case "call":
      return done
        ? intl.formatMessage(
            { id: "lib.threadActivity.callDone", defaultMessage: "Called {detail}" },
            values,
          )
        : intl.formatMessage(
            { id: "lib.threadActivity.callActive", defaultMessage: "Calling {detail}" },
            values,
          );
    case "search":
      return done
        ? intl.formatMessage(
            { id: "lib.threadActivity.searchDone", defaultMessage: "Searched for {detail}" },
            values,
          )
        : intl.formatMessage(
            { id: "lib.threadActivity.searchActive", defaultMessage: "Searching for {detail}" },
            values,
          );
  }
}
