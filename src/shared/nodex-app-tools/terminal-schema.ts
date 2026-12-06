import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toolInputSchema } from "./tool-input-schema";

export const readSessionTerminalSchema = z.strictObject({
  terminalId: z
    .string()

    .min(1)
    .max(512)
    .optional(),
  maxChars: z
    .number()
    .int()
    .min(1)
    .max(64 * 1024)
    .default(16 * 1024),
});

export const readSessionTerminalTool: Tool = {
  name: "read_session_terminal",
  description:
    "Read a bounded buffer from a terminal attached to your Session. With several terminals, it returns candidates to choose from by terminalId.",
  inputSchema: toolInputSchema(readSessionTerminalSchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
