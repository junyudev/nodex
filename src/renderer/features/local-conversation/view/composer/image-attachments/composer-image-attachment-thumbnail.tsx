import { useIntl } from "@/lib/i18n";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { ActivitySpinnerIcon, CloseIcon } from "@/components/shared/icons";
import { resolveImageDisplaySource } from "@/lib/content-image";
import { cn } from "@/lib/utils";
import type { ComposerImageAttachment } from "./composer-image-attachment-model";

export interface ComposerImageAttachmentThumbnailProps {
  /** Only what a thumbnail shows, so every Composer's attachments use the same one. */
  readonly attachment: Pick<
    ComposerImageAttachment,
    "id" | "filename" | "src" | "uploadStatus" | "uploadProgress"
  >;
  /** An image that has to be read first shows that, or says it could not be; it stays removable. */
  readonly availability?: "loading" | "failed";
  readonly previewEnabled: boolean;
  readonly size: 80 | 54;
  readonly onOpen: (id: string) => void;
  readonly onRemove: (id: string) => void;
}

/** What an attachment's thumbnail shows, wherever its bytes are. */
export function composerImageDisplaySource({ src }: Pick<ComposerImageAttachment, "src">): string {
  return resolveImageDisplaySource(src, { allowLocalPath: true }) ?? src;
}

function stopRemoveEvent(
  event: MouseEvent<HTMLButtonElement> | PointerEvent<HTMLButtonElement>,
): void {
  event.preventDefault();
  event.stopPropagation();
}

export function ComposerImageAttachmentThumbnail({
  attachment,
  availability,
  previewEnabled,
  size,
  onOpen,
  onRemove,
}: ComposerImageAttachmentThumbnailProps) {
  const intl = useIntl();
  const handleOpen = () => {
    if (!previewEnabled) return;
    onOpen(attachment.id);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!previewEnabled || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    handleOpen();
  };
  const isUploading = attachment.uploadStatus === "uploading";
  const uploadProgress =
    attachment.uploadProgress === undefined
      ? undefined
      : Math.min(100, Math.max(0, attachment.uploadProgress));
  const displaySrc = composerImageDisplaySource(attachment);

  return (
    <div
      data-composer-image-attachment-id={attachment.id}
      data-composer-image-attachment-size={size}
      role={previewEnabled ? "button" : undefined}
      aria-label={previewEnabled ? attachment.filename : undefined}
      tabIndex={previewEnabled ? 0 : undefined}
      className={cn(
        "composer-attachment-surface border-token-border-heavy relative inline-flex flex-shrink-0 overflow-visible rounded-lg border focus:outline-none focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:ring-inset",
        size === 80 ? "size-20" : "size-[54px]",
        previewEnabled && "cursor-interaction",
      )}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
    >
      <span className="composer-attachment-surface absolute inset-0 overflow-hidden rounded-lg">
        {availability === "loading" ? (
          <span
            role="status"
            aria-label={intl.formatMessage(
              {
                id: "conversation.composerImageAttachmentThumbnail.loading",
                defaultMessage: "Loading {filename}",
              },
              { filename: attachment.filename },
            )}
            className="flex size-full items-center justify-center text-token-description-foreground"
          >
            <ActivitySpinnerIcon className="icon-xs" aria-hidden="true" />
          </span>
        ) : availability === "failed" ? (
          <span
            role="img"
            aria-label={intl.formatMessage({
              id: "conversation.composerImageAttachmentThumbnail.loadFailed",
              defaultMessage: "Image failed to load",
            })}
            className="flex size-full items-center justify-center bg-background-danger-surface/20 px-1 text-center text-[10px] leading-3 text-danger"
          >
            {intl.formatMessage({
              id: "conversation.composerImageAttachmentThumbnail.failed",
              defaultMessage: "Failed",
            })}
          </span>
        ) : displaySrc ? (
          /* An image still on its way has nothing to show yet but its progress. */
          <img
            src={displaySrc}
            alt={intl.formatMessage({
              id: "conversation.composerImageAttachmentThumbnail.userAttachment",
              defaultMessage: "User attachment",
            })}
            draggable={false}
            referrerPolicy="no-referrer"
            className="size-full object-cover"
          />
        ) : null}
        {isUploading ? (
          <span
            role="progressbar"
            aria-label={intl.formatMessage(
              {
                id: "conversation.composerImageAttachmentThumbnail.uploading",
                defaultMessage: "Uploading {filename}",
              },
              { filename: attachment.filename },
            )}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={uploadProgress}
            className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/5 text-white backdrop-blur-xs"
          >
            {uploadProgress === undefined ? (
              <ActivitySpinnerIcon className="icon-xs" aria-hidden="true" />
            ) : (
              <span className="text-[10px] font-medium tabular-nums">
                {Math.round(uploadProgress)}%
              </span>
            )}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        data-tab-preview-pin-exempt
        aria-label={intl.formatMessage(
          {
            id: "conversation.composerImageAttachmentThumbnail.remove",
            defaultMessage: "Remove {filename}",
          },
          { filename: attachment.filename },
        )}
        className="absolute top-1 right-1 flex size-4 cursor-interaction items-center justify-center rounded-full bg-token-foreground text-token-dropdown-background shadow-sm"
        onPointerDown={stopRemoveEvent}
        onClick={(event) => {
          stopRemoveEvent(event);
          onRemove(attachment.id);
        }}
      >
        <CloseIcon className="icon-xxs" aria-hidden="true" />
      </button>
    </div>
  );
}
