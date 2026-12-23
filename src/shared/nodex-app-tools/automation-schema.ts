import {
  AutomationClockTriggerInputSchema,
  AutomationEventTriggerSchema,
  AutomationScriptTriggerInputSchema,
} from "../schemas/automation";
import { AgentBackendBindingSchema } from "../schemas/agent-backend";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

const boundedText = (maxBytes: number) =>
  z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(maxBytes);
const id = boundedText(512);
const expectedRevision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const clockTrigger = AutomationClockTriggerInputSchema.extend({
  rrule: AutomationClockTriggerInputSchema.shape.rrule.describe(
    "RRULE, such as FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0.",
  ),
  timezone: AutomationClockTriggerInputSchema.shape.timezone.describe(
    "IANA timezone; omitted keeps the saved one, or uses yours.",
  ),
}).describe("Runs on a schedule.");
const eventFilter = AutomationEventTriggerSchema.shape.filter;
const eventTrigger = AutomationEventTriggerSchema.extend({
  filter: eventFilter.extend({
    sourceId: eventFilter.shape.sourceId
      .default(null)
      .describe("GitHub Source; null watches every Source."),
    repositories: eventFilter.shape.repositories
      .default([])
      .describe("owner/repo names; empty selects all."),
    events: eventFilter.shape.events.describe("Events to assess."),
    labels: eventFilter.shape.labels
      .default([])
      .describe("Labels that narrow events; empty applies none."),
    actorClass: eventFilter.shape.actorClass.default("any").describe("person ignores bots and CI."),
  }),
}).describe(
  "Assesses matching GitHub events against conditionText; needs kind cron, projectId, model and conditionText.",
);
const scriptTrigger = AutomationScriptTriggerInputSchema.extend({
  command: AutomationScriptTriggerInputSchema.shape.command.describe(
    "Shell command the Host runs unattended, e.g. scripts/new-issues.sh. It prints one JSON object per line with a string id and optional title, url and body, or any other text as one record; empty output means nothing new.",
  ),
  intervalMs: AutomationScriptTriggerInputSchema.shape.intervalMs.describe(
    "How often it runs, from 30000 to 86400000.",
  ),
  workingDirectory: AutomationScriptTriggerInputSchema.shape.workingDirectory.describe(
    "Absolute Project folder it runs in; omitted keeps the saved one or uses the first folder.",
  ),
}).describe(
  "Runs a script on an interval; each record it has not seen starts one run with that record as evidence. It runs with the Owner's authority, so set one only when the user asks.",
);
/** The trigger a cron Automation accepts; a heartbeat accepts a clock or a script. */
export const automationTriggerInputSchema = z.discriminatedUnion("kind", [
  clockTrigger,
  eventTrigger,
  scriptTrigger,
]);
const operationFields = {
  idempotencyKey: idempotencyKeySchema.optional(),
};
const definitionFields = {
  scope: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("space") }),
      z.strictObject({ kind: z.literal("project"), projectId: id }),
    ])
    .optional()
    .describe("Where it applies, apart from the execution Project."),
  mode: z
    .enum(["dry_run", "ask_first", "run"])
    .optional()
    .describe("Defaults to ask_first on create."),
  ownerMemberId: id.optional().describe("Member who authorizes it; defaults to the user."),
  conditionText: boundedText(16 * 1024)
    .optional()
    .describe("Condition that governs judgement; required with an event trigger."),
  runbookPageId: id
    .nullable()
    .optional()
    .describe("Page every run follows as standing instructions and may update; null removes it."),
  maintainedPageId: id
    .nullable()
    .optional()
    .describe(
      "Page every run reads first and brings up to date in place, instead of starting a new work Page. Use it for a brief, digest or status Page; null removes it.",
    ),
  backendBinding: AgentBackendBindingSchema.optional().describe(
    "Agent instance that runs it; omit to use yours on create or keep it on update. To change it, copy one from view.",
  ),
  name: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .meta({ maxLength: 256 }),
  prompt: boundedText(1024 * 1024).describe(
    "Self-contained task instructions; schedule and settings go in their own fields.",
  ),
  notificationPolicy: z
    .enum(["when_reported", "every_run"])
    .optional()
    .describe(
      "Notify when there is something to report (when_reported) or after every successful run (every_run).",
    ),
  ...operationFields,
};
const cronFields = {
  ...definitionFields,
  kind: z.literal("cron"),
  trigger: automationTriggerInputSchema.describe(
    "A clock schedule, matching GitHub events, or a script's new records.",
  ),
  projectId: id.nullable().describe("Project, or null for a projectless local run."),
  executionEnvironment: z.enum(["local", "worktree"]),
  model: boundedText(512).optional().describe("Omit for the Agent's default model."),
  reasoningEffort: boundedText(64).optional().describe("Omit when the model offers none."),
  serviceTier: boundedText(64).optional().describe("Omit when the model offers none."),
  cwds: z
    .array(boundedText(16 * 1024))
    .max(128)
    .optional()
    .describe("Absolute Project folders; omit for projectless runs."),
  localEnvironmentConfigPath: boundedText(16 * 1024)
    .optional()
    .describe("Environment configuration path for worktree setup."),
};
const heartbeatFields = {
  ...definitionFields,
  kind: z.literal("heartbeat"),
  trigger: z
    .discriminatedUnion("kind", [clockTrigger, scriptTrigger])
    .describe("A heartbeat continues its chat on a clock schedule or once per new script record."),
  targetSessionId: id.optional().describe("Omit for your own Session."),
};
const updateFields = {
  id,
  expectedRevision,
  status: z.enum(["ACTIVE", "PAUSED"]),
};

export const automationSchema = z
  .discriminatedUnion("operation", [
    z.strictObject({
      operation: z.literal("list"),
      query: boundedText(512).optional(),
      targetSessionId: id
        .optional()
        .describe(
          "List every heartbeat that continues this Session, active or paused, in one page.",
        ),
      cursor: z
        .string()

        .min(1)
        .max(2048)
        .optional(),
      limit: z.number().int().min(1).max(100).default(20),
    }),
    z.strictObject({ operation: z.literal("view"), id }),
    z.discriminatedUnion("kind", [
      z.strictObject({ operation: z.literal("create"), ...cronFields }),
      z.strictObject({ operation: z.literal("create"), ...heartbeatFields }),
    ]),
    z.discriminatedUnion("kind", [
      z.strictObject({ operation: z.literal("update"), ...cronFields, ...updateFields }),
      z.strictObject({ operation: z.literal("update"), ...heartbeatFields, ...updateFields }),
    ]),
    z.discriminatedUnion("kind", [
      z.strictObject({ operation: z.literal("suggested_create"), ...cronFields }),
      z.strictObject({ operation: z.literal("suggested_create"), ...heartbeatFields }),
    ]),
    z.discriminatedUnion("kind", [
      z.strictObject({ operation: z.literal("suggested_update"), ...cronFields, ...updateFields }),
      z.strictObject({
        operation: z.literal("suggested_update"),
        ...heartbeatFields,
        ...updateFields,
      }),
    ]),
    z.strictObject({ operation: z.literal("delete"), id, expectedRevision, ...operationFields }),
  ])
  .superRefine((input, context) => {
    const bytes = new TextEncoder();
    const byteBounds: Readonly<Record<string, number>> = {
      query: 512,
      id: 512,
      ownerMemberId: 512,
      conditionText: 16 * 1024,
      runbookPageId: 512,
      maintainedPageId: 512,
      targetSessionId: 512,
      projectId: 512,
      model: 512,
      reasoningEffort: 64,
      serviceTier: 64,
      prompt: 1024 * 1024,
      localEnvironmentConfigPath: 16 * 1024,
    };
    const check = (value: unknown, maximum: number, path: (string | number)[]) => {
      if (typeof value === "string" && bytes.encode(value).length > maximum)
        context.addIssue({
          code: "custom",
          path,
          message: `Text must not exceed ${maximum} UTF-8 bytes`,
        });
    };
    for (const [field, maximum] of Object.entries(byteBounds))
      check(Reflect.get(input, field), maximum, [field]);
    if ("trigger" in input) {
      const { trigger } = input;
      if (trigger.kind === "clock") {
        check(trigger.rrule, 16 * 1024, ["trigger", "rrule"]);
        check(trigger.timezone, 512, ["trigger", "timezone"]);
      } else if (trigger.kind === "script") {
        check(trigger.command, 8 * 1024, ["trigger", "command"]);
        check(trigger.workingDirectory, 16 * 1024, ["trigger", "workingDirectory"]);
      } else {
        const { filter } = trigger;
        check(filter.sourceId, 512, ["trigger", "filter", "sourceId"]);
        filter.repositories.forEach((repository, index) =>
          check(repository, 512, ["trigger", "filter", "repositories", index]),
        );
        filter.labels.forEach((label, index) =>
          check(label, 100, ["trigger", "filter", "labels", index]),
        );
      }
    }
    if ("scope" in input && input.scope?.kind === "project")
      check(input.scope.projectId, 512, ["scope", "projectId"]);
    if ("name" in input && Array.from(input.name).length > 256)
      context.addIssue({
        code: "custom",
        path: ["name"],
        message: "Name must not exceed 256 characters",
      });
    if ("cwds" in input)
      input.cwds?.forEach((cwd, index) => check(cwd, 16 * 1024, ["cwds", index]));
    if ("backendBinding" in input && input.backendBinding)
      for (const [field, value] of Object.entries(input.backendBinding))
        check(value, 512, ["backendBinding", field]);
  });

export type AutomationToolInput = z.infer<typeof automationSchema>;
export type AutomationProposal = Extract<
  AutomationToolInput,
  { operation: "suggested_create" | "suggested_update" }
>;

export const automationTool: Tool = {
  name: "automations_update",
  description:
    "List, view, create, update or delete Automations, or propose changes with suggested_create or suggested_update. Modes: dry_run records decisions, ask_first holds each one in the Inbox, run works unattended. Create with ask_first; choose run only when the user asked for unattended runs. Only an Automation's Owner may choose run, change its mode or edit one set to run; otherwise propose. heartbeat continues a Session on a clock or per new script record, and a Session may hold several; cron starts a new chat per run, on a clock, on matching GitHub events (with projectId, model and conditionText), or per new record a script prints (in a Project folder). Scripts run unattended on the Host. Apply one only when asked and in Full access. Otherwise propose it. View before update or delete and pass its revision as expectedRevision; update replaces the definition, so resend the viewed trigger without nextRunAt or nextCheckAt. Omitted optional fields keep their values.",
  inputSchema: toolInputSchema(automationSchema),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
};
