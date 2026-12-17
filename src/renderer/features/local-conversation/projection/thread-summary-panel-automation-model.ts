import type { Automation } from "@/lib/types";
import { formatAutomationNextRunLabel } from "@/lib/automation-display";
import { formatAutomationScheduleLabel } from "@/features/automations/automation-model";
import type { ThreadSummaryPanelAutomationRow } from "../thread-stage-types";

/** A chat with no heartbeats, shared so an empty summary keeps one identity. */
export const NO_HEARTBEATS: readonly ThreadSummaryPanelAutomationRow[] = [];

interface BuildThreadSummaryPanelHeartbeatRowsInput {
  automations: readonly Automation[];
  sessionId: string | null;
  /** The reader, who may pause or resume any heartbeat except another Member's set to Run. */
  memberId: string | null;
  now?: Date;
}

/**
 * Every heartbeat that continues this chat, such as a morning plan and an evening review, in the
 * order they were added. The order stays put as heartbeats beat, pause and resume, so a row never
 * moves under the pointer.
 */
export function buildThreadSummaryPanelHeartbeatRows({
  automations,
  sessionId,
  memberId,
  now = new Date(),
}: BuildThreadSummaryPanelHeartbeatRowsInput): ThreadSummaryPanelAutomationRow[] {
  if (!sessionId) return [];
  return automations
    .filter(
      (automation) =>
        automation.kind === "heartbeat" &&
        automation.status !== "DELETED" &&
        automation.targetSessionId === sessionId,
    )
    .toSorted((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    .map((automation) => {
      // A heartbeat continues its chat on a clock, or once per new record its script reports.
      const { trigger } = automation;
      const paused = automation.status === "PAUSED";
      return {
        id: automation.id,
        name: automation.name,
        scheduleSummary: formatAutomationScheduleLabel(automation),
        nextRunLabel:
          trigger.kind === "clock" && trigger.nextRunAt !== null && !paused
            ? formatAutomationNextRunLabel(trigger.nextRunAt, now)
            : null,
        paused,
        canChangeStatus: automation.mode !== "run" || automation.ownerMemberId === memberId,
      };
    });
}
