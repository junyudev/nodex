import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { useAgentRuntimeConnectionState } from "@/lib/agent-runtime-session-activity";
import { spaceQueryKey } from "@/lib/renderer-space";

/** Bursts of progress share one re-read; a run reports each member's every step. */
const REREAD_COALESCE_MS = 150;
const REPORT_WAIT_MS = 20_000;
const REPORT_POLL_MS = 2_000;

const workflowRunQueryKey = (sessionId: string, threadId: string) =>
  spaceQueryKey(["agent-runtime", "workflow-run", sessionId, threadId]);

function readWorkflowRun({
  queryKey: [, , , , sessionId, threadId],
}: QueryFunctionContext<ReturnType<typeof workflowRunQueryKey>>) {
  return agentRuntimeRuntime.workflowRun({ sessionId, threadId });
}

const workflowRunOptions = (sessionId: string, threadId: string) =>
  queryOptions({
    queryKey: workflowRunQueryKey(sessionId, threadId),
    queryFn: readWorkflowRun,
    refetchOnMount: "always",
    // Claude Code saves a run's report as the run ends, sometimes after its last report; a run
    // that ended without one is read again for a little while, until the report is in.
    refetchInterval: (query) => {
      const ended = query.state.data;
      if (!ended || ended.completedAt === null || ended.returned !== undefined) return false;
      return Date.now() - ended.completedAt < REPORT_WAIT_MS ? REPORT_POLL_MS : false;
    },
  });

/**
 * A workflow run as its own view reads it, kept current: the conversation that holds the run
 * reports every change to it as a subagent report, and each report re-reads the run.
 */
export function useWorkflowRun(input: {
  readonly sessionId: string;
  /** The conversation whose Subagents tab shows the run; it reports the run's changes. */
  readonly rootThreadId: string;
  /** The run's own thread. */
  readonly threadId: string;
}) {
  const { sessionId, rootThreadId, threadId } = input;
  const queryClient = useQueryClient();
  const run = useQuery(workflowRunOptions(sessionId, threadId));
  const connection = useAgentRuntimeConnectionState();
  // A replacement Runtime process has no memory of earlier subscriptions; attach again.
  const readyGeneration = connection.status === "ready" ? connection.generation : null;
  const reread = useEffectEvent(() => {
    void queryClient.invalidateQueries({ queryKey: workflowRunQueryKey(sessionId, threadId) });
  });
  useEffect(() => {
    if (readyGeneration === null) return;
    let active = true;
    let release: (() => void) | undefined;
    let timer: number | undefined;
    const schedule = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (active) reread();
      }, REREAD_COALESCE_MS);
    };
    const attach = () => {
      void agentRuntimeRuntime
        .subscribe({ sessionId, threadId: rootThreadId, subagentTree: true }, (notification) => {
          if (!active) return;
          if (notification.type === "reset-required") {
            release?.();
            release = undefined;
            attach();
            return;
          }
          if (notification.type !== "event") return;
          if (notification.event.overviewSubagent?.childThreadId === threadId) schedule();
        })
        .then((unsubscribe) => {
          if (!active) unsubscribe();
          else {
            release = unsubscribe;
            // Whatever changed before the subscription took hold is in this read.
            reread();
          }
        })
        .catch(() => {
          // The read still shows the run as last known; the next attachment tries again.
        });
    };
    attach();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      release?.();
    };
  }, [sessionId, rootThreadId, threadId, readyGeneration]);
  return run;
}
