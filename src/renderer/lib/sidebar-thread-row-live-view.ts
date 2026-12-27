import type { ThreadExecutionLocationView } from "../../shared/codex-thread-handoff";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import type { OutgoingMessagePhase } from "../features/conversation-launch/outgoing-message-owner";
import type { CodexSidebarThreadItem } from "../../shared/types";
import type { SessionLiveIndicator } from "./session-execution";
import {
  nativeThreadWaitsOnPerson,
  resolveSidebarRowStatus,
  type SidebarRowLiveStatus,
} from "./sidebar-status";

export interface SidebarThreadRowRuntimeFacts {
  readonly indicator: SessionLiveIndicator | null;
  /** A side chat of the chat is at work; see `sideChatWorkingSources`. */
  readonly sideChatWorking?: boolean;
  readonly location: ThreadExecutionLocationView | null;
  /** The active Run's opening statement, once the agent has made one. */
  readonly readback?: string | null;
  /** What the active Run asks the person to approve. */
  readonly approvalPrompt?: string | null;
  /** The active Run waits for its usage limit to reset; nothing runs until then. */
  readonly usageLimitWait?: { readonly until: string } | null;
}

export interface SidebarThreadRowLiveView {
  /** The row item with its execution owner's location applied. */
  readonly item: CodexSidebarThreadItem;
  /** What the chat's own Runtime work does; null at rest and for a native thread. */
  readonly indicator: SessionLiveIndicator | null;
  readonly running: boolean;
  /** No foreground Run, but delegated or background work is live or will resume the chat. */
  readonly background: boolean;
  /** Nothing runs, but the chat holds a Wait Nodex will wake it from, or waits out a usage limit. */
  readonly waiting: boolean;
  /** When a reply waiting for its usage limit continues; null when none waits. */
  readonly usageLimitWait: { readonly until: string } | null;
  /** A side chat of the chat is at work, whether or not the row's glyph can show it. */
  readonly sideChatWorking: boolean;
  readonly needsAttention: boolean;
  readonly needsApproval?: boolean;
  /** The live status the row shows; with none, the row may rest on a resting status. */
  readonly status: SidebarRowLiveStatus | null;
  /** What the agent said it would do in the Run it is working on. */
  readonly readback: string | null;
  /** What the Run it is working on asks the person to approve. */
  readonly approvalPrompt: string | null;
}

function withStatus(
  view: Omit<
    SidebarThreadRowLiveView,
    "status" | "readback" | "approvalPrompt" | "waiting" | "usageLimitWait"
  > & {
    readonly readback?: string | null;
    readonly approvalPrompt?: string | null;
    readonly usageLimitWait?: { readonly until: string } | null;
  },
): SidebarThreadRowLiveView {
  const usageLimitWait = view.needsAttention ? null : (view.usageLimitWait ?? null);
  const waiting =
    (view.item.wait != null || usageLimitWait !== null) &&
    !view.needsAttention &&
    !view.running &&
    !view.background;
  return {
    ...view,
    waiting,
    usageLimitWait,
    readback: view.readback ?? null,
    approvalPrompt: view.approvalPrompt ?? null,
    status: resolveSidebarRowStatus({ ...view, waiting, unread: view.item.unread }),
  };
}

/**
 * Native rows keep their Core thread status, waiting while it asks for approval or input. Runtime
 * rows read live status from Session activity (idle is absent) and their location from the
 * execution owner, never from a native thread.
 */
export function projectSidebarThreadRowLiveView(
  item: CodexSidebarThreadItem,
  runtime: SidebarThreadRowRuntimeFacts | null,
): SidebarThreadRowLiveView {
  if (!runtime)
    return withStatus({
      item,
      indicator: null,
      running: item.statusType === "active",
      background: false,
      sideChatWorking: false,
      ...(item.statusActiveFlags?.includes("waitingOnApproval") ? { needsApproval: true } : {}),
      needsAttention:
        item.needsAttention === true || nativeThreadWaitsOnPerson(item.statusActiveFlags),
    });
  const located = runtime.location
    ? {
        ...item,
        cwd: runtime.location.cwd,
        runLocation: runtime.location.managedWorktreePath
          ? ({
              kind: "local-worktree",
              path: runtime.location.managedWorktreePath,
              phase: "ready",
            } as const)
          : ({ kind: "local-checkout" } as const),
      }
    : item;
  // A reply waiting out a usage limit is live, but nothing runs: it reads as a Wait.
  const usageLimitWait = runtime.indicator === "running" ? (runtime.usageLimitWait ?? null) : null;
  return withStatus({
    item: located,
    indicator: runtime.indicator,
    readback: runtime.readback,
    approvalPrompt: runtime.approvalPrompt,
    usageLimitWait,
    running: runtime.indicator === "running" && usageLimitWait === null,
    background: runtime.indicator === "background",
    sideChatWorking: runtime.sideChatWorking === true,
    ...(runtime.indicator === "approval" ? { needsApproval: true } : {}),
    needsAttention:
      item.needsAttention === true ||
      runtime.indicator === "waiting" ||
      runtime.indicator === "approval",
  });
}

/**
 * A bound chat's first message, sent from this window, still awaits its Run while the Runtime has
 * it queued, or reports nothing yet before the launch has returned. Once the launch returned, no
 * activity means the chat is idle, even if this window never showed the reply.
 */
export function firstMessageAwaitsRun(
  phase: OutgoingMessagePhase | null,
  activity: Pick<AgentRuntimeSessionActivity, "status"> | null,
): boolean {
  if (phase === null) return false;
  if (activity === null) return phase !== "startingTurn";
  return activity.status === "queued";
}
