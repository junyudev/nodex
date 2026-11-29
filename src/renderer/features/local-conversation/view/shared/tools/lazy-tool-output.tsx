import { useIntl } from "@/lib/i18n";
import { useState } from "react";
import { skipToken, useQuery, type QueryFunctionContext } from "@tanstack/react-query";
import { agentBackendRuntime } from "@/lib/agent-backend-runtime";
import { spaceQueryKey } from "@/lib/renderer-space";
import type { AgentToolOutputReference } from "../../../../../../shared/agent-tool-output";
import { useNativeToolOutputThreadId } from "../../conversation-tool-output-context";

const toolOutputKey = (threadId: string | null, reference: AgentToolOutputReference | null) =>
  spaceQueryKey([
    "agent-tool-output",
    threadId,
    reference?.sessionId ?? null,
    reference?.nativeMessageId ?? null,
    reference?.toolUseId ?? null,
  ]);

function readNativeToolOutput({
  queryKey: [, , , threadId, expectedSessionId, nativeMessageId, toolUseId],
}: QueryFunctionContext<ReturnType<typeof toolOutputKey>>) {
  if (
    threadId === null ||
    expectedSessionId === null ||
    nativeMessageId === null ||
    toolUseId === null
  )
    throw new Error("Tool output is unavailable");
  return agentBackendRuntime.toolOutput({
    threadId,
    expectedSessionId,
    nativeMessageId,
    toolUseId,
  });
}

/** Full output is an explicit owner query, never another resident transcript copy. */
export function LazyToolOutput({ reference }: { reference: AgentToolOutputReference }) {
  const intl = useIntl();
  const threadId = useNativeToolOutputThreadId();
  const [expanded, setExpanded] = useState(false);
  const requested = expanded && threadId !== null;
  const query = useQuery({
    queryKey: toolOutputKey(requested ? threadId : null, requested ? reference : null),
    queryFn: requested ? readNativeToolOutput : skipToken,
    staleTime: Infinity,
    gcTime: 30_000,
    retry: false,
  });
  if (threadId === null) return null;
  return (
    <div className="px-3 py-1 text-xs">
      <button
        type="button"
        className="text-token-text-secondary hover:text-token-text-primary"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded
          ? intl.formatMessage({
              id: "conversation.lazyToolOutput.hideFullOutput",
              defaultMessage: "Hide full output",
            })
          : intl.formatMessage({
              id: "conversation.lazyToolOutput.showFullOutput",
              defaultMessage: "Show full output",
            })}
      </button>
      {expanded ? (
        query.isPending ? (
          <p className="text-token-text-secondary">
            {intl.formatMessage({
              id: "conversation.lazyToolOutput.loading",
              defaultMessage: "Loading…",
            })}
          </p>
        ) : query.error ? (
          <button
            type="button"
            className="text-token-text-secondary"
            onClick={() => {
              void query.refetch();
            }}
          >
            {intl.formatMessage({
              id: "conversation.lazyToolOutput.retryOutput",
              defaultMessage: "Retry output",
            })}
          </button>
        ) : query.data ? (
          <>
            <pre className="codex-tool-code max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-token-text-primary">
              {query.data.text}
            </pre>
            {query.data.truncated ? (
              <p className="text-token-text-secondary">
                {intl.formatMessage(
                  {
                    id: "conversation.lazyToolOutput.displayLimit",
                    defaultMessage:
                      "Output exceeds the display limit ({count, plural, other {# bytes}})",
                  },
                  { count: query.data.originalBytes },
                )}
              </p>
            ) : null}
          </>
        ) : null
      ) : null}
    </div>
  );
}
