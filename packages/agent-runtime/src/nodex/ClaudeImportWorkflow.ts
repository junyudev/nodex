import type { SessionMessage, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentWorkflow,
} from "@nodex/runtime-contracts";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parseClaudeWorkflowMeta } from "../orchestration-v2/Adapters/claudeWorkflowMeta.ts";
import {
  CLAUDE_WORKFLOW_TASK_TYPE,
  mergeClaudeWorkflowProgress,
  parseClaudeWorkflowRunHandles,
} from "../orchestration-v2/Adapters/claudeWorkflowProgress.ts";
import { field, text } from "../orchestration-v2/unknownField.ts";
import {
  claudeWorkflowRunKey,
  formatClaudeWorkflowReturn,
  readClaudeWorkflowReport,
} from "../orchestration-v2/claudeWorkflowReport.ts";
import {
  listContainedWorkflowFiles,
  readContainedWorkflowFile,
} from "../orchestration-v2/workflowFileRead.ts";

const AGENT_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
const MAX_WORKFLOW_SCRIPT_BYTES = 1024 * 1024;
const MAX_MEMBERS = 512;
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type SettledStatus = Extract<
  OrchestrationV2Subagent["status"],
  "completed" | "failed" | "cancelled" | "interrupted"
>;

export interface ImportedClaudeWorkflow {
  readonly nativeTaskId: string;
  readonly sessionDir: string;
  readonly workflow: OrchestrationV2SubagentWorkflow;
  readonly script: string;
  readonly result: string | null;
  readonly status: SettledStatus;
  readonly model: string | undefined;
  readonly startedAt: number | undefined;
  readonly completedAt: number | undefined;
}

function timestamp(value: unknown): number | undefined {
  if (typeof value === "string") value = Date.parse(value);
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
    ? value
    : undefined;
}

function terminalStatus(value: unknown): SettledStatus | undefined {
  switch (value) {
    case "completed":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "stopped":
    case "cancelled":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    default:
      return undefined;
  }
}

export type ClaudeImportMessage = Pick<SessionMessage, "type" | "uuid" | "message">;

/** Compaction hides earlier messages from the SDK but links to their logical ancestry. */
export function compactedClaudeWorkflowMessages(
  first: ClaudeImportMessage | undefined,
  raw: ReadonlyMap<string, SessionStoreEntry>,
): readonly ClaudeImportMessage[] {
  if (first === undefined) return [];
  const boundary = raw.get(first.uuid);
  if (boundary?.subtype !== "compact_boundary") return [];
  const visited = new Set([first.uuid]);
  const prefix: ClaudeImportMessage[] = [];
  let id = text(boundary.logicalParentUuid);
  while (id !== undefined && !visited.has(id)) {
    const record = raw.get(id);
    if (record === undefined || record.isSidechain === true) break;
    visited.add(id);
    const { type, message } = record;
    const blocks = field(message, "content");
    const acknowledgement = record.toolUseResult ?? record.tool_use_result;
    if (
      (type === "assistant" &&
        Array.isArray(blocks) &&
        blocks.some((block) => field(block, "name") === "Workflow")) ||
      (type === "user" &&
        (field(acknowledgement, "taskType") === CLAUDE_WORKFLOW_TASK_TYPE ||
          field(record.origin, "kind") === "task-notification")) ||
      (type === "system" && record.subtype === "task_notification")
    )
      prefix.push({ type, uuid: id, message });
    id = text(record.subtype === "compact_boundary" ? record.logicalParentUuid : record.parentUuid);
  }
  return prefix.reverse();
}

function notification(message: ClaudeImportMessage, record: SessionStoreEntry | undefined) {
  if (record?.type === "system" && record.subtype === "task_notification") {
    return {
      toolUseId: text(field(record, "tool_use_id")),
      taskId: text(field(record, "task_id")),
      status: terminalStatus(field(record, "status")),
      summary: text(field(record, "summary")),
    };
  }
  const content = field(message.message, "content");
  if (
    record?.type !== "user" ||
    field(field(record, "origin"), "kind") !== "task-notification" ||
    typeof content !== "string" ||
    !content.trimStart().startsWith("<task-notification>")
  )
    return;
  return {
    toolUseId: text(/<tool-use-id>([^<]+)<\/tool-use-id>/.exec(content)?.[1]),
    taskId: text(/<task-id>([^<]+)<\/task-id>/.exec(content)?.[1]),
    status: terminalStatus(text(/<status>([^<]+)<\/status>/.exec(content)?.[1])),
    summary: text(/<summary>([\s\S]*?)<\/summary>/.exec(content)?.[1]),
  };
}

type Notice = NonNullable<ReturnType<typeof notification>> & { readonly completedAt?: number };
type Launch = {
  readonly script: string | undefined;
  readonly startedAt: number | undefined;
  readonly toolUseId: string;
  readonly acknowledgedAt: number | undefined;
  readonly acknowledgement: unknown;
};

const readImportFile = Effect.fnUntraced(function* (input: {
  readonly path: string;
  readonly extension: string;
  readonly configDir: string;
  readonly sessionDir: string;
  readonly byteCap: number;
}) {
  return yield* readContainedWorkflowFile(input).pipe(
    Effect.map((file) => (file.truncated ? undefined : file.contents)),
    Effect.orElseSucceed(() => undefined),
  );
});

const readImportJson = Effect.fnUntraced(function* (input: Parameters<typeof readImportFile>[0]) {
  const contents = yield* readImportFile(input);
  return contents === undefined ? undefined : Option.getOrUndefined(decodeJson(contents));
});

const recoverRoster = Effect.fnUntraced(function* (input: {
  readonly configDir: string;
  readonly sessionDir: string;
  readonly transcriptDir: string;
}) {
  const { transcriptDir, ...scope } = input;
  const names = yield* listContainedWorkflowFiles({
    ...scope,
    path: transcriptDir,
    fileName: AGENT_FILE,
  }).pipe(Effect.orElseSucceed(() => []));
  return yield* Effect.forEach(names.slice(0, MAX_MEMBERS), (name, index) =>
    Effect.gen(function* () {
      const agentId = AGENT_FILE.exec(name)![1]!;
      const meta = yield* readImportJson({
        ...scope,
        path: NodePath.join(transcriptDir, `agent-${agentId}.meta.json`),
        extension: ".json",
        byteCap: 64 * 1024,
      });
      return {
        type: "workflow_agent",
        index,
        agentId,
        label: text(field(meta, "description"))?.slice(0, 200) ?? `Agent ${index + 1}`,
        phaseTitle: text(field(meta, "workflowPhase"))?.slice(0, 200),
        state: "start",
      };
    }),
  );
});

function renderStructuredResult(value: unknown): string | undefined {
  if (value == null) return;
  if (typeof value === "string") return value;
  const formatted = formatClaudeWorkflowReturn(value);
  return formatted === undefined ? undefined : ["```json", formatted.json, "```"].join("\n");
}

const readRun = Effect.fnUntraced(function* (input: {
  readonly configDir: string;
  readonly sessionDir: string;
  readonly launch: Launch;
  readonly notice: Notice | undefined;
}) {
  const { configDir, sessionDir, launch, notice } = input;
  const scope = { configDir, sessionDir };
  const handles = parseClaudeWorkflowRunHandles(launch.acknowledgement);
  const taskId = text(field(launch.acknowledgement, "taskId"));
  const runKey = claudeWorkflowRunKey(handles?.runId);
  const transcriptDir =
    runKey === undefined ? undefined : NodePath.join(sessionDir, "subagents", "workflows", runKey);
  const report =
    runKey === undefined || transcriptDir === undefined
      ? undefined
      : yield* readClaudeWorkflowReport({
          ...scope,
          handles: { runId: runKey, transcriptDir },
          taskId,
        });

  const scriptHint = text(field(report, "scriptPath")) ?? handles?.scriptPath;
  const scriptName = scriptHint === undefined ? undefined : NodePath.basename(scriptHint);
  const scriptPath =
    runKey !== undefined && scriptName?.endsWith(`-${runKey}.js`)
      ? NodePath.join(sessionDir, "workflows", "scripts", scriptName)
      : undefined;
  const reportScript = field(report, "script");
  const script =
    (typeof reportScript === "string" ? reportScript : undefined) ??
    launch.script ??
    (scriptPath === undefined
      ? undefined
      : yield* readImportFile({
          ...scope,
          path: scriptPath,
          extension: ".js",
          byteCap: MAX_WORKFLOW_SCRIPT_BYTES,
        })) ??
    "";
  const scriptSource = script.slice(0, MAX_WORKFLOW_SCRIPT_BYTES);
  const startedAt =
    timestamp(field(report, "startTime")) ?? launch.startedAt ?? launch.acknowledgedAt;
  const reportedFinishedAt = timestamp(field(report, "timestamp")) ?? notice?.completedAt;
  const completedAt =
    reportedFinishedAt === undefined ? undefined : Math.max(reportedFinishedAt, startedAt ?? 0);
  const progress = field(report, "workflowProgress");
  const workflowProgress =
    Array.isArray(progress) && progress.length > 0
      ? progress.slice(0, MAX_MEMBERS + 50)
      : transcriptDir === undefined
        ? []
        : yield* recoverRoster({ ...scope, transcriptDir });
  const meta = parseClaudeWorkflowMeta(scriptSource);
  const reportPhases = field(report, "phases");
  const plan = Array.isArray(reportPhases)
    ? reportPhases.slice(0, 50).flatMap((phase) => {
        const title = text(field(phase, "title"))?.slice(0, 200).trimEnd();
        const detail = text(field(phase, "detail"))?.slice(0, 500).trimEnd();
        return title ? [{ title, ...(detail ? { detail } : {}) }] : [];
      })
    : [];
  const name =
    text(field(report, "workflowName")) ?? text(field(launch.acknowledgement, "workflowName"));
  const workflow = mergeClaudeWorkflowProgress({
    previous: undefined,
    meta: meta?.plan !== undefined || plan.length === 0 ? meta : { ...meta, plan },
    name: name?.slice(0, 200).trimEnd(),
    settled: true,
    runHandles: {
      ...(runKey === undefined ? {} : { runId: runKey }),
      ...(transcriptDir === undefined ? {} : { transcriptDir }),
      ...(scriptPath === undefined ? {} : { scriptPath }),
    },
    message: {
      task_type: CLAUDE_WORKFLOW_TASK_TYPE,
      workflow_progress: workflowProgress,
      usage: {
        total_tokens: field(report, "totalTokens"),
        tool_uses: field(report, "totalToolCalls"),
        duration_ms: field(report, "durationMs"),
      },
    },
  })!;
  const summary =
    text(field(report, "summary")) ??
    notice?.summary ??
    renderStructuredResult(field(report, "result"));
  return {
    nativeTaskId: taskId ?? runKey ?? launch.toolUseId,
    sessionDir,
    workflow,
    script: scriptSource,
    result: summary?.slice(0, 128 * 1024) ?? null,
    status: terminalStatus(field(report, "status")) ?? notice?.status ?? "interrupted",
    model: text(field(report, "defaultModel")),
    startedAt,
    completedAt,
  } satisfies ImportedClaudeWorkflow;
});

/** Join launches on the selected ancestry with their successful acknowledgements. */
export const readClaudeImportWorkflows = Effect.fnUntraced(function* (input: {
  readonly messages: readonly ClaudeImportMessage[];
  readonly raw: ReadonlyMap<string, SessionStoreEntry>;
  readonly configDir: string;
  readonly sessionDir: string;
}) {
  const calls = new Map<string, Pick<Launch, "script" | "startedAt">>();
  const launches = new Map<string, Launch>();
  const notices = new Map<string, Notice>();
  const taskTools = new Map<string, string>();
  const noticeIds = new Set<string>();
  for (const message of input.messages) {
    const record = input.raw.get(message.uuid);
    const at = timestamp(record?.timestamp);
    const notice = notification(message, record);
    if (notice !== undefined) {
      const toolUseId =
        notice.toolUseId ??
        (notice.taskId === undefined ? undefined : taskTools.get(notice.taskId));
      if (toolUseId === undefined) continue;
      const launch = launches.get(toolUseId);
      const taskId = text(field(launch?.acknowledgement, "taskId"));
      if (
        launch !== undefined &&
        (taskId === undefined || notice.taskId === undefined || notice.taskId === taskId)
      ) {
        notices.set(toolUseId, { ...notice, ...(at === undefined ? {} : { completedAt: at }) });
        noticeIds.add(message.uuid);
      }
      continue;
    }
    const blocks = field(message.message, "content");
    if (!Array.isArray(blocks)) continue;
    if (message.type === "assistant") {
      for (const block of blocks) {
        if (field(block, "type") !== "tool_use" || field(block, "name") !== "Workflow") continue;
        const id = text(field(block, "id"));
        const script = field(field(block, "input"), "script");
        if (id !== undefined)
          calls.set(id, { script: typeof script === "string" ? script : undefined, startedAt: at });
      }
      continue;
    }
    const acknowledgement = record?.toolUseResult ?? field(record, "tool_use_result");
    if (message.type !== "user" || field(acknowledgement, "taskType") !== CLAUDE_WORKFLOW_TASK_TYPE)
      continue;
    const results = blocks.filter((block) => field(block, "type") === "tool_result");
    if (results.length !== 1 || field(results[0], "is_error") === true) continue;
    const toolUseId = text(field(results[0], "tool_use_id"));
    if (toolUseId === undefined) continue;
    const launch = calls.get(toolUseId);
    if (launch === undefined) continue;
    launches.set(toolUseId, { ...launch, toolUseId, acknowledgement, acknowledgedAt: at });
    const taskId = text(field(acknowledgement, "taskId"));
    if (taskId !== undefined) taskTools.set(taskId, toolUseId);
  }

  const workflows = new Map<string, ImportedClaudeWorkflow>();
  for (const [toolUseId, launch] of launches) {
    workflows.set(
      toolUseId,
      yield* readRun({
        configDir: input.configDir,
        sessionDir: input.sessionDir,
        launch,
        notice: notices.get(toolUseId),
      }),
    );
  }
  return { workflows, noticeIds };
});
