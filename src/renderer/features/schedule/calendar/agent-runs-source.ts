import { useQueries, useQuery } from "@tanstack/react-query";
import { readAgentWork } from "@/lib/agents-map-api";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { useAutomationsQuery } from "@/lib/use-automations-query";
import { spaceQueryKey } from "@/lib/renderer-space";
import { DAY_MINUTES, instantOf, wallTime } from "../../../../shared/page-schedule";
import type { AgentRun } from "./agent-runs";

const NO_DAYS: readonly number[] = [];
const NO_RUNS: readonly AgentRun[] = [];

/** When Agents worked on the days on screen, and when an Automation next starts them. */
export function useAgentRuns(days: readonly number[] | null, now: number): readonly AgentRun[] {
  const shown = days ?? NO_DAYS;
  const first = shown[0] ?? 0;
  const last = shown.at(-1) ?? 0;
  const from = instantOf(first * DAY_MINUTES).toISOString();
  const to = instantOf((last + 1) * DAY_MINUTES).toISOString();
  const present = now >= first * DAY_MINUTES && now < (last + 1) * DAY_MINUTES;
  const work = useQuery({
    queryKey: spaceQueryKey(["agent-work", from, to] as const),
    queryFn: () => readAgentWork({ from, to }),
    // What Agents did on a past day changes only when a chat is deleted.
    enabled: days !== null && first * DAY_MINUTES <= now,
    staleTime: 30_000,
    refetchInterval: present ? 60_000 : false,
    retry: false,
  });
  const automations = useAutomationsQuery().data;
  const spans = work.data ?? [];
  const threadIds = [...new Set(spans.map((span) => span.rootThreadId))];
  const titles = useQueries({
    queries: threadIds.map((threadId) => conversationIdentityQueryOptions(threadId)),
    combine: (results) =>
      new Map(threadIds.map((threadId, index) => [threadId, results[index]?.data?.title ?? null])),
  });
  if (days === null) return NO_RUNS;
  return [
    ...spans.map((span): AgentRun => {
      const start = wallTime(new Date(span.startedAt));
      return {
        id: `${span.sessionId}:${span.startedAt}`,
        title: titles.get(span.rootThreadId) ?? "",
        start,
        end: Math.max(start + 1, span.endedAt ? wallTime(new Date(span.endedAt)) : now),
        state: span.state,
        target: { kind: "chat", sessionId: span.sessionId },
      };
    }),
    ...(automations ?? []).flatMap((automation): AgentRun[] => {
      const { trigger } = automation;
      if (automation.status !== "ACTIVE" || trigger.kind !== "clock" || trigger.nextRunAt === null)
        return [];
      const start = wallTime(new Date(trigger.nextRunAt));
      if (start < now || start < first * DAY_MINUTES || start >= (last + 1) * DAY_MINUTES)
        return [];
      return [
        {
          id: `automation:${automation.id}`,
          title: automation.name,
          start,
          end: start + 1,
          state: "planned",
          target: { kind: "automation", automationId: automation.id },
        },
      ];
    }),
  ];
}
