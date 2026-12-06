import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { sessionExecutionSchema } from "./session-execution-target";
import { toolInputSchema } from "./tool-input-schema";

export const sessionQuestionSchema = z
  .strictObject({
    action: z.enum(["list", "read", "respond"]),
    sessionId: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
    execution: sessionExecutionSchema.optional(),
    requestId: z
      .string()
      .regex(/\S/, "Must contain a non-whitespace character")
      .min(1)
      .max(512)
      .optional(),
    answers: z
      .record(z.string().min(1).max(512), z.union([z.string(), z.array(z.string())]))
      .optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .superRefine((input, context) => {
    if (input.action !== "list" && input.requestId === undefined)
      context.addIssue({
        code: "custom",
        path: ["requestId"],
        message: "This action needs requestId",
      });
    if (input.action === "respond" && input.answers === undefined)
      context.addIssue({ code: "custom", path: ["answers"], message: "This action needs answers" });
  });

export const sessionQuestionTool: Tool = {
  name: "session_question",
  description:
    "Pending questions in a Session or a child execution: list, read, or respond as the user would in the question panel. Answer only when the user's instructions decide it; otherwise ask the user. Cannot approve permission requests.",
  inputSchema: toolInputSchema(sessionQuestionSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};
