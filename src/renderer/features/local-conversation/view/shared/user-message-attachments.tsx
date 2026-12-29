import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "@/components/shared/icons/generic-icons";
import { ActivitySpinnerIcon, FileIcon, ImageIcon } from "@/components/shared/icons";
import { InlineReferenceVisual } from "@/components/board/inline-reference-visual";
import { NodexTooltip } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import {
  openUserAttachmentImagePreview,
  readOriginalImageOrCopy,
  useContentImageScope,
  useContentImage,
} from "@/lib/content-image";

import {
  imagePlaceholderCount,
  type ImagePlaceholderReference,
} from "../../../../../shared/message-agent-input";
import type {
  CodexUnavailableImage,
  CodexUserAttachment,
  CodexUserImageAttachment,
  CodexUserPastedTextAttachment,
  CodexUserRecordingAttachment,
} from "@/lib/types";
import { PastedTextCard } from "@/components/conversation-media/pasted-text-card";
import { RecordingPill } from "@/components/conversation-media/recording-pill";
import { cn } from "@/lib/utils";

import { ImagePreviewDialog, type ImageSequence } from "@/features/user-attachment-image-editor";
import { ComposerAttachmentStrip } from "@/components/composer/composer-attachments";

import { ComposerImageAttachmentThumbnail } from "../composer/image-attachments/composer-image-attachment-thumbnail";
import { resolveComposerImageAttachmentSize } from "../composer/image-attachments/composer-image-attachment-model";
import { NO_UNAVAILABLE_IMAGES, UnavailableImageChip } from "./unavailable-image";
import { ContentImageThumbnail, useContentImageMenu } from "./content-image-viewer";

export function ImageLoadingTile({ label, inline }: { label: string; inline?: boolean }) {
  const Tile = inline ? "span" : "div";
  return (
    <Tile
      className={cn(
        "size-16 rounded-lg border border-token-border bg-token-bg-tertiary text-token-description-foreground",
        inline && "inline-block",
      )}
      aria-label={label}
      role="status"
    >
      <Tile className="flex size-full items-center justify-center">
        <ActivitySpinnerIcon className="size-4" />
      </Tile>
    </Tile>
  );
}

export function ImageErrorTile({ onRetry }: { onRetry?: () => void }) {
  const intl = useIntl();
  const className =
    "size-16 rounded-lg border border-token-border bg-token-bg-tertiary px-1.5 text-center text-[10px] leading-tight text-token-description-foreground";
  if (!onRetry) {
    return (
      <div
        className={cn(className, "flex items-center justify-center")}
        aria-label={intl.formatMessage({
          id: "conversation.userMessageAttachments.unavailable",
          defaultMessage: "Image unavailable",
        })}
        role="status"
      >
        {intl.formatMessage({
          id: "conversation.userMessageAttachments.unavailable",
          defaultMessage: "Image unavailable",
        })}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cn(
        className,
        "cursor-interaction focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:outline-none",
      )}
      aria-label={intl.formatMessage({
        id: "conversation.userMessageAttachments.retry",
        defaultMessage: "Retry image",
      })}
      onClick={onRetry}
    >
      {intl.formatMessage({
        id: "conversation.userMessageAttachments.unavailable",
        defaultMessage: "Image unavailable",
      })}
    </button>
  );
}

export function UserImageButton({
  src,
  alt,
  fit,
  bordered,
  onOpenPreview,
  onImageError,
  size = 64,
  previewLabel,
  buttonRef,
}: {
  src: string;
  alt?: string;
  fit: "cover" | "contain";
  bordered: boolean;
  onOpenPreview: (trigger: HTMLButtonElement) => void;
  onImageError?: () => void;
  size?: 64 | 80;
  previewLabel?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const intl = useIntl();
  return (
    <button
      ref={buttonRef}
      type="button"
      data-composer-attachment-pill="true"
      aria-label={
        previewLabel ??
        intl.formatMessage({
          id: "conversation.userMessageAttachments.preview",
          defaultMessage: "Open image preview",
        })
      }
      className={cn(
        "cursor-interaction overflow-hidden rounded-lg focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:outline-none",
        size === 80 ? "size-20" : "size-16",
        bordered && (size === 80 ? "border border-border-strong" : "border border-token-border"),
      )}
      onClick={(event) => onOpenPreview(event.currentTarget)}
    >
      <img
        src={src}
        width={size}
        height={size}
        alt={
          alt ??
          intl.formatMessage({
            id: "conversation.userMessageAttachments.userAttachment",
            defaultMessage: "User attachment",
          })
        }
        referrerPolicy="no-referrer"
        className={cn(
          "h-full w-full rounded-md",
          fit === "cover" ? "object-cover" : "object-contain",
        )}
        onError={onImageError}
      />
    </button>
  );
}

/** Conversation images keep their loaded bytes while the thumbnail remains mounted. */
export function ConversationImageThumbnail({
  src,
  isLoading,
  isError,
  alt,
  onOpenPreview,
  onImageError,
  previewLabel,
  buttonRef,
}: {
  src: string | null;
  isLoading: boolean;
  isError: boolean;
  alt: string;
  onOpenPreview: (trigger: HTMLButtonElement) => void;
  onImageError?: () => void;
  previewLabel?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const intl = useIntl();
  if (isLoading) {
    return (
      <div
        className="flex size-20 items-center justify-center rounded-lg border border-border-strong"
        aria-label={intl.formatMessage(
          { id: "conversation.userMessageAttachments.loading", defaultMessage: "Loading {alt}" },
          { alt: alt.toLocaleLowerCase(intl.locale) },
        )}
        role="status"
      >
        <ActivitySpinnerIcon className="icon-xs" />
      </div>
    );
  }
  if (isError || !src) {
    return (
      <div
        className="flex size-16 items-center justify-center rounded-lg border border-text-danger/20 bg-background-danger-surface/20 px-1 text-center text-[10px] leading-3 text-danger"
        aria-label={intl.formatMessage({
          id: "conversation.userMessageAttachments.loadError",
          defaultMessage: "Image failed to load",
        })}
        role="img"
      >
        {intl.formatMessage({
          id: "conversation.userMessageAttachments.failed",
          defaultMessage: "Failed",
        })}
      </div>
    );
  }
  return (
    <UserImageButton
      src={src}
      alt={alt}
      fit="cover"
      bordered
      onOpenPreview={onOpenPreview}
      onImageError={onImageError}
      size={80}
      previewLabel={previewLabel}
      buttonRef={buttonRef}
    />
  );
}

/** A message image's bytes as its thumbnail read them, which the viewer shows as they are. */
interface UserImageRead {
  readonly src: string;
  readonly downloadSrc?: string;
}

type RegisterUserImageRead = (attachmentId: string, read: UserImageRead) => () => void;

interface UserMessageImages {
  /** The message's images in the order the Agent numbered them. */
  readonly images: readonly CodexUserImageAttachment[];
  /** Whether the placeholders in the message's text number exactly these images. */
  readonly numbersImages: boolean;
  readonly register: RegisterUserImageRead;
  readonly open: (attachmentId: string, trigger: HTMLElement) => void;
}

const UserMessageImagesContext = createContext<UserMessageImages | null>(null);

function useUserImageMenu(attachment: CodexUserImageAttachment, url: string | null) {
  return useContentImageMenu(
    attachment.source,
    url,
    getIntl().formatMessage({
      id: "conversation.userMessageAttachments.userAttachment",
      defaultMessage: "User attachment",
    }),
    attachment.originalSource,
  );
}

/** Opens the message image for editing, using its original when available. */
async function editUserImage(input: {
  readonly attachment: CodexUserImageAttachment;
  readonly image: UserImageRead;
  readonly alt: string;
  readonly readOriginal: (() => Promise<string>) | undefined;
  readonly scope: ReturnType<typeof useContentImageScope>;
  readonly unavailable: () => string;
}): Promise<void> {
  const { attachment, image, alt, readOriginal, scope } = input;
  try {
    const source = readOriginal ? await readOriginal() : image.src;
    if (!scope.isCurrent()) return;
    await openUserAttachmentImagePreview({
      alt,
      attachmentId: attachment.id,
      attachmentSrc: attachment.source,
      composerTarget: scope.composerTarget ?? undefined,
      downloadSrc: readOriginal ? source : (image.downloadSrc ?? source),
      entrypoint: "lightbox_edit_button",
      imageSource: "uploaded",
      openInEditor: true,
      policy: "edit_button",
      previewSrc: source,
      src: source,
      threadId: scope.conversationId,
      title: alt,
    });
  } catch {
    if (scope.isCurrent()) toast.danger(input.unavailable());
  }
}

/** One of the message's images: read, and in the message's viewer once it has been. */
function useUserMessageImage(attachment: CodexUserImageAttachment) {
  const gallery = useContext(UserMessageImagesContext)!;
  const { previewSrc: src, downloadSrc, isLoading, isError } = useContentImage(attachment.source);
  const register = gallery.register;

  useEffect(() => {
    if (isError || isLoading || !src) return;
    return register(attachment.id, { src, downloadSrc: downloadSrc ?? undefined });
  }, [attachment.id, downloadSrc, isError, isLoading, register, src]);

  return { gallery, src, isLoading, isError };
}

function UserImageAttachment({
  attachment,
  retainPreview,
}: {
  attachment: CodexUserImageAttachment;
  retainPreview: boolean;
}) {
  const intl = useIntl();
  const { gallery, src, isLoading, isError } = useUserMessageImage(attachment);
  const [lastPreview, setLastPreview] = useState(src);
  if (src && lastPreview !== src) setLastPreview(src);
  const display = retainPreview && isLoading ? lastPreview : src;
  const showMenu = useUserImageMenu(attachment, isError ? null : src);

  return (
    <span className="contents" onContextMenu={showMenu}>
      <ConversationImageThumbnail
        src={display}
        isError={isError}
        isLoading={isLoading && !display}
        alt={intl.formatMessage({
          id: "conversation.userMessageAttachments.userAttachment",
          defaultMessage: "User attachment",
        })}
        onOpenPreview={(trigger) => gallery.open(attachment.id, trigger)}
      />
    </span>
  );
}

/**
 * Where a sent message's text names one of its images, as the Agent read it: the image, small,
 * that opens in the message's viewer. A placeholder that names no image of the message, as when
 * an image could not be sent, stays a plain reference.
 */
export function UserMessageImageReference({ reference }: { reference: ImagePlaceholderReference }) {
  const intl = useIntl();
  const gallery = useContext(UserMessageImagesContext);
  const attachment = gallery?.numbersImages ? gallery.images[reference.number - 1] : undefined;
  const asset = useContentImage(attachment?.source ?? "");
  const url = attachment && !asset.isError ? asset.previewSrc : null;
  const showMenu = useUserImageMenu(
    attachment ?? { type: "image", id: "", source: "", sourceKind: "inline-image" },
    attachment ? url : null,
  );
  const label = intl.formatMessage(
    { id: "conversation.userMessageAttachments.numberedImage", defaultMessage: "Image #{number}" },
    { number: reference.number },
  );
  const tooltip = [reference.caption, reference.path].filter(Boolean).join(" · ") || null;
  const icon = url ? (
    <img src={url} alt="" className="size-full rounded-[3px] object-cover" draggable={false} />
  ) : (
    <ImageIcon className="size-full" />
  );
  return (
    <NodexTooltip tooltipContent={tooltip}>
      {attachment && url ? (
        <InlineReferenceVisual
          as="button"
          type="button"
          className="max-w-[18rem] cursor-interaction align-baseline"
          label={label}
          icon={icon}
          aria-label={intl.formatMessage(
            { id: "conversation.userMessageAttachments.open", defaultMessage: "Open {label}" },
            { label },
          )}
          onClick={(event) => gallery!.open(attachment.id, event.currentTarget)}
          onContextMenu={showMenu}
        />
      ) : (
        <InlineReferenceVisual className="max-w-[18rem] align-baseline" label={label} icon={icon} />
      )}
    </NodexTooltip>
  );
}

function UserFileAttachmentChip({
  attachment,
}: {
  attachment: Extract<CodexUserAttachment, { type: "file" }>;
}) {
  const Icon = attachment.sourceKind === "skill" ? Sparkles : FileIcon;

  return (
    <div
      data-composer-attachment-pill="true"
      className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-lg border border-token-border bg-token-foreground/5 px-2 text-xs text-token-foreground"
    >
      <Icon className="size-3 shrink-0 text-token-description-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate">{attachment.label}</span>
    </div>
  );
}

/** What a message image is called: its caption, or its place among the message's images. */
function userImageName(image: CodexUserImageAttachment, index: number, intl: IntlShape): string {
  return (
    image.caption ||
    intl.formatMessage(
      {
        id: "conversation.userMessageAttachments.numberedImage",
        defaultMessage: "Image #{number}",
      },
      { number: index + 1 },
    )
  );
}

function EditableUserImage({
  attachment,
  name,
  onRemove,
}: {
  attachment: CodexUserImageAttachment;
  name: string;
  onRemove: (attachmentId: string) => void;
}) {
  const { gallery, src, isLoading, isError } = useUserMessageImage(attachment);
  return (
    <ComposerImageAttachmentThumbnail
      attachment={{ id: attachment.id, filename: name, src: src ?? "", uploadStatus: "idle" }}
      availability={isLoading ? "loading" : isError || !src ? "failed" : undefined}
      previewEnabled={!isLoading && !isError && Boolean(src)}
      size={resolveComposerImageAttachmentSize(false)}
      onOpen={(attachmentId) =>
        gallery.open(
          attachmentId,
          document.activeElement instanceof HTMLElement ? document.activeElement : document.body,
        )
      }
      onRemove={onRemove}
    />
  );
}

/**
 * What a message being rewritten keeps beside its words, shown as a Composer shows a draft's: it
 * opens or plays in place and can be removed. What cannot be read says so, and can still go.
 */
export function UserMessageEditAttachmentRow({
  images,
  recordings,
  pastedTexts,
  onRemove,
  onRemoveRecording,
  onRemovePastedText,
}: {
  images: readonly CodexUserImageAttachment[];
  recordings: readonly CodexUserRecordingAttachment[];
  pastedTexts: readonly CodexUserPastedTextAttachment[];
  onRemove: (attachmentId: string) => void;
  onRemoveRecording: (attachmentId: string) => void;
  onRemovePastedText: (attachmentId: string) => void;
}) {
  const intl = useIntl();
  if (images.length === 0 && recordings.length === 0 && pastedTexts.length === 0) return null;
  return (
    <ComposerAttachmentStrip>
      {recordings.map((recording) => (
        <RecordingPill
          key={recording.id}
          source={recording.source}
          durationMs={recording.durationMs}
          onRemove={() => onRemoveRecording(recording.id)}
        />
      ))}
      {pastedTexts.map(({ id, source, preview, characterCount }) => (
        <PastedTextCard
          key={id}
          source={source}
          preview={preview}
          characterCount={characterCount}
          onRemove={() => onRemovePastedText(id)}
        />
      ))}
      {images.map((image, index) => (
        <EditableUserImage
          key={image.id}
          attachment={image}
          name={userImageName(image, index, intl)}
          onRemove={onRemove}
        />
      ))}
    </ComposerAttachmentStrip>
  );
}

function UserMessageImagePreview({
  attachment,
  read,
  trigger,
  onClose,
  sequence,
  rewriting,
}: {
  attachment: CodexUserImageAttachment;
  /** The image as the message has read it, unless it is still loading or cannot be read. */
  read: UserImageRead | undefined;
  trigger: HTMLElement;
  onClose: () => void;
  sequence: ImageSequence;
  rewriting: boolean;
}) {
  const intl = useIntl();
  const scope = useContentImageScope();
  const client = useQueryClient();
  const asset = useContentImage(read?.src ?? attachment.source);
  const image: UserImageRead | null =
    read ??
    (asset.previewSrc
      ? { src: asset.previewSrc, downloadSrc: asset.downloadSrc ?? undefined }
      : null);
  const { originalSource } = attachment;
  const original = useContentImage(originalSource ?? "");
  const readOriginal =
    originalSource && image
      ? async () =>
          original.dataUrl ??
          readOriginalImageOrCopy(client, originalSource, scope, image.downloadSrc ?? image.src)
      : undefined;
  const alt = intl.formatMessage({
    id: "conversation.userMessageAttachments.userAttachment",
    defaultMessage: "User attachment",
  });
  const edit =
    rewriting || !image
      ? undefined
      : () =>
          editUserImage({
            attachment,
            image,
            alt,
            readOriginal,
            scope,
            unavailable: () =>
              intl.formatMessage({
                id: "imageEditor.imagePreviewDialog.unavailable",
                defaultMessage: "Image unavailable",
              }),
          });
  return (
    <ImagePreviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      finalFocus={() => {
        trigger.focus();
        return false;
      }}
      src={image?.src ?? ""}
      loading={!image && asset.isLoading}
      unavailable={!image && asset.isError}
      originalSrc={image ? (original.previewSrc ?? undefined) : undefined}
      downloadSrc={originalSource ? undefined : image?.downloadSrc}
      materializeDownload={readOriginal}
      isCurrent={scope.isCurrent}
      alt={alt}
      title={attachment.caption || undefined}
      analytics={{
        availableImageCount: sequence.images.length,
        entrypoint: "image_click",
        imageSource: "uploaded",
      }}
      sequence={sequence}
      onEditImage={edit}
    />
  );
}

/**
 * One image viewer for a sent message: its attached images, and every placeholder in its text
 * that names one, navigate together. `text` is the message's text, whose placeholders number
 * the images it was sent with. A message being rewritten is still a draft: looking at one of its
 * images does not offer to edit it, as that would send the edit somewhere else.
 */
export function UserMessageImageGallery({
  attachments,
  text,
  rewriting = false,
  children,
}: {
  attachments: readonly CodexUserAttachment[];
  text: string;
  rewriting?: boolean;
  children: ReactNode;
}) {
  const intl = useIntl();
  const [reads, setReads] = useState<ReadonlyMap<string, UserImageRead>>(() => new Map());
  const [activePreview, setActivePreview] = useState<{
    attachmentId: string;
    trigger: HTMLElement;
  } | null>(null);

  const register = useCallback<RegisterUserImageRead>((attachmentId, read) => {
    setReads((current) => new Map(current).set(attachmentId, read));
    return () => {
      setReads((current) => {
        if (current.get(attachmentId) !== read) return current;
        const next = new Map(current);
        next.delete(attachmentId);
        return next;
      });
    };
  }, []);

  const images = useMemo(
    () =>
      attachments.filter(
        (attachment): attachment is CodexUserImageAttachment => attachment.type === "image",
      ),
    [attachments],
  );
  // A number beyond the images means one could not be sent, so the numbering cannot be trusted.
  const numbersImages = images.length > 0 && imagePlaceholderCount(text) <= images.length;
  const context = useMemo<UserMessageImages>(
    () => ({
      images,
      numbersImages,
      register,
      open: (attachmentId, trigger) => setActivePreview({ attachmentId, trigger }),
    }),
    [images, numbersImages, register],
  );
  const activeIndex = activePreview
    ? images.findIndex((image) => image.id === activePreview.attachmentId)
    : -1;
  const active = images[activeIndex];

  return (
    <UserMessageImagesContext value={context}>
      {children}
      {active && activePreview ? (
        <UserMessageImagePreview
          attachment={active}
          read={reads.get(active.id)}
          trigger={activePreview.trigger}
          rewriting={rewriting}
          onClose={() => setActivePreview(null)}
          sequence={{
            images: images.map((image, at) => ({
              id: image.id,
              name: userImageName(image, at, intl),
            })),
            index: activeIndex,
            onSelect: (at) => setActivePreview({ ...activePreview, attachmentId: images[at]!.id }),
            renderThumbnail: (at) => (
              <ContentImageThumbnail
                source={reads.get(images[at]!.id)?.src ?? images[at]!.source}
              />
            ),
          }}
        />
      ) : null}
    </UserMessageImagesContext>
  );
}

/** A sent message's attachments as the Composer showed them, in the message's image viewer. */
export function UserAttachmentStrip({
  attachments,
  unavailableImages = NO_UNAVAILABLE_IMAGES,
  preserveMessageIdentity = false,
}: {
  attachments: CodexUserAttachment[];
  unavailableImages?: readonly CodexUnavailableImage[];
  /** The same submitted message can acquire canonical attachment addresses after delivery. */
  preserveMessageIdentity?: boolean;
}) {
  const gallery = useContext(UserMessageImagesContext);
  if (attachments.length === 0 && unavailableImages.length === 0) return null;
  if (!gallery)
    return (
      <UserMessageImageGallery attachments={attachments} text="">
        <UserAttachmentStrip
          attachments={attachments}
          unavailableImages={unavailableImages}
          preserveMessageIdentity={preserveMessageIdentity}
        />
      </UserMessageImageGallery>
    );

  const remoteOnly = attachments.every(
    (attachment) => attachment.type === "image" && attachment.sourceKind === "remote-pointer",
  );

  return (
    <div
      className={cn(
        remoteOnly
          ? "flex flex-wrap gap-2 self-end"
          : "flex flex-wrap items-end justify-end gap-2 self-end",
      )}
      data-user-attachment-strip="true"
    >
      {attachments.map((attachment, index) => {
        // Delivery can move an attachment among other kinds, but not among its own.
        const position = attachments
          .slice(0, index)
          .filter(({ type }) => type === attachment.type).length;
        const key = preserveMessageIdentity ? `${attachment.type}:${position}` : attachment.id;
        return attachment.type === "file" ? (
          <UserFileAttachmentChip key={key} attachment={attachment} />
        ) : attachment.type === "recording" ? (
          <RecordingPill key={key} source={attachment.source} durationMs={attachment.durationMs} />
        ) : attachment.type === "pasted-text" ? (
          <PastedTextCard
            key={key}
            source={attachment.source}
            preview={attachment.preview}
            characterCount={attachment.characterCount}
          />
        ) : (
          <UserImageAttachment
            key={key}
            attachment={attachment}
            retainPreview={preserveMessageIdentity}
          />
        );
      })}
      {unavailableImages.map((image, index) => (
        <UnavailableImageChip key={`${image.sourcePath}:${index}`} image={image} />
      ))}
    </div>
  );
}
