import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AgentSnoozedUntilSchema } from "../chat-snooze";
import { idempotencyKeySchema } from "./idempotency-key";
import {
  InboxSendInputSchema,
  MAX_INBOX_MESSAGE_BYTES,
  MAX_INBOX_PROMPT_BYTES,
} from "../schemas/inbox";
import { MAX_INBOX_BATCH_NAME_CHARS, MAX_INBOX_BATCH_PAGES } from "../inbox";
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
      .describe("A few words naming the problem. Follow-ups shows it as the message's headline."),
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
    "Leave the user a message about something outside your task: a finding, a follow-up or a decision for later. It waits in Follow-ups, which interrupts nobody and shows the title and first three body lines, so name the problem in the title and open with what you propose and why it matters; then give location, evidence, direction and what you did not verify, in Markdown, in the user's language. It starts no work. At most 5 per Run.",
  inputSchema: toolInputSchema(sendToInboxSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const id = z.string().min(1).max(512);
const prompt = z.string().min(1).max(MAX_INBOX_PROMPT_BYTES).regex(/\S/u);
const reply = z.string().min(1).max(MAX_INBOX_MESSAGE_BYTES).regex(/\S/u);
const episode = id.describe("Episode returned by inbox_read for this Turn.");

export const inboxReadSchema = z.strictObject({
  scope: id.describe("Inbox scope: all (default), library, or a Project ID.").default("all"),
  view: z
    .enum(["inbox", "follow_ups", "snoozed"])
    .default("inbox")
    .describe("follow_ups holds what Agents noticed, in batches."),
  limit: z.number().int().min(1).max(50).default(50),
  cursor: z
    .string()
    .min(1)
    .max(4096)
    .optional()
    .describe("Opaque nextCursor from the same scope and view."),
});

const batchName = z.string().min(1).max(MAX_INBOX_BATCH_NAME_CHARS).regex(/\S/u);

const inboxDecision = z.union([
  z.strictObject({
    type: z.literal("confirm"),
    proposalId: id,
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }),
  z.strictObject({
    type: z.literal("confirm"),
    episode,
    adviceId: id,
  }),
  z.strictObject({ type: z.literal("new_chat"), prompt, projectId: id.nullable().optional() }),
  z.strictObject({ type: z.enum(["send_to_chat", "fork_chat"]), sessionId: id, prompt }),
  z.strictObject({ type: z.enum(["todo", "done", "wake"]) }),
  z.strictObject({
    type: z.enum(["to_inbox", "to_follow_ups", "ungroup"]),
  }),
  z.strictObject({
    type: z.literal("batch"),
    batchId: id,
  }),
  z.strictObject({
    type: z.literal("new_batch"),
    name: batchName,
    withPageIds: z
      .array(id)
      .max(MAX_INBOX_BATCH_PAGES - 1)
      .default([])
      .describe("Other follow-ups to include."),
  }),
  z.strictObject({
    type: z.literal("start_batch"),
    prompt: prompt.optional(),
    projectId: id.nullable().optional(),
    sessionId: id.optional().describe("An existing chat to use."),
  }),
  z.strictObject({ type: z.literal("notes"), parentPageId: id.optional() }),
  z.strictObject({ type: z.literal("move"), projectId: id }),
  z.strictObject({
    type: z.literal("snooze"),
    until: AgentSnoozedUntilSchema.describe('"woken" is only for a Turn with a chat.'),
    episode: episode.optional().describe("Required for a Turn."),
  }),
  z.strictObject({ type: z.literal("reply"), body: reply, episode }),
  z.strictObject({ type: z.enum(["accept", "start", "settle"]), episode }),
]);

export const inboxDecideSchema = z.strictObject({
  decisions: z
    .array(z.strictObject({ pageId: id, decision: inboxDecision }))
    .min(1)
    .max(16)
    .describe("Inbox decisions in the order to apply them. Each item has its own result."),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export type InboxDecisionItem = z.output<typeof inboxDecideSchema>["decisions"][number];

export const inboxReadTool: Tool = {
  name: "inbox_read",
  description:
    "Read the person's Inbox, Follow-ups or Snoozed view to see messages, Turns, answers and Problems, with current proposals, Turn advice and batches.",
  inputSchema: toolInputSchema(inboxReadSchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

export const inboxDecideTool: Tool = {
  name: "inbox_decide",
  description:
    "Act on Inbox messages or Turns when the person asks. Read the Inbox first and use the returned proposal revision or Turn episode. Settle sets a reply or failed Turn aside with its chat until the chat asks again. For follow-ups, start_batch sends this message's whole batch to one chat, by default as the batch advises. Only take the decisions they asked for, and never accept work unless they told you to.",
  inputSchema: toolInputSchema(inboxDecideSchema),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
};
