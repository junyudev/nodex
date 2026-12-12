import type { Turn } from "@nodex/codex-app-server-protocol/v2";
import type { CodexHeartbeatDecision } from "./codex-turn-notification";
import type { AutomationNotificationPolicy } from "./types";

/** Only a completed Turn can report. Operational failures reach the Owner through its Problem. */
export const automationNotificationDecision = (
  policy: AutomationNotificationPolicy | null | undefined,
  status: Turn["status"],
  reported = false,
): CodexHeartbeatDecision | null => {
  if (!policy || status === "inProgress") return null;
  if (status !== "completed") return "DONT_NOTIFY";
  return policy === "every_run" || reported ? "NOTIFY" : "DONT_NOTIFY";
};
