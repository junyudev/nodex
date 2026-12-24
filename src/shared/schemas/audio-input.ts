import { z } from "zod";

/** Audio a model hears itself, and how the recording behind a dictation is told apart from a file. */
export const AudioInputSchema = z.strictObject({
  dictation: z.strictObject({ durationMs: z.number().int().nonnegative() }).optional(),
});
export type AudioInput = z.infer<typeof AudioInputSchema>;
