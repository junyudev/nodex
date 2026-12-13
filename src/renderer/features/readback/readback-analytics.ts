import { recordProductEvent } from "../../lib/product-analytics";
import type { ReadbackCloseReason } from "./readback-store";

/** What became of a Readback: it appeared, the person stopped its Run, or it left, and how. */
export type ReadbackAction = "shown" | "stopped" | ReadbackCloseReason;

/** Where a Readback showed: one Workbench window, or Mini while it stands in for the chat. */
export type ReadbackSurface = "window" | "mini";

export const recordReadback = (surface: ReadbackSurface, action: ReadbackAction): void =>
  recordProductEvent({ name: "readback", properties: { surface, action } });
