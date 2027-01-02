import { defineMessages, getIntl, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { projectCodexMarkdownLabel } from "../../../../shared/codex-markdown-text";
import { RUNTIME_QUEUE_HOLD_MESSAGES } from "../queue-hold-copy";
import type { CodexPromptInput, CodexQueuedFollowUpProjection } from "../../../lib/types";
import type { OutgoingMessage } from "../../conversation-launch/outgoing-message-owner";
import type { ThreadComposerShellQueuedFollowUpRowModel } from "../thread-stage-types";

function count(input: readonly unknown[] | undefined): number {
  return input?.length ?? 0;
}

const attachments = defineMessages({
  image: {
    id: "conversation.buildComposerFollowUpLaneModel.image",
    defaultMessage: "{count, plural, one {# image} other {# images}}",
  },
  reviewComment: {
    id: "conversation.buildComposerFollowUpLaneModel.reviewComment",
    defaultMessage: "{count, plural, one {# review comment} other {# review comments}}",
  },
  annotation: {
    id: "conversation.buildComposerFollowUpLaneModel.annotation",
    defaultMessage: "{count, plural, one {# annotation} other {# annotations}}",
  },
  selection: {
    id: "conversation.buildComposerFollowUpLaneModel.selection",
    defaultMessage: "{count, plural, one {# selection} other {# selections}}",
  },
  browserContext: {
    id: "conversation.buildComposerFollowUpLaneModel.browserContext",
    defaultMessage: "{count, plural, one {# browser context} other {# browser contexts}}",
  },
  appContext: {
    id: "conversation.buildComposerFollowUpLaneModel.appContext",
    defaultMessage: "{count, plural, one {# app context} other {# app contexts}}",
  },
  file: {
    id: "conversation.buildComposerFollowUpLaneModel.file",
    defaultMessage: "{count, plural, one {# file} other {# files}}",
  },
  skill: {
    id: "conversation.buildComposerFollowUpLaneModel.skill",
    defaultMessage: "{count, plural, one {# skill} other {# skills}}",
  },
  mention: {
    id: "conversation.buildComposerFollowUpLaneModel.mention",
    defaultMessage: "{count, plural, one {# mention} other {# mentions}}",
  },
});

function summarizeAttachment(
  intl: IntlShape,
  count: number,
  message: MessageDescriptor,
): string | null {
  return count > 0 ? intl.formatMessage(message, { count }) : null;
}

/** More than the one line a waiting message has. */
const DISPLAY_TEXT_SOURCE = 2048;

/** The words a waiting message will show in its bubble, or what it carries when it has none. */
function resolveComposerFollowUpDisplayText(
  prompt: string,
  input: CodexPromptInput,
  intl: IntlShape,
): string {
  const text = projectCodexMarkdownLabel(prompt.slice(0, DISPLAY_TEXT_SOURCE));
  if (text) return text;

  const summaries = [
    summarizeAttachment(intl, count(input.images), attachments.image),
    // Pasted text shows its own first line, which is what the person recognizes it by.
    input.textAttachments?.[0]?.preview ?? null,
    summarizeAttachment(intl, count(input.commentAttachments), attachments.reviewComment),
    summarizeAttachment(intl, count(input.textAnnotations), attachments.annotation),
    summarizeAttachment(intl, count(input.selectedTextAttachments), attachments.selection),
    summarizeAttachment(
      intl,
      count(input.browserAnnotationAttachments),
      attachments.browserContext,
    ),
    summarizeAttachment(intl, count(input.appshots), attachments.appContext),
    summarizeAttachment(
      intl,
      count(input.fileAttachments) + count(input.addedFiles),
      attachments.file,
    ),
    summarizeAttachment(intl, count(input.skills), attachments.skill),
    summarizeAttachment(intl, count(input.mentions), attachments.mention),
  ].filter((value): value is string => value !== null);
  return summaries.length > 0
    ? summaries.join(" · ")
    : intl.formatMessage({
        id: "conversation.buildComposerFollowUpLaneModel.queuedFollowUp",
        defaultMessage: "Queued follow-up",
      });
}

// The ledger keeps its original reason so its identity is independent of display language.
export function formatPausedReason(reason: string | null, intl: IntlShape): string | null {
  const message = Object.values(RUNTIME_QUEUE_HOLD_MESSAGES).find(
    (entry) => entry.defaultMessage === reason,
  );
  return message ? intl.formatMessage(message) : reason;
}

export function buildComposerQueuedFollowUpRows(
  projection: CodexQueuedFollowUpProjection,
  intl: IntlShape = getIntl(),
  followUps: readonly OutgoingMessage[] = [],
  visibilityCutoff = Infinity,
): ThreadComposerShellQueuedFollowUpRowModel[] {
  const submitted = new Map(followUps.map((row) => [row.clientUserMessageId, row]));
  const isVisible = (entry: (typeof projection.entries)[number]) =>
    entry.pause?.kind === "failed" ||
    (submitted.get(entry.clientUserMessageId)?.queueVisible ??
      entry.createdAtMs <= visibilityCutoff);
  const previewSource = (input: CodexPromptInput) =>
    input.images?.[0]?.source ?? input.appshots?.[0]?.imageDataUrl ?? null;
  const durableIds = new Set(projection.entries.map((entry) => entry.clientUserMessageId));
  const outgoing = followUps.flatMap((followUp): ThreadComposerShellQueuedFollowUpRowModel[] => {
    if (
      followUp.followUp !== "queue" ||
      followUp.threadId === null ||
      durableIds.has(followUp.clientUserMessageId)
    )
      return [];
    const promptInput = followUp.promptInput ?? { text: followUp.prompt };
    const image = previewSource(promptInput);
    const visible = followUp.queueVisible || followUp.failure !== null;
    if (!visible && !image) return [];
    return [
      {
        threadId: followUp.threadId,
        followUpId: followUp.clientUserMessageId,
        clientUserMessageId: followUp.clientUserMessageId,
        prompt: followUp.prompt,
        promptInput,
        displayText: resolveComposerFollowUpDisplayText(followUp.prompt, promptInput, intl),
        imagePreviewSource: image,
        optimisticImagePreviewSource: image,
        ...(visible ? {} : { preloading: true as const }),
        outgoing: {
          launchId: followUp.launchId,
          failure: followUp.failure?.message ?? null,
          ...(followUp.failure?.held ? { held: followUp } : {}),
        },
      },
    ];
  });
  return [
    ...projection.entries
      .filter((entry) => isVisible(entry) || previewSource(entry.promptInput) !== null)
      .map((entry) => ({
        ...(isVisible(entry) ? {} : { preloading: true as const }),
        ...(entry.canSendNow === undefined ? {} : { canSendNow: entry.canSendNow }),
        followUpId: entry.followUpId,
        clientUserMessageId: entry.clientUserMessageId,
        threadId: entry.threadId,
        prompt: entry.prompt,
        ...(entry.promptInput ? { promptInput: entry.promptInput } : {}),
        displayText: resolveComposerFollowUpDisplayText(entry.prompt, entry.promptInput, intl),
        collaborationMode: entry.collaborationMode ?? null,
        pausedReason: formatPausedReason(entry.pause?.reason ?? null, intl),
        pauseKind: entry.pause?.kind ?? null,
        ...(entry.rewriting ? { rewriting: entry.rewriting } : {}),
        isInFlight: projection.inFlightFollowUpId === entry.followUpId,
        imagePreviewSource: previewSource(entry.promptInput),
        optimisticImagePreviewSource: previewSource(
          submitted.get(entry.clientUserMessageId)?.promptInput ?? { text: "" },
        ),
        ledgerRevision: projection.ledgerRevision,
      })),
    ...outgoing,
  ];
}
