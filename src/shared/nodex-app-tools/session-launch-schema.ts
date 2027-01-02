import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { CODEX_REQUEST_EFFORTS } from "../agents/codex";
import { z } from "zod";
import { AgentRuntimeModeSchema } from "../schemas/agent-runtime-mode";
import { AgentWorktreeStartingStateSchema } from "../schemas/worktree-starting-state";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

export const createSessionSchema = z.strictObject({
  prompt: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(100_000),
  title: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .optional(),
  target: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("project"),
      projectId: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
      environment: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("local") }),
        z.strictObject({
          type: z.literal("worktree"),
          startingState: AgentWorktreeStartingStateSchema.optional(),
        }),
      ]),
    }),
    z.strictObject({
      type: z.literal("projectless"),
      directoryName: z
        .string()
        .regex(/\S/, "Must contain a non-whitespace character")
        .min(1)
        .max(128)
        .optional(),
    }),
  ]),
  model: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(256)
    .optional(),
  reasoningEffort: z.enum(CODEX_REQUEST_EFFORTS).optional(),
  runtimeMode: AgentRuntimeModeSchema.optional(),
  systemPrompt: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .describe(
      "Name or id of the person's or a Mod's system prompt to start with. Use one they ask for or whose name fits the work. An unknown name returns the list.",
    )
    .optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const createSessionTool: Tool = {
  name: "create_session",
  description:
    "Create and start a Agent Session. Choose a Project environment explicitly: normally worktree for Git repositories and local for other Projects; use projectless for work without a Project. Use onMissing create-branch only when the user explicitly requested that exact new branch name; otherwise a missing branch is an error. Omit model unless the user requested one. Returns a stable sessionId and started, pending, or unconfirmed launch state. Reuse idempotencyKey with identical arguments for retries; replay never starts a second Thread. ",
  inputSchema: toolInputSchema(createSessionSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};
