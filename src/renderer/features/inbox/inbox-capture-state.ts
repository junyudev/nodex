import { getIntl, type IntlShape } from "@/lib/i18n";
import { z } from "zod";
import type { MessageDraftImage } from "@/components/message/message-images-input";
import type {
  InboxPreparedConfirmation,
  InboxScope,
  InboxSendInput,
  InboxStartRequest,
} from "../../../shared/inbox";
import type { AgentSelection } from "../../../shared/work-graph";
import { inboxScopeKey } from "../../../shared/inbox";
import {
  InboxSendInputSchema,
  InboxPreparedConfirmationSchema,
} from "../../../shared/schemas/inbox";
import { parseFileSource } from "../../../shared/file-resources";
import {
  composeMessageText,
  isComposerImage,
  messageImageBlock,
  serializeMessageText,
  splitMessageContent,
} from "../../../shared/message-content";
import { readMarkdown } from "../../../shared/nodex-markdown";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import { createUuidV7 } from "../../../shared/uuid-v7";

/** The Nodex post a draft answers, named as the composer shows it. */
export interface InboxDraftReply {
  readonly pageId: string;
  readonly label: string;
  readonly turnEpisode?: string;
}

/**
 * What the composer holds: an optional title, the message text as typed, its images, the Nodex
 * post it replies to, and what the sender chose to do its work.
 */
export interface InboxDraft {
  readonly title: string;
  readonly text: string;
  readonly images: readonly MessageDraftImage[];
  readonly replyTo?: InboxDraftReply | null;
  /**
   * The Agent, model and effort this message's work runs on, as part of the message like its
   * images; absent leaves it to the Inbox. A reply goes to its chat and carries none.
   */
  readonly agent?: AgentSelection | null;
}

export const EMPTY_INBOX_DRAFT: InboxDraft = { title: "", text: "", images: [] };

export const isEmptyInboxDraft = (draft: InboxDraft): boolean =>
  draft.text.trim().length === 0 && draft.images.length === 0;

/** How a draft is named while it waits to be saved: its text, else its images. */
export const inboxDraftLabel = (draft: InboxDraft, intl: IntlShape = getIntl()): string =>
  draft.text.trim() ||
  (draft.images.length === 1
    ? intl.formatMessage({
        id: "inbox.inboxCaptureState.label1Image",
        defaultMessage: "1 image",
      })
    : intl.formatMessage(
        { id: "inbox.inboxCaptureState.valueImages", defaultMessage: "{value1} images" },
        { value1: draft.images.length },
      ));

export const inboxDraftBody = (draft: InboxDraft): string =>
  composeMessageText(
    draft.text,
    draft.images.map((image) => messageImageBlock(image.fileId)),
  );

/**
 * Every stored message is editable as exact Markdown, with ordinary File images as attachments.
 * Saving writes them first, where a Composer keeps them, even for a message that ended with them.
 */
export function inboxDraftFromBody(body: string): InboxDraft {
  const { text, attachments } = splitMessageContent(readMarkdown(body));
  const written = serializeMessageText(text);
  if (
    !attachments.every(
      (block) => isComposerImage(block) && parseFileSource(String(block.props?.url ?? "")),
    )
  )
    return { title: "", text: body, images: [] };
  return {
    title: "",
    text: written,
    images: attachments.flatMap((block) => {
      const fileId = parseFileSource(String(block.props?.url ?? ""));
      return fileId ? [{ fileId, name: "" }] : [];
    }),
  };
}

export interface PendingInboxCapture {
  readonly intent: InboxSendInput;
  /** The draft it was sent from, so recovering it restores its title, text, and images exactly. */
  readonly draft: InboxDraft;
  readonly draftRevision: number;
  readonly status: "pending" | "accepted" | "failed" | "needs_review";
  readonly error: string | null;
}

export interface InboxCaptureState {
  readonly version: 2;
  readonly draft: InboxDraft;
  readonly draftRevision: number;
  readonly captures: readonly PendingInboxCapture[];
  readonly decisions: Readonly<Record<string, InboxPreparedConfirmation>>;
}

export const EMPTY_INBOX_CAPTURE_STATE: InboxCaptureState = {
  version: 2,
  draft: EMPTY_INBOX_DRAFT,
  draftRevision: 0,
  captures: [],
  decisions: {},
};

/** A draft as it is stored, here and by other forms that keep one. */
export const inboxDraftSchema = z.object({
  title: z.string().default(""),
  text: z.string(),
  images: z.array(
    z.object({
      fileId: z.string().min(1),
      name: z.string(),
      importedRevision: z.number().int().nonnegative().optional(),
    }),
  ),
  replyTo: z
    .object({ pageId: z.string().min(1), label: z.string(), turnEpisode: z.string().optional() })
    .nullable()
    .optional(),
  agent: z
    .object({
      instanceId: z.string().min(1),
      model: z.string().min(1),
      effort: z.string().min(1).nullable(),
    })
    .nullable()
    .optional(),
});

const stateSchema = z.object({
  version: z.literal(2),
  draft: inboxDraftSchema,
  draftRevision: z.number().int().nonnegative(),
  captures: z.array(
    z.object({
      intent: InboxSendInputSchema,
      draft: inboxDraftSchema,
      draftRevision: z.number().int().nonnegative(),
      status: z.enum(["pending", "accepted", "failed", "needs_review"]),
      error: z.string().nullable(),
    }),
  ),
  decisions: z.record(z.string(), InboxPreparedConfirmationSchema),
});

export const decodeInboxCaptureState = (value: unknown): InboxCaptureState =>
  stateSchema.parse(value);

/** Profile storage supplies the outer boundary; each writable window form gets its own key. */
export const inboxCaptureStorageKey = (windowSessionId: string, scope: InboxScope): string =>
  `inbox-capture-v2:${JSON.stringify([windowSessionId, inboxScopeKey(scope)])}`;

export const changeInboxDraft = (
  state: InboxCaptureState,
  change: (draft: InboxDraft) => InboxDraft,
): InboxCaptureState => ({
  ...state,
  draft: change(state.draft),
  draftRevision: state.draftRevision + 1,
});

/** A capture that may not have been saved goes back into the draft, after what is there. */
export const recoverInboxDraft = (draft: InboxDraft, recovered: InboxDraft): InboxDraft => ({
  title: draft.title.trim() ? draft.title : recovered.title,
  ...((draft.replyTo ?? recovered.replyTo) ? { replyTo: draft.replyTo ?? recovered.replyTo } : {}),
  // What the person chose since stays; otherwise the recovered message keeps its own choice.
  ...((draft.agent ?? recovered.agent) ? { agent: draft.agent ?? recovered.agent } : {}),
  text: [draft.text, recovered.text].filter((text) => text.trim()).join("\n\n"),
  images: [
    ...draft.images,
    ...recovered.images.filter(
      (image) => !draft.images.some((existing) => existing.fileId === image.fileId),
    ),
  ],
});

export function createInboxCapture(
  state: InboxCaptureState,
  scope: InboxScope,
  storeEpoch: string,
  start?: InboxStartRequest,
): PendingInboxCapture {
  const issuedAt = Date.now();
  const title = state.draft.title.trim();
  return {
    intent: {
      operationId: createBoundedOperationId("inbox.capture", issuedAt),
      pageId: createUuidV7(),
      documentId: createUuidV7(),
      issuedAt,
      storeEpoch,
      scope,
      ...(title ? { title } : {}),
      ...(state.draft.replyTo
        ? {
            replyToPageId: state.draft.replyTo.pageId,
            ...(state.draft.replyTo.turnEpisode
              ? { turnEpisode: state.draft.replyTo.turnEpisode }
              : {}),
          }
        : {}),
      body: inboxDraftBody(state.draft),
      ...(start && !state.draft.replyTo ? { start } : {}),
      ...(state.draft.agent && !state.draft.replyTo ? { agent: state.draft.agent } : {}),
    },
    draft: state.draft,
    draftRevision: state.draftRevision,
    status: "pending",
    error: null,
  };
}

export const retainInboxCapture = (
  state: InboxCaptureState,
  capture: PendingInboxCapture,
): InboxCaptureState =>
  state.captures.some((value) => value.intent.pageId === capture.intent.pageId)
    ? state
    : { ...state, captures: [...state.captures, capture] };

/** Clearing A is conditional: a late persistence acknowledgement must never erase B. */
export const consumeInboxDraft = (
  state: InboxCaptureState,
  capture: PendingInboxCapture,
): InboxCaptureState =>
  state.draftRevision !== capture.draftRevision
    ? state
    : { ...state, draft: EMPTY_INBOX_DRAFT, draftRevision: state.draftRevision + 1 };

export const settleInboxCapture = (
  state: InboxCaptureState,
  pageId: string,
  error: string | null,
  requiresReview = false,
): InboxCaptureState => ({
  ...state,
  captures: state.captures.map((capture) =>
    capture.intent.pageId === pageId
      ? {
          ...capture,
          status: requiresReview ? "needs_review" : error ? "failed" : "accepted",
          error,
        }
      : capture,
  ),
});

/** A rendered Core Page takes over; an unrelated acknowledgement cannot consume the envelope. */
export const observeInboxCaptures = (
  state: InboxCaptureState,
  pageIds: ReadonlySet<string>,
  storeEpoch: string,
): InboxCaptureState => ({
  ...state,
  captures: state.captures.filter(
    (capture) => capture.intent.storeEpoch !== storeEpoch || !pageIds.has(capture.intent.pageId),
  ),
});
