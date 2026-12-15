import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

export const reportWorkSchema = z.strictObject({
  pageId: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .optional(),
  outcome: z.enum(["ready", "blocked", "failed", "dropped"]),
  summary: z.string().regex(/\S/, "Summary is empty").min(1).max(4000),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const reportWorkTool: Tool = {
  name: "report_work",
  description:
    "Root Agent of a managed chat: report once when the Page's work is ready for review, blocked, failed or dropped, with a short Markdown summary and evidence. Omit pageId when the chat has one active work Page. ready moves In Progress to In Review and dropped cancels the Page; blocked and failed keep its Status. Delegated Agents report to their delegator instead.",
  inputSchema: toolInputSchema(reportWorkSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export const startWorkSchema = z.strictObject({
  pageId: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
  agent: z
    .strictObject({
      instanceId: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
      model: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
      effort: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(128)
        .nullable()
        .optional(),
    })
    .optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const startWorkTool: Tool = {
  name: "start_work",
  description:
    "Start a Page's work in a new managed chat, acting for the user. Start a Page not set to Start automatically only when the user asked. Uses the Page's Agent Assignee; agent assigns another one first. A Page with an active chat cannot start again.",
  inputSchema: toolInputSchema(startWorkSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export const handBackMessageSchema = z.strictObject({
  reason: z.string().regex(/\S/, "Reason is empty").min(1).max(2000),
});
export const handBackMessageTool: Tool = {
  name: "hand_back_message",
  description:
    "Root Agent of a managed chat: return the inbound message you are handling to the Inbox, with the reason, when this chat is the wrong destination, then stop working on it. At most two handbacks; answered questions cannot be returned.",
  inputSchema: toolInputSchema(handBackMessageSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export const followThreadSchema = z.strictObject({
  url: z.string().url().max(4096),
  role: z.enum(["own_pr", "context"]).optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const followThreadTool: Tool = {
  name: "follow_thread",
  description:
    "Managed chat only: follow a GitHub pull request or issue for this chat's active work Page. Use role own_pr right after you open the Page's pull request from a branch Nodex did not prepare, so its reviews and merge reach the Page and move its Status; the default role context only adds context. To wait for its CI, use wait_for. The repository must be enabled in Sources.",
  inputSchema: toolInputSchema(followThreadSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};

export const replyToOriginSchema = z.strictObject({
  pageId: z.string().regex(/\S/, "Page is required").min(1).max(512),
  body: z.string().regex(/\S/, "Reply is empty").min(1).max(16384),
});
export const replyToOriginTool: Tool = {
  name: "reply_to_origin",
  description:
    "Root Agent of the Page's active chat: send at most 100 words to the Page's original GitHub request, once when work starts and once when its result is ready or merged. Never send routine progress.",
  inputSchema: toolInputSchema(replyToOriginSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};
