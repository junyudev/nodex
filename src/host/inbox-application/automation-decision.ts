import { createHash } from "node:crypto";
import { createUuidV7FromTimestamp } from "../../shared/uuid-v7";

/** The scheduled date is displayed in the user's local time zone. */
export const automationDecisionTitle = (
  name: string,
  scheduledFor: number,
  timeZone?: string,
): string => {
  const suffix = ` · ${new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(timeZone ? { timeZone } : {}),
  }).format(scheduledFor)}`;
  // Core's Inbox title bound counts Unicode scalar values, rather than UTF-16 units.
  const characters = Array.from(name);
  const available = 200 - Array.from(suffix).length;
  if (characters.length <= available) return `${name}${suffix}`;
  return `${characters.slice(0, available - 1).join("")}…${suffix}`;
};

/**
 * Every hold of one dispatch, including one on a reclaimed lease, captures the same message. The
 * hold's operation identity stays fresh per attempt: Core recognizes a replayed hold by its lease
 * and dispatch, and an identity derived from the dispatch would age out of Core's receipt window.
 */
export const automationDecisionCapture = (dispatchId: string) => {
  const id = (purpose: string) => {
    const bytes = createHash("sha256").update(`${purpose}:${dispatchId}`).digest();
    return createUuidV7FromTimestamp(bytes.readUIntBE(0, 6), bytes.readUInt32BE(6), bytes);
  };
  return { pageId: id("page"), documentId: id("document") };
};
