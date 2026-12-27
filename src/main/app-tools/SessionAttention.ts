import type { components } from "@nodex/core-protocol";
import type { ThreadActiveFlag } from "@nodex/codex-app-server-protocol/v2";
import { chatSnoozeFromCore, snoozedUntilForAgent } from "../../shared/chat-snooze";
import {
  chatContinues,
  resolveChatAttentionLane,
  type ChatAttentionLane,
} from "../../shared/chat-attention-lane";
import type { SessionActivity } from "../agent-runtime/AgentRuntimeSessionActivity";

type CoreSession = components["schemas"]["ProjectWorkspaceSessionSummary"];
type MemberRequests = components["schemas"]["AgentSessionMemberRequests"];

export interface SessionAttention {
  readonly lane: ChatAttentionLane | null;
  readonly waitingOn: "approval" | "input" | null;
  readonly working: "foreground" | "background" | null;
  /**
   * A Wait Nodex will wake the chat from, or a usage limit its reply waits out and then
   * continues after: it is in progress while nothing runs.
   */
  readonly waitingFor: {
    readonly condition: NonNullable<CoreSession["wait"]>["condition"] | "usage_limit";
    readonly label: string;
    readonly until: string;
  } | null;
  readonly unread: boolean;
  readonly pinned: boolean;
  readonly attentionAt: number;
  /** An ISO instant, or `woken` while the chat stays away until its Member wakes it. */
  readonly snoozedUntil: string | null;
  readonly snoozedAt: number | null;
  readonly wokeAt: number | null;
  readonly settledAt: string | null;
}

type Status = {
  readonly status_type: string;
  readonly active_flags: readonly ThreadActiveFlag[];
};

/** Root execution facts and the Member's Core state describe the same chat, including child reads. */
export function projectSessionAttention(
  session: CoreSession,
  memberRequests: MemberRequests | undefined,
  status: Status | undefined,
  observed: SessionActivity | undefined,
  now: number,
): SessionAttention {
  const runtime = observed?.threadId === session.execution_ref?.thread_id ? observed : undefined;
  const flags = runtime?.activeFlags ?? status?.active_flags ?? [];
  const mayAnswer = (kind: "approval" | "question") =>
    memberRequests?.personal === true ||
    memberRequests?.pending.some(
      (request) =>
        request.kind === kind &&
        (!session.execution_ref || runtime?.pendingRequestIds?.includes(request.id)),
    ) === true;
  const waitingOn = session.archived
    ? null
    : flags.includes("waitingOnApproval") && mayAnswer("approval")
      ? "approval"
      : flags.includes("waitingOnUserInput") && mayAnswer("question")
        ? "input"
        : null;
  const usageLimitWait = runtime?.status === "running" ? runtime.usageLimitWait : undefined;
  const working =
    session.archived || waitingOn !== null || usageLimitWait !== undefined
      ? null
      : runtime?.status === "background"
        ? "background"
        : runtime?.status === "running" ||
            (!runtime && status?.status_type === "active" && flags.length === 0)
          ? "foreground"
          : null;
  const waitingFor =
    session.archived || waitingOn !== null || working !== null
      ? null
      : usageLimitWait !== undefined
        ? {
            condition: "usage_limit" as const,
            label: "usage limit reset",
            until: usageLimitWait.until,
          }
        : session.wait
          ? {
              condition: session.wait.condition,
              label: session.wait.label,
              until: new Date(session.wait.deadline_at_ms).toISOString(),
            }
          : null;
  const attention = {
    waitingOn,
    working,
    waitingFor,
    unread: session.unread,
    pinned: session.pinned,
    attentionAt: session.attention_at,
    snoozedUntil: snoozedUntilForAgent(session.snooze),
    snoozedAt: session.snooze?.set_at ?? null,
    wokeAt: session.woke_at ?? null,
  } satisfies Omit<SessionAttention, "lane" | "settledAt">;
  const settledAt = session.settled_at ?? null;
  return {
    ...attention,
    settledAt: settledAt === null ? null : new Date(settledAt).toISOString(),
    lane: session.archived
      ? null
      : resolveChatAttentionLane(
          {
            ...attention,
            snooze: chatSnoozeFromCore(session.snooze),
            settledAt,
            stopped: waitingOn !== null,
            // Native chats report only foreground work; Runtime chats and Waits share one rule.
            working: working !== null || chatContinues(runtime?.status, session.wait != null),
          },
          now,
        ),
  };
}
