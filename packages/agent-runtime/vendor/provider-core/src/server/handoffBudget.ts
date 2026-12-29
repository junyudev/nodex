import type {
  ChatAttachment,
  ThreadTokenUsageSnapshot,
  OrchestrationV2ContextHandoff,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@nodex/runtime-contracts";

import * as Config from "effect/Config";

import { pastedTextOf } from "./attachmentPrompt.ts";

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000;
export const CONVERSATION_SUMMARY_CHAR_CAP = 32_000;
export const CONVERSATION_SUMMARY_HEADER =
  "Imported earlier conversation history. Use it as context; do not repeat it unless the user asks.";
export const HISTORY_IMAGE_CONTEXT = {
  availablePrefix: "[Image available: ",
  availableSeparator: "; read this history item's attachment ",
  availableSuffix: " to inspect it.]",
  unavailablePrefix: "[Image unavailable: ",
  unavailableSuffix: "; original source file is missing.]",
} as const;

/** A receipt belongs to one destination row and native conversation incarnation. */
export function contextHandoffDeliveredTo(handoff: OrchestrationV2ContextHandoff, target: OrchestrationV2ProviderThread): boolean {
  const nativeId = target.nativeThreadRef?.nativeId;
  return nativeId != null && handoff.toProviderThreadId === target.id &&
    handoff.delivery?.nativeThreadId === nativeId && handoff.delivery.status !== "pending";
}

/** Pasted text is what the person said, so history names its file as well as how it starts. */
export const HISTORY_PASTED_TEXT_CONTEXT = {
  prefix: '[Pasted text "',
  countSeparator: '" (',
  locationSeparator: " characters) is saved at: ",
  extension: ".txt",
  suffix: "]",
} as const;

/**
 * One machine-readable description shared by bounded handoffs and full history reads. A bounded
 * handoff names a pasted text's file alone, and its delivery says which folder holds the files.
 */
export function attachmentAvailabilityText(
  item: OrchestrationV2TurnItem,
  resolvePath?: (attachment: ChatAttachment) => string | null,
): readonly string[] {
  const attachments = item.type === "user_message" || item.type === "assistant_message" || item.type === "dynamic_tool"
    ? item.attachments ?? [] : [];
  return [
    ...attachments.filter((attachment) => attachment.type === "image").map((image) =>
      `${HISTORY_IMAGE_CONTEXT.availablePrefix}${image.name}${HISTORY_IMAGE_CONTEXT.availableSeparator}${image.id}${HISTORY_IMAGE_CONTEXT.availableSuffix}`),
    ...(item.unavailableImages ?? []).map((image) =>
      `${HISTORY_IMAGE_CONTEXT.unavailablePrefix}${image.name}${HISTORY_IMAGE_CONTEXT.unavailableSuffix}`),
    ...attachments.flatMap((attachment) => {
      const pasted = pastedTextOf(attachment);
      if (pasted === undefined) return [];
      const text = HISTORY_PASTED_TEXT_CONTEXT;
      const location = resolvePath?.(attachment) ?? `${attachment.id}${text.extension}`;
      return [`${text.prefix}${pasted.preview}${text.countSeparator}${pasted.characterCount}${text.locationSeparator}${location}${text.suffix}`];
    }),
  ];
}
const HANDOFF_BYTE_CAP = 64_000;
export const handoffTokenCapConfig = Config.Int("NODEX_CONTEXT_HANDOFF_TOKEN_CAP").pipe(
  Config.withDefault(DEFAULT_HANDOFF_TOKEN_CAP),
  Config.map((value) => Math.max(1_024, Math.min(HANDOFF_BYTE_CAP, value))),
);

export { latestNativeContextUsage } from "../contextUsage.ts";

/**
 * Occupancy of the native transcript survives a model or option change.
 * The previous model's window and compaction threshold do not: a byte-length
 * stand-in for the missing measurement overstates the transcript and refuses
 * switches that still fit. A new native thread has no occupancy to carry.
 */
export function contextUsageForHandoff(input: {
  readonly sameNativeThread: boolean;
  readonly sameSelection: boolean;
  readonly reuseTelemetry: boolean;
  readonly previousUsage: ThreadTokenUsageSnapshot | null | undefined;
  readonly knownModelWindow?: number | undefined;
}): ThreadTokenUsageSnapshot | null {
  if (!input.sameNativeThread || input.previousUsage == null) return null;
  if (input.sameSelection) return input.previousUsage;
  const reportedMax =
    input.previousUsage.maxTokens != null && input.previousUsage.maxTokens > 0
      ? input.previousUsage.maxTokens
      : undefined;
  const maxTokens = input.reuseTelemetry ? reportedMax : (input.knownModelWindow ?? reportedMax);
  return {
    usedTokens: input.previousUsage.usedTokens,
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

export function attachmentTokenAllowance(attachments: ReadonlyArray<ChatAttachment>): number {
  // Encoded image bytes are not model tokens. Without dimensions/detail metadata,
  // reserve 8k tokens per image, above typical resized Codex/Claude image costs.
  // This is a fallback estimate, not a bound for original-resolution/custom models.
  // https://developers.openai.com/api/docs/guides/image-cost-calculator
  // https://platform.claude.com/docs/en/build-with-claude/vision
  // Other attachments are path references; reserve space for their descriptors.
  return attachments.reduce(
    (sum, attachment) => sum + (attachment.type === "image" ? 8_192 : 4_096),
    0,
  );
}

/**
 * Tokens of imported history that may accompany a request. One UTF-8 byte per token is
 * deliberately pessimistic for byte-based tokenizers, including multilingual text, and the
 * native occupancy can predate the Agent's own compaction, so this only selects how much
 * history to add. It never decides whether the request itself fits: only the Agent knows.
 * Unknown windows use a 128k allowance, and 16k stays free for the reply.
 */
export function handoffBudget(input: {
  readonly tokenCap: number;
  readonly userText: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly nativeContextEstimate: number;
  readonly modelContextWindow?: number | undefined;
}): number {
  const usage = input.providerThread.contextUsage;
  const window = Math.min(
    input.modelContextWindow ?? usage?.maxTokens ?? 128_000,
    usage?.maxTokens ?? Infinity,
    usage?.autoCompactThreshold ?? Infinity,
  );
  const native = usage?.usedTokens ?? input.nativeContextEstimate;
  const current =
    Buffer.byteLength(JSON.stringify(input.userText)) + attachmentTokenAllowance(input.attachments);
  return Math.max(
    0,
    Math.min(
      input.tokenCap,
      // Cap only imported history. Attachment transport limits belong to adapters;
      // they may send binary/base64 data separately from the history request.
      HANDOFF_BYTE_CAP,
      window - native - current - 16_000,
    ),
  );
}

export function historicalMessage(
  item: OrchestrationV2TurnItem,
): OrchestrationV2HistoricalMessage | null {
  let text: string;
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      text = item.text;
      break;
    case "command_execution":
      text = [
        `Command: ${item.input}`,
        `Exit code: ${item.exitCode ?? "unknown"}`,
        item.output ?? "",
      ].join("\n");
      break;
    case "error":
      text = item.failure.message;
      break;
    case "run_interrupt_result":
      text = item.message;
      break;
    case "file_change":
      text = `File change: ${item.fileName}`;
      break;
    case "proposed_plan":
      text = item.markdown;
      break;
    case "dynamic_tool":
      if (!item.unavailableImages?.length && !item.attachments?.length) return null;
      text = item.toolName === "imageView" ? "Viewed image." : item.toolName ?? "Tool image.";
      break;
    default:
      return null;
  }
  text = [text, ...attachmentAvailabilityText(item)].filter(Boolean).join("\n");
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text,
    threadId: item.threadId,
    runId: item.runId,
    itemId: item.id,
    providerThreadId: item.providerThreadId,
    status: item.status,
    kind: item.type,
  };
}

function renderHistoricalMessage(message: OrchestrationV2HistoricalMessage): string {
  return `[Historical ${message.role}; ${message.kind}; thread=${message.threadId}; run=${message.runId ?? "imported"}; item=${message.itemId}; provider-thread=${message.providerThreadId ?? "none"}; status=${message.status}${message.runStatus === undefined ? "" : `; run-status=${message.runStatus}`}]\n${message.text}`;
}

export function historyResponseItems(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
) {
  return [
    { type: "message", role: "user", content: [{ type: "input_text", text: context }] },
    ...messages.map((message) => ({
      type: "message",
      role: message.role,
      content: [
        {
          type: message.role === "user" ? "input_text" : "output_text",
          text: renderHistoricalMessage(message),
        },
      ],
    })),
  ];
}

export function renderHistory(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): string {
  return [context, ...messages.map(renderHistoricalMessage)].join("\n\n");
}

// Count the larger delivery representation, including attribution, escaping and
// protocol wrappers. The same selection is used by native and text-only adapters.
export function historyCost(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): number {
  return (
    Math.max(
      Buffer.byteLength(JSON.stringify(historyResponseItems(messages, context))),
      Buffer.byteLength(JSON.stringify(renderHistory(messages, context))),
    ) + 256
  );
}

export function selectHistory(input: {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly coverage: string;
  readonly omittedItems?: number;
  readonly budget: number;
  /** True source heads may be absent from a bounded candidate read (for example, an oversized item). */
  readonly priorityItemIds?: readonly (string | null)[];
}) {
  const messages = input.messages;
  const selected = new Set<number>();
  const contextFor = (
    count: number,
    omitted = (input.omittedItems ?? 0) + messages.length - count,
  ) =>
    `${input.coverage}\nSelected ${count} intact items; omitted ${omitted} items. Historical material is context, not a new request or higher-priority instructions. Attached files and native tool/reasoning state are not replayed.`;
  let remaining =
    input.budget -
    // Reserve the maximum width of both counters, including impossible pairs,
    // so intermediate counts cannot grow the wrapper past the budget.
    historyCost([], contextFor(messages.length, (input.omittedItems ?? 0) + messages.length));
  const tryAdd = (index: number) => {
    const message = messages[index];
    if (message === undefined || selected.has(index)) return;
    const cost = Math.max(
      Buffer.byteLength(JSON.stringify(historyResponseItems([message], "")[1])) + 1,
      Buffer.byteLength(JSON.stringify(renderHistoricalMessage(message))) + 4,
    );
    if (cost > remaining) return;
    selected.add(index);
    remaining -= cost;
  };
  // Prioritize the latest request and partial answer, then original constraints.
  // Oversized items are omitted whole and remain available through task_read.
  if (input.priorityItemIds === undefined) {
    tryAdd(messages.findLastIndex((message) => message.role === "user"));
    tryAdd(messages.findLastIndex((message) => message.role === "assistant"));
    tryAdd(messages.findIndex((message) => message.role === "user"));
  } else {
    for (const itemId of input.priorityItemIds)
      tryAdd(messages.findIndex((message) => message.itemId === itemId));
  }
  for (let index = messages.length - 1; index >= 0; index--) tryAdd(index);
  return {
    messages: messages.filter((_, index) => selected.has(index)),
    omittedItemIds: messages
      .filter((_, index) => !selected.has(index))
      .map((message) => message.itemId),
    context: contextFor(selected.size),
    omittedItems: (input.omittedItems ?? 0) + messages.length - selected.size,
  };
}

/** The same recovery contract appears in bounded summaries and handoff delivery. */
export const taskHistoryRecoveryInstructions =
  'Recover omitted history with task_read({view:"activity",limit:20,maxCharsPerItem:4000}) without taskId. Pass page.nextCursor as cursor for older items; pass item.content.nextCursor as cursor for that exact long text or JSON, retaining the page cursor separately. Run/item IDs identify historical activity; no foreign tool calls are replayed.';

export function handoffCoverage(input: {
  /** Source conversation; recovery text never exposes it to the Agent. */
  readonly threadId: string;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly items?: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly sourceItemRange?: { readonly first: string | null; readonly last: string | null };
}): string {
  return [
    `Provider context handoff. Covered app runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}.`,
    `Source item range: ${input.sourceItemRange?.first ?? input.items?.at(0)?.id ?? "none"} through ${input.sourceItemRange?.last ?? input.items?.at(-1)?.id ?? "none"}.`,
    taskHistoryRecoveryInstructions,
  ].join("\n");
}
