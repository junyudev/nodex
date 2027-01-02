import { z } from "zod";

/** Short writing by the person's writing model, for Mods. */
export const WRITE_TEXT_LIMITS = { prompt: 200_000, text: 100_000, timeoutMs: 75_000 } as const;

export const writeTextSchema = z.strictObject({
  prompt: z
    .string()
    .max(WRITE_TEXT_LIMITS.prompt)
    .refine((prompt) => prompt.trim() !== "", "Say what to write."),
});
