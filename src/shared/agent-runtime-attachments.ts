import type { AgentTurnItem } from "@nodex/agent-runtime/contracts";

export const AGENT_RUNTIME_ATTACHMENT_VARIANTS = ["copy", "original"] as const;
export type AgentRuntimeAttachmentVariant = (typeof AGENT_RUNTIME_ATTACHMENT_VARIANTS)[number];

export interface AgentRuntimeAttachmentReference {
  readonly sourceThreadId: string;
  readonly itemId: string;
  readonly attachmentId: string;
  /** Omitted variants read the stored copy. */
  readonly variant?: AgentRuntimeAttachmentVariant;
}

const prefix = "nodex-runtime-image:";
const identity = (value: string) =>
  value.length > 0 &&
  value.length <= 512 &&
  value.trim() === value &&
  !/[\u0000-\u001f]/u.test(value);

/** An attachment descriptor addresses its recorded native item; it carries no bytes or inferred path. */
export const buildAgentRuntimeAttachmentSource = (
  reference: AgentRuntimeAttachmentReference,
): string =>
  prefix +
  [reference.sourceThreadId, reference.itemId, reference.attachmentId]
    .map(encodeURIComponent)
    .join("/") +
  (reference.variant ? `/${reference.variant}` : "");

export function parseAgentRuntimeAttachmentSource(
  source: string,
): AgentRuntimeAttachmentReference | null {
  if (!source.startsWith(prefix) || source.length > 16_000) return null;
  const parts = source.slice(prefix.length).split("/");
  const variant = parts[3];
  if (parts.length < 3 || parts.length > 4) return null;
  if (variant !== undefined && variant !== "copy" && variant !== "original") return null;
  try {
    const [sourceThreadId, itemId, attachmentId] = parts.slice(0, 3).map(decodeURIComponent);
    if (
      !sourceThreadId ||
      !itemId ||
      !attachmentId ||
      ![sourceThreadId, itemId, attachmentId].every(identity)
    )
      return null;
    return { sourceThreadId, itemId, attachmentId, ...(variant ? { variant } : {}) };
  } catch {
    return null;
  }
}

/** An unfitted copy already has the original's bytes, even when the person's file is recorded. */
export function agentRuntimeImageOriginalVariant(
  attachment: Extract<AgentTurnItem, { type: "user_message" }>["attachments"][number] | undefined,
): "original" | undefined {
  if (
    attachment?.type !== "image" ||
    !("original" in attachment) ||
    !attachment.original ||
    attachment.width === undefined ||
    attachment.height === undefined
  )
    return;
  return "original";
}

/** An original read falls back to the stored copy if the Runtime could not resolve it. */
export function agentRuntimeAttachmentPath(
  resource: { readonly path: string; readonly originalPath?: string },
  variant: AgentRuntimeAttachmentVariant | undefined,
): string {
  return variant === "original" ? (resource.originalPath ?? resource.path) : resource.path;
}

/** The original result-content position is stable even when history omits the media bytes. */
export const buildAgentRuntimeToolResultSource = (reference: {
  readonly sourceThreadId: string;
  readonly itemId: string;
  readonly contentIndex: number;
}): string =>
  buildAgentRuntimeAttachmentSource({
    sourceThreadId: reference.sourceThreadId,
    itemId: reference.itemId,
    attachmentId: `tool-result:${reference.contentIndex}`,
  });

export const isAgentRuntimeToolResultAttachmentId = (id: string): boolean =>
  /^tool-result:(?:0|[1-9]\d*)$/u.test(id);

const REPLY_PICTURE = "reply-picture:";

/**
 * A picture a reply shows from a file on the machine that ran its chat, named by the address the
 * reply wrote. Only that reply's own pictures are read under it, and only a picture's bytes; an
 * address too long to name is null and shows unavailable.
 */
export const replyPictureAttachmentId = (address: string): string | null => {
  const id = REPLY_PICTURE + address;
  return address.length > 0 && identity(id) ? id : null;
};

export const parseReplyPictureAttachmentId = (attachmentId: string): string | null =>
  attachmentId.startsWith(REPLY_PICTURE) && attachmentId.length > REPLY_PICTURE.length
    ? attachmentId.slice(REPLY_PICTURE.length)
    : null;

/** Queued input can own attachments before a user-message item exists in the transcript. */
const queuedMessagePrefix = "queued-message:";
export function queuedMessageAttachmentAddress(messageId: string): string {
  return queuedMessagePrefix + messageId;
}

export function readQueuedMessageAttachmentAddress(itemId: string): string | null {
  if (!itemId.startsWith(queuedMessagePrefix)) return null;
  const messageId = itemId.slice(queuedMessagePrefix.length);
  return identity(messageId) ? messageId : null;
}
