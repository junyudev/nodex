import type { AgentThreadDoing, AgentThreadNow } from "@nodex/agent-runtime/contracts";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import type { IntlShape } from "@/lib/i18n";
import { projectCodexMarkdownLabel } from "../../shared/codex-markdown-text";
import { THOUGHT_STATUS_FALLBACK_MESSAGE } from "../../shared/thought-presentation";
import { queryKeys } from "./query-keys";
import { invokeRendererQuery } from "./renderer-command";

/**
 * Where the selected thread's own work stands now, or undefined until it is first read. Pass null
 * while the view is hidden or shows nothing of it; `follow` keeps it current while the thread's
 * work goes on. Work that ends is read once more, so its final words arrive, and the earlier
 * answer shows until they do.
 */
export function useThreadNow(
  threadId: string | null,
  follow: boolean,
): AgentThreadNow | null | undefined {
  const query = useQuery({
    queryKey: queryKeys.agentRuntime.threadNow(threadId, follow),
    placeholderData: keepPreviousData,
    queryFn:
      threadId === null
        ? skipToken
        : () => invokeRendererQuery("agent-runtime:thread:now", { threadId }),
    // An answer is about its moment; one from an earlier look stands in only until the next.
    staleTime: 0,
    refetchInterval: follow ? 2_000 : false,
    retry: false,
  });
  if (threadId === null) return null;
  return query.isPending ? undefined : (query.data ?? null);
}

/** How far a thread has come through the steps it lists. */
export interface ThreadPlanProgress {
  readonly done: number;
  readonly total: number;
  /** The step the Agent itself is on; the tasks it delegated speak for themselves. */
  readonly step: string | null;
}

/** The thread's progress while it works and steps remain, or null. */
export function threadPlanProgress(
  now: AgentThreadNow | null | undefined,
): ThreadPlanProgress | null {
  if (!now?.steps || now.doing === null) return null;
  const done = now.steps.filter((step) => step.status === "completed").length;
  if (done === now.steps.length) return null;
  return {
    done,
    total: now.steps.length,
    step:
      now.steps.find((step) => step.status === "running" && step.task === undefined)?.text ?? null,
  };
}

/** A thread's latest words as plain text for a line or two. */
export const threadSaidText = (now: AgentThreadNow | null | undefined): string | null =>
  now?.said ? projectCodexMarkdownLabel(now.said.text) : null;

/**
 * What a thread is doing, as one line in the reader's language: the verb comes from here, the
 * subject from the thread. Between actions it names its Thought's heading, else the step its
 * to-do list is on, else that it thinks.
 */
export function formatThreadDoing(
  doing: AgentThreadDoing,
  context: { readonly step: string | null; readonly liveSubagents: number },
  intl: IntlShape,
): string {
  switch (doing.kind) {
    case "thinking":
      return (
        (doing.heading === null ? null : projectCodexMarkdownLabel(doing.heading)) ??
        context.step ??
        intl.formatMessage(THOUGHT_STATUS_FALLBACK_MESSAGE)
      );
    case "writing":
      return intl.formatMessage({ id: "lib.threadNow.writing", defaultMessage: "Writing" });
    case "waiting":
      return context.liveSubagents > 0
        ? intl.formatMessage(
            {
              id: "lib.threadNow.waitingForSubagents",
              defaultMessage: "Waiting for {count, plural, one {# subagent} other {# subagents}}",
            },
            { count: context.liveSubagents },
          )
        : intl.formatMessage({
            id: "lib.threadNow.waitingForBackground",
            defaultMessage: "Waiting for background work",
          });
    case "action":
      return formatThreadAction(doing, intl);
  }
}

function formatThreadAction(
  { action, detail }: Extract<AgentThreadDoing, { kind: "action" }>,
  intl: IntlShape,
): string {
  const values = { detail };
  switch (action) {
    case "read":
      return detail === null
        ? intl.formatMessage({ id: "lib.threadNow.readFile", defaultMessage: "Reading a file" })
        : intl.formatMessage(
            { id: "lib.threadNow.read", defaultMessage: "Reading {detail}" },
            values,
          );
    case "run":
      return detail === null
        ? intl.formatMessage({
            id: "lib.threadNow.runCommand",
            defaultMessage: "Running a command",
          })
        : intl.formatMessage(
            { id: "lib.threadNow.run", defaultMessage: "Running {detail}" },
            values,
          );
    case "edit":
      return detail === null
        ? intl.formatMessage({ id: "lib.threadNow.editFiles", defaultMessage: "Editing files" })
        : intl.formatMessage(
            { id: "lib.threadNow.edit", defaultMessage: "Editing {detail}" },
            values,
          );
    case "call":
      return detail === null
        ? intl.formatMessage({ id: "lib.threadNow.callTool", defaultMessage: "Using a tool" })
        : intl.formatMessage(
            { id: "lib.threadNow.call", defaultMessage: "Calling {detail}" },
            values,
          );
    case "search":
      return detail === null
        ? intl.formatMessage({ id: "lib.threadNow.searchAny", defaultMessage: "Searching" })
        : intl.formatMessage(
            { id: "lib.threadNow.search", defaultMessage: "Searching for {detail}" },
            values,
          );
    case "delegate":
      return detail === null
        ? intl.formatMessage({
            id: "lib.threadNow.delegateAny",
            defaultMessage: "Waiting for a subagent",
          })
        : intl.formatMessage(
            { id: "lib.threadNow.delegate", defaultMessage: "Waiting for {detail}" },
            values,
          );
    case "compact":
      return intl.formatMessage({
        id: "lib.threadNow.compact",
        defaultMessage: "Compacting context",
      });
  }
}
