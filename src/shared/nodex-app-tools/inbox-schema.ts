import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { MAX_INBOX_MESSAGE_BYTES, InboxSendInputSchema } from "../schemas/inbox";
import { toolInputSchema } from "./tool-input-schema";

export const sendToInboxSchema = z
  .strictObject({
    body: z
      .string()
      .regex(/\S/, "Message is empty")
      .min(1)
      .max(MAX_INBOX_MESSAGE_BYTES)
      .describe("Markdown body."),
    title: z
      .string()
      .regex(/\S/, "Must contain a non-whitespace character")
      .min(1)
      .max(200)
      .describe("A few words naming the problem. The Inbox shows it as the message's headline."),
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .superRefine((input, context) => {
    const body = InboxSendInputSchema.shape.body.safeParse(input.body);
    if (body.success) return;
    for (const issue of body.error.issues)
      context.addIssue({ code: "custom", path: ["body", ...issue.path], message: issue.message });
  });

export const sendToInboxTool: Tool = {
  name: "send_to_inbox",
  description:
    "Leave the user an Inbox message about something outside your task: a finding, a follow-up or a decision for later. The Inbox shows the title and first three body lines, so name the problem in the title and open with what you propose and why it matters; then give location, evidence, direction and what you did not verify, in Markdown, in the user's language. It starts no work. At most 5 per Run.",
  inputSchema: toolInputSchema(sendToInboxSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
