import { z } from "zod";
import { AUTOMATION_FAILURE_CODES, type AutomationFailure } from "./automation-failure";

// Electron keeps only the message of an invoke rejection, adding its own prefix.
const marker = "\nNodexAutomationFailure=";
const schema = z.object({
  stage: z.enum(["admission", "preparation", "running"]),
  code: z.enum(AUTOMATION_FAILURE_CODES),
  params: z.record(z.string(), z.string()),
  detail: z.string().nullable(),
});

export const automationRunNowErrorMessage = (message: string, failure: AutomationFailure) =>
  message + marker + JSON.stringify(failure);

export function readAutomationRunNowFailure(error: unknown): AutomationFailure | null {
  const message = error instanceof Error ? error.message : String(error);
  const index = message.lastIndexOf(marker);
  if (index < 0) return null;
  try {
    return schema.safeParse(JSON.parse(message.slice(index + marker.length))).data ?? null;
  } catch {
    return null;
  }
}
