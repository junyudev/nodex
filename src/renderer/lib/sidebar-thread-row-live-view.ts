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
}

export interface SidebarThreadRowLiveView {
  /** The row item with its execution owner's location applied. */
  readonly item: CodexSidebarThreadItem;
  readonly running: boolean;
  /** No foreground Run, but delegated or background work is live or will resume the chat. */
  readonly background: boolean;
  /** Nothing runs, but the chat holds a Wait Nodex will wake it from. */
  readonly waiting: boolean;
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
  view: Omit<SidebarThreadRowLiveView, "status" | "readback" | "approvalPrompt" | "waiting"> & {
    readonly readback?: string | null;
    readonly approvalPrompt?: string | null;
  },
): SidebarThreadRowLiveView {
  const waiting =
    view.item.wait != null && !view.needsAttention && !view.running && !view.background;
  return {
    ...view,
    waiting,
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
  return withStatus({
    item: located,
    readback: runtime.readback,
    approvalPrompt: runtime.approvalPrompt,
    running: runtime.indicator === "running",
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
