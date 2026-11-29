// @effect-diagnostics nodeBuiltinImport:off -- derive the report path before the contained read
import * as NodePath from "node:path";
import type {
  OrchestrationV2WorkflowRun,
  OrchestrationV2WorkflowRunHandles,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { field } from "./unknownField.ts";
import { readContainedWorkflowFile } from "./workflowFileRead.ts";

const REPORT_BYTES = 4 * 1024 * 1024;
const RETURN_BYTES = 64 * 1024;
const RUN_ID = /^wf_[A-Za-z0-9_-]{1,128}$/;
const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export function claudeWorkflowRunKey(runId: string | undefined): string | undefined {
  return runId !== undefined && RUN_ID.test(runId) ? runId : undefined;
}

interface ReportLocation {
  readonly configDir: string;
  readonly sessionDir?: string;
  readonly nativeSessionId?: string;
}

/** Locate a report inside the account's own project/session layout. */
function reportPath(handles: OrchestrationV2WorkflowRunHandles, location: ReportLocation) {
  const runId = claudeWorkflowRunKey(handles.runId);
  if (runId === undefined) return;

  const transcript = handles.transcriptDir;
  if (transcript === undefined || !NodePath.isAbsolute(transcript)) return;
  const sessionDir = NodePath.resolve(transcript, "../../..");
  if (
    NodePath.resolve(transcript) !== NodePath.join(sessionDir, "subagents", "workflows", runId) ||
    (location.sessionDir !== undefined && sessionDir !== location.sessionDir) ||
    (location.nativeSessionId !== undefined &&
      NodePath.basename(sessionDir) !== location.nativeSessionId) ||
    NodePath.relative(NodePath.join(location.configDir, "projects"), sessionDir).split(NodePath.sep)
      .length !== 2
  )
    return;
  return { runId, sessionDir, path: NodePath.join(sessionDir, "workflows", runId + ".json") };
}

export const readClaudeWorkflowReport = Effect.fnUntraced(function* (
  input: ReportLocation & {
    readonly handles: OrchestrationV2WorkflowRunHandles;
    readonly taskId: string | undefined;
  },
) {
  const location = reportPath(input.handles, input);
  if (location === undefined) return;
  const file = yield* readContainedWorkflowFile({
    path: location.path,
    configDir: input.configDir,
    sessionDir: location.sessionDir,
    extension: ".json",
    byteCap: REPORT_BYTES,
  }).pipe(Effect.option);
  if (Option.isNone(file) || file.value.truncated) return;
  const report = Option.getOrUndefined(decodeReport(file.value.contents));
  if (
    field(report, "runId") !== location.runId ||
    (input.taskId !== undefined && field(report, "taskId") !== input.taskId)
  )
    return;
  return report;
});

/** Yield the two-space JSON representation incrementally. Indent space alone bounds depth before the cap. */
function* prettyJson(value: unknown, depth = 0): Generator<string> {
  if (value === null || typeof value !== "object") {
    yield JSON.stringify(value);
    return;
  }
  const array = Array.isArray(value);
  const indent = "  ".repeat(depth);
  yield array ? "[" : "{";
  const object = value as Record<string, unknown>;
  const keys = array ? value.keys() : Object.keys(object);
  let first = true;
  for (const key of keys) {
    yield first ? "\n" : ",\n";
    first = false;
    yield indent + "  ";
    if (!array) {
      yield JSON.stringify(key);
      yield ": ";
    }
    yield* prettyJson(object[key], depth + 1);
  }
  if (!first) yield "\n" + indent;
  yield array ? "]" : "}";
}

export function formatClaudeWorkflowReturn(value: unknown): OrchestrationV2WorkflowRun["returned"] {
  if (value === undefined) return;
  const chunks: string[] = [];
  let bytes = 0;
  for (const chunk of prettyJson(value)) {
    const remaining = RETURN_BYTES - bytes;
    const size = Buffer.byteLength(chunk, "utf8");
    if (size > remaining) {
      const prefix = Buffer.from(chunk.slice(0, remaining), "utf8").subarray(0, remaining);
      chunks.push(new TextDecoder("utf-8", { ignoreBOM: true }).decode(prefix, { stream: true }));
      return { json: chunks.join(""), truncated: true };
    }
    chunks.push(chunk);
    bytes += size;
  }
  return { json: chunks.join(""), truncated: false };
}

export function claudeWorkflowReportDetails(
  report: unknown,
): Pick<OrchestrationV2WorkflowRun, "returned" | "logs"> {
  const returned = formatClaudeWorkflowReturn(field(report, "result"));
  const lines = field(report, "logs");
  const logs = Array.isArray(lines)
    ? lines
        .slice(0, 100)
        .flatMap((line) =>
          typeof line === "string" ? [Array.from(line.slice(0, 1000)).slice(0, 500).join("")] : [],
        )
    : undefined;
  return {
    ...(returned === undefined ? {} : { returned }),
    ...(logs === undefined ? {} : { logs }),
  };
}
