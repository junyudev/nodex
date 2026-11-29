// @effect-diagnostics nodeBuiltinImport:off -- derive the member file path for the contained reader
import * as NodePath from "node:path";

import { OrchestrationWorkflowFileError } from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { field, text } from "./unknownField.ts";
import { readContainedWorkflowFile, type WorkflowFileCursor } from "./workflowFileRead.ts";

const READ_BYTES = 1024 * 1024;
const MEMBER_SETTLED_BATCHES = 4;
const COORDINATOR_SETTLED_BATCHES = 8;
const MAX_PROJECTED_BYTES = 4 * READ_BYTES;
const MAX_PROJECTED_BLOCKS = 2_048;
const MAX_STRUCTURED_ANSWER_BYTES = 32 * 1024;
const TASK_FRAME_OPENER = "[Workflow harness — computed task] ";
const TASK_FRAME_MARKER = "The computed task text follows:\n";
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const formatJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** Lets replay tests suspend a frame at the same I/O boundary as a live transcript. */
export const WorkflowAgentTranscriptReadObserver = Context.Reference<Effect.Effect<void>>(
  "nodex/orchestration/WorkflowAgentTranscriptReadObserver",
  { defaultValue: () => Effect.void },
);

export const initialWorkflowAgentTranscriptCursor: WorkflowFileCursor = {
  offset: 0,
  identity: null,
  skippingLine: false,
};

type WorkflowBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly text: string }
  | { readonly type: "structured_answer"; readonly id: string; readonly text: string }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly output: unknown;
      readonly structuredOutput: unknown;
      readonly failed: boolean;
    };

export interface WorkflowTranscriptLine {
  readonly uuid: string;
  readonly offset: number;
  readonly bytes: number;
  readonly timestamp: string | undefined;
  readonly role: "assistant" | "user";
  readonly blocks: ReadonlyArray<WorkflowBlock>;
  readonly isAnswer: boolean;
  readonly effort: string | undefined;
  readonly speed: string | undefined;
}

function body(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** Remove only the harness frame and the two spaces it adds to every task line. */
export function unwrapWorkflowMemberPrompt(prompt: string): string {
  if (!prompt.startsWith(TASK_FRAME_OPENER)) return prompt;
  const marker = prompt.indexOf(TASK_FRAME_MARKER, TASK_FRAME_OPENER.length);
  if (marker === -1) return prompt;
  const lines = prompt.slice(marker + TASK_FRAME_MARKER.length).split("\n");
  if (!lines.every((line) => line.startsWith("  "))) return prompt;
  return lines.map((line) => line.slice(2)).join("\n");
}

function formatStructuredAnswer(input: unknown): string {
  const json =
    Option.getOrUndefined(formatJson(input)) ?? '"Structured answer could not be displayed."';
  const bytes = Buffer.from(json, "utf8");
  if (bytes.length <= MAX_STRUCTURED_ANSWER_BYTES) return `\`\`\`json\n${json}\n\`\`\``;
  const prefix = bytes
    .subarray(0, MAX_STRUCTURED_ANSWER_BYTES)
    .toString("utf8")
    .replace(/\uFFFD$/u, "");
  return `\`\`\`json\n${prefix}\n\`\`\`\n\n… answer truncated`;
}

function parseBlock(
  block: unknown,
  role: WorkflowTranscriptLine["role"],
  structuredOutput: unknown,
): WorkflowBlock | undefined {
  const type = field(block, "type");
  switch (type) {
    case "text":
    case "thinking": {
      const value = body(field(block, type));
      return value === undefined ? undefined : { type, text: value };
    }
    case "tool_use": {
      const id = text(field(block, "id"));
      const name = text(field(block, "name"));
      if (id === undefined || name === undefined) return undefined;
      const input = field(block, "input");
      if (role === "assistant" && name === "StructuredOutput" && input !== undefined)
        return { type: "structured_answer", id, text: formatStructuredAnswer(input) };
      return { type, id, name, input };
    }
    case "tool_result": {
      const id = text(field(block, "tool_use_id"));
      return id === undefined
        ? undefined
        : {
            type,
            id,
            output: field(block, "content"),
            structuredOutput,
            failed: field(block, "is_error") === true,
          };
    }
    default:
      return undefined;
  }
}

function parseTranscriptLine(
  value: string,
  offset: number,
  bytes: number,
): WorkflowTranscriptLine | undefined {
  const entry = Option.getOrUndefined(decodeLine(value));
  const role = field(entry, "type");
  if (role !== "assistant" && role !== "user") return;
  if (field(entry, "isMeta") === true || field(entry, "isApiErrorMessage") === true) return;
  const uuid = text(field(entry, "uuid"));
  if (uuid === undefined) return;
  const message = field(entry, "message");
  const content = field(message, "content");
  const stringContent = role === "user" ? body(content) : undefined;
  const blocks = Array.isArray(content)
    ? content.flatMap((block) => {
        const parsed = parseBlock(
          block,
          role,
          role === "user" && content.length === 1
            ? (field(entry, "toolUseResult") ?? field(entry, "tool_use_result"))
            : undefined,
        );
        return parsed === undefined ? [] : [parsed];
      })
    : stringContent !== undefined
      ? [{ type: "text" as const, text: stringContent }]
      : [];
  if (blocks.length === 0) return;

  // Claude writes pre-tool text and answer text in different API messages.
  const stopReason = text(field(message, "stop_reason"));
  return {
    uuid,
    offset,
    bytes,
    timestamp: text(field(entry, "timestamp")),
    role,
    blocks,
    isAnswer: role === "assistant" && stopReason !== undefined && stopReason !== "tool_use",
    effort: role === "assistant" ? text(field(entry, "effort")) : undefined,
    speed: role === "assistant" ? text(field(field(message, "usage"), "speed")) : undefined,
  };
}

/** An omitted cursor requests a bounded tail read for a settled answer beyond the catch-up window. */
export const readWorkflowAgentTranscript = Effect.fn("orchestration.readWorkflowAgentTranscript")(
  function* (input: {
    readonly transcriptDir: string;
    readonly agentId: string;
    readonly cursor?: WorkflowFileCursor;
    readonly configDir?: string;
    readonly sessionDir?: string;
  }) {
    if (!AGENT_ID_PATTERN.test(input.agentId)) {
      return yield* new OrchestrationWorkflowFileError({
        reason: "invalid-path",
        path: input.agentId,
      });
    }
    const file = yield* readContainedWorkflowFile({
      path: NodePath.join(input.transcriptDir, `agent-${input.agentId}.jsonl`),
      directory: input.transcriptDir,
      ...(input.sessionDir === undefined ? {} : { sessionDir: input.sessionDir }),
      extension: ".jsonl",
      byteCap: READ_BYTES,
      ...(input.cursor === undefined ? { tail: true } : { cursor: input.cursor }),
      ...(input.configDir === undefined ? {} : { configDir: input.configDir }),
    });

    let offset = file.startOffset;
    const lines: WorkflowTranscriptLine[] = [];
    const rawLines = file.contents.split("\n");
    rawLines.pop(); // Always discard the part after the last newline.
    for (const [index, raw] of rawLines.entries()) {
      const bytes = Buffer.byteLength(raw) + 1;
      const lineOffset = offset;
      offset += bytes;
      if (input.cursor === undefined && file.startOffset > 0 && index === 0) continue;
      const line = parseTranscriptLine(raw, lineOffset, bytes);
      if (line !== undefined) lines.push(line);
    }
    return { lines, cursor: file.cursor, truncated: file.truncated };
  },
);

export function makeWorkflowTranscriptBudget() {
  return { bytes: 0, blocks: 0, reservedAnswerBytes: 0, seen: new Set<string>() };
}

/** Charge the input before projecting it. Reserve one final text row even after the transcript cap. */
export function admitWorkflowTranscriptLine(
  budget: ReturnType<typeof makeWorkflowTranscriptBudget>,
  agentId: string,
  line: WorkflowTranscriptLine,
  mode: "full" | "answer",
  needsAnswer: boolean,
): WorkflowTranscriptLine["blocks"] {
  const key = `${agentId}:${line.uuid}`;
  if (budget.seen.has(key)) return [];
  if (
    mode === "full" &&
    budget.bytes + line.bytes <= MAX_PROJECTED_BYTES &&
    budget.blocks + line.blocks.length <= MAX_PROJECTED_BLOCKS
  ) {
    budget.bytes += line.bytes;
    budget.blocks += line.blocks.length;
    budget.seen.add(key);
    return line.blocks;
  }
  if (!needsAnswer || budget.reservedAnswerBytes + line.bytes > READ_BYTES) return [];
  const answer =
    line.blocks.find((block) => block.type === "structured_answer") ??
    (line.isAnswer ? line.blocks.find((block) => block.type === "text") : undefined);
  if (answer === undefined) return [];
  budget.reservedAnswerBytes += line.bytes;
  budget.seen.add(key);
  return [answer];
}

/** Follow one progress frame, with extra catch-up and a final-answer tail on coordinator settlement. */
export const followWorkflowAgentTranscript = Effect.fnUntraced(function* (input: {
  readonly transcriptDir: string;
  readonly agentId: string;
  readonly configDir: string | undefined;
  readonly sessionDir?: string;
  readonly cursor: WorkflowFileCursor;
  readonly stage: "live" | "member-settled" | "coordinator-settled";
  readonly ownsProjection: Effect.Effect<boolean>;
  readonly needsAnswer: () => boolean;
  readonly project: (line: WorkflowTranscriptLine, mode: "full" | "answer") => Effect.Effect<void>;
}) {
  const read = (cursor?: WorkflowFileCursor) =>
    readWorkflowAgentTranscript({
      transcriptDir: input.transcriptDir,
      agentId: input.agentId,
      ...(input.sessionDir === undefined ? {} : { sessionDir: input.sessionDir }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(input.configDir === undefined ? {} : { configDir: input.configDir }),
    }).pipe(Effect.option);

  const observeRead = yield* WorkflowAgentTranscriptReadObserver;
  let cursor = input.cursor;
  let hasMore = false;
  const batches =
    input.stage === "coordinator-settled"
      ? COORDINATOR_SETTLED_BATCHES
      : input.stage === "member-settled"
        ? MEMBER_SETTLED_BATCHES
        : 1;
  for (let batch = 0; batch < batches; batch++) {
    const chunk = yield* read(cursor);
    yield* observeRead;
    if (!(yield* input.ownsProjection)) return;
    if (Option.isNone(chunk)) break;
    for (const line of chunk.value.lines) yield* input.project(line, "full");
    hasMore = chunk.value.truncated && chunk.value.cursor.offset !== cursor.offset;
    cursor = chunk.value.cursor;
    if (!hasMore) break;
  }
  if (input.stage !== "live" && hasMore && input.needsAnswer()) {
    const tail = yield* read();
    yield* observeRead;
    if (!(yield* input.ownsProjection)) return;
    if (Option.isSome(tail)) {
      for (const line of tail.value.lines) yield* input.project(line, "answer");
    }
  }
  return cursor;
});
