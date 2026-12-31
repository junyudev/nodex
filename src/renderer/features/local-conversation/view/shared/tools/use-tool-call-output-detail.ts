import { useIntl } from "@/lib/i18n";
import { useEffect, useState } from "react";
import type { CodexTranscriptEntry } from "../../../../../lib/types";
import { useConversationRuntimeOverride } from "../../../conversation-runtime";

/** An open output follows new completion evidence; closed or superseded reads cannot publish errors. */
export function useToolCallOutputDetail(
  item: CodexTranscriptEntry,
  expanded: boolean,
  outputOmitted: boolean | undefined,
) {
  const intl = useIntl();
  const runtime = useConversationRuntimeOverride();
  const [error, setError] = useState<{
    readonly version: string | CodexTranscriptEntry["updatedAt"];
  } | null>(null);
  const itemId = item.commandExecutionItemId ?? item.rawItemId ?? item.itemId;
  const threadId = item.threadId;
  const version = item.outputVersion ?? item.updatedAt;
  const needsDetail = expanded && outputOmitted === true;
  const [previousRead, setPreviousRead] = useState({
    needsDetail,
    runtime,
    threadId,
    itemId,
    version,
  });
  if (
    previousRead.needsDetail !== needsDetail ||
    previousRead.runtime !== runtime ||
    previousRead.threadId !== threadId ||
    previousRead.itemId !== itemId ||
    previousRead.version !== version
  ) {
    setPreviousRead({ needsDetail, runtime, threadId, itemId, version });
    setError(null);
  }
  useEffect(() => {
    if (!needsDetail || !runtime?.readItemDetail) return;
    let current = true;
    void runtime.readItemDetail(threadId, itemId).catch(() => {
      if (current) setError({ version });
    });
    return () => {
      current = false;
    };
  }, [needsDetail, runtime, threadId, itemId, version]);
  const available = Boolean(runtime?.readItemDetail);
  const loadError =
    needsDetail && error?.version === version
      ? intl.formatMessage({
          id: "conversation.useToolCallOutputDetail.loadError",
          defaultMessage: "Unable to load tool output",
        })
      : null;
  const pendingOutput = !needsDetail
    ? null
    : (loadError ??
      (available
        ? intl.formatMessage({
            id: "conversation.toolCallInspector.loadingOutput",
            defaultMessage: "Loading output…",
          })
        : intl.formatMessage({
            id: "conversation.toolCallInspector.unavailable",
            defaultMessage: "Tool output unavailable",
          })));
  return { error: loadError, available, pendingOutput };
}
