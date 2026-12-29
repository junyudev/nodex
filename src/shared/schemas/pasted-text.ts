import type { PastedTextInfo } from "@nodex/agent-runtime/pasted-text";
import { z } from "zod";

/** What a message says about text pasted into it; the text itself is a file beside the message. */
export const PastedTextInfoSchema = z.strictObject({
  preview: z.string().trim().min(1).max(200),
  characterCount: z.number().int().positive(),
}) satisfies z.ZodType<PastedTextInfo>;
