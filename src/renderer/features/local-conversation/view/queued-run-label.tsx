import { useQuery, type QueryFunctionContext } from "@tanstack/react-query";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { spaceQueryKey } from "@/lib/renderer-space";
import { FormattedMessage } from "@/lib/i18n";
import type { ConversationProviderPresentation } from "../thread-stage-types";

export function QueuedRunLabel({ position }: { readonly position: number }) {
  return (
    <span role="status" className="shrink-0 text-xs text-token-description-foreground">
      <FormattedMessage
        id="conversation.queuedRunLabel.position"
        defaultMessage="Queued · {position, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}"
        values={{ position }}
      />
    </span>
  );
}

type AdmissionKey = readonly [
  "space",
  string,
  "agent-runtime",
  "admission",
  string,
  string | null,
  string,
];

async function readWaitingAdmission({ queryKey }: QueryFunctionContext<AdmissionKey>) {
  const [, , , , sessionId, threadId, runId] = queryKey;
  const control = await agentRuntimeRuntime.control({ sessionId, threadId: threadId ?? undefined });
  return control.waitingAdmissions?.find((entry) => entry.runId === runId) ?? null;
}

/** Queue positions are machine-wide and can change while this Thread emits no events. */
export function QueuedRunStatus({
  queue,
}: {
  readonly queue: NonNullable<ConversationProviderPresentation["admissionQueue"]>;
}) {
  const result = useQuery({
    queryKey: spaceQueryKey([
      "agent-runtime",
      "admission",
      queue.target.sessionId,
      queue.target.threadId ?? null,
      queue.runId,
    ]),
    queryFn: readWaitingAdmission,
    gcTime: 5_000,
    // The Runtime records admission with Run creation. An admitted Run never queues again.
    refetchInterval: (query) => (query.state.data === null ? false : 1000),
  });
  return result.data ? <QueuedRunLabel position={result.data.position} /> : null;
}
