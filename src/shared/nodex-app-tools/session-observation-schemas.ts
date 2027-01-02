import { CHAT_ATTENTION_LANES } from "../chat-attention-lane";
import { sessionExecutionSchema } from "./session-execution-target";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { SESSION_HISTORY_CURSOR_MAX_CHARS } from "./session-history";
import { sessionWaitLimits } from "@nodex/app-tools-mcp/manifest";

import { sessionScopeSchema } from "./session-scope";
import { toolInputSchema } from "./tool-input-schema";

const listArchivedSchema = z
  .strictObject({
    scope: sessionScopeSchema,
    cursor: z
      .string()

      .min(1)
      .max(4096)
      .optional(),
    limit: z.number().int().min(1).default(20),
    includeSubagents: z.boolean().default(true),
    projectId: z
      .string()
      .regex(/\S/, "Must contain a non-whitespace character")
      .min(1)
      .max(512)
      .optional(),
    query: z
      .string()
      .regex(/\S/, "Must contain a non-whitespace character")
      .min(1)
      .max(200)
      .optional(),
    statuses: z
      .array(
        z.enum([
          "idle",
          "active",
          "notLoaded",
          "systemError",
          "queued",
          "preparing",
          "starting",
          "running",
          "waiting",
          "completed",
          "failed",
          "interrupted",
          "cancelled",
          "rolled_back",
        ]),
      )
      .max(10)
      .optional(),
  })
  .refine((input) => input.scope !== "profile" || input.projectId === undefined, {
    message: "Choose a Project or Profile scope, not both",
    path: ["projectId"],
  });

const listSchema = listArchivedSchema.safeExtend({
  lanes: z.array(z.enum(CHAT_ATTENTION_LANES)).max(CHAT_ATTENTION_LANES.length).optional(),
  order: z.enum(["recency", "attention"]).default("recency"),
});

const waitSchema = z
  .strictObject({
    targets: z
      .array(
        z.strictObject({
          sessionId: z
            .string()
            .regex(/\S/, "Must contain a non-whitespace character")
            .min(1)
            .max(512),
          execution: sessionExecutionSchema.optional(),
          runId: z
            .string()
            .regex(/\S/, "Must contain a non-whitespace character")
            .min(1)
            .max(512)
            .optional(),
          afterCursor: z
            .string()

            .min(1)
            .max(4096)
            .optional(),
        }),
      )
      .min(1)
      .max(8)
      .describe("Each Session and execution.threadId pair must be unique"),
    timeoutMs: z
      .number()
      .int()
      .min(0)
      .max(sessionWaitLimits(1).maximumMs)
      .describe(
        "One target: default 600000, max 3600000 ms. Multiple targets: default/max 120000 ms.",
      )
      .optional(),
  })
  .superRefine((input, context) => {
    const identities = input.targets.map((target) =>
      JSON.stringify([target.sessionId, target.execution?.threadId ?? null]),
    );
    if (new Set(identities).size !== identities.length)
      context.addIssue({
        code: "custom",
        path: ["targets"],
        message: "Session targets must be unique",
      });
    if (
      input.timeoutMs !== undefined &&
      input.timeoutMs > sessionWaitLimits(input.targets.length).maximumMs
    )
      context.addIssue({
        code: "custom",
        path: ["timeoutMs"],
        message: "Multiple Session waits support at most 120000 ms.",
      });
  })
  .transform((input) => ({
    ...input,
    timeoutMs: input.timeoutMs ?? sessionWaitLimits(input.targets.length).defaultMs,
  }));

export const sessionObservationSchemas = {
  wait_sessions: waitSchema,
  list_sessions: listSchema,
  list_archived_sessions: listArchivedSchema,
  read_session: z
    .strictObject({
      execution: sessionExecutionSchema.optional(),
      runId: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(512)
        .optional(),
      itemId: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(4096)
        .optional(),
      sourceThreadId: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(4096)
        .optional(),
      textOffset: z.number().int().min(0).optional(),
      sessionId: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(512)
        .optional(),
      cursor: z
        .string()

        .min(1)
        .max(SESSION_HISTORY_CURSOR_MAX_CHARS)
        .optional(),
      view: z.enum(["messages", "activity"]).optional(),
      order: z.enum(["newest_first", "oldest_first"]).optional(),
      runLimit: z.number().int().min(1).default(10),
      runCursor: z
        .string()

        .min(1)
        .max(4096)
        .optional(),
      limit: z.number().int().min(1).default(20),
      maxCharsPerItem: z.number().int().min(1).default(2000),
    })
    .superRefine((input, context) => {
      if (
        input.cursor !== undefined &&
        (input.itemId !== undefined ||
          input.runId !== undefined ||
          input.sourceThreadId !== undefined ||
          input.textOffset !== undefined)
      )
        context.addIssue({ code: "custom", message: "Use a cursor or an item address, not both" });
      if (
        input.itemId === undefined &&
        (input.runId !== undefined ||
          input.sourceThreadId !== undefined ||
          input.textOffset !== undefined)
      )
        context.addIssue({
          code: "custom",
          message: "runId, sourceThreadId and textOffset require itemId",
        });
    }),
};

export const sessionObservationToolCatalog: readonly Tool[] = [
  {
    name: "wait_sessions",
    description:
      "Wait until any of up to eight Sessions finishes, becomes unavailable or needs its person (a question, secret or approval). One target waits up to an hour, ten minutes by default; several wait at most two minutes. timeoutMs 0 returns a snapshot. Pass each returned cursor as afterCursor to skip unchanged updates. Answer questions with session_question; approvals need the user.",
    inputSchema: toolInputSchema(waitSchema),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_sessions",
    description:
      'List chats, most recent first. scope "profile" covers every Project and projectId one; includeSubagents false keeps chat roots. Each row has the Member\'s attention: lane, waitingOn, working and unread. For what needs the person: {scope:"profile", lanes:["active","working","snoozed"], order:"attention"}. Filter by query or status; page until nextCursor is null.',
    inputSchema: toolInputSchema(listSchema),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_archived_sessions",
    description:
      'List archived chats, most recent first. scope "profile" covers every Project and projectId one; includeSubagents false keeps chat roots. Filter by query or status; page until nextCursor is null.',
    inputSchema: toolInputSchema(listArchivedSchema),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "read_session",
    description:
      "Read a Session without opening or resuming it; omit sessionId for your own. view messages returns messages and plans; activity returns typed JSON with tools and file changes. newest_first pages older items; oldest_first reads forward and its tailCursor resumes later appends. Keep page and content cursors separate. Use itemId to read a search hit; execution.threadId selects a child execution. A claude-code: id from search is a chat held outside Nodex: it can only be read.",
    inputSchema: toolInputSchema(sessionObservationSchemas.read_session),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

/** Quantity budgets normalize after shape validation; they never add hidden input constraints. */
export const normalizeSessionObservationArguments = <T extends Record<string, unknown>>(
  input: T,
): T => ({
  ...input,
  ...Object.fromEntries(
    Object.entries({ limit: 50, runLimit: 50, maxCharsPerItem: 8000 }).flatMap(([field, maximum]) =>
      typeof input[field] === "number" ? [[field, Math.min(input[field], maximum)]] : [],
    ),
  ),
});
