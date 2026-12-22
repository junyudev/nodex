import { defineMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { FileReadBoundary } from "@/components/board/editor/file-runtime";
import { NfmDocument } from "@/components/board/nfm-renderer";
import { useMarkdownImage } from "@/components/board/markdown-image";
import { FileReferenceIntentProvider } from "@/lib/file-reference-intent";
import { FileLinkWorkspaceProvider } from "@/lib/file-link-workspace";
import {
  ImageErrorTile,
  ImageLoadingTile,
  UserImageButton,
} from "@/features/local-conversation/view/shared/user-message-attachments";
import { UserMessageCollapse } from "@/features/local-conversation/view/shared/user-message-collapse";
import { BriefText } from "./brief-text";
import {
  ImagePreviewDialog,
  ImageSequenceThumbnail,
} from "@/features/user-attachment-image-editor";
import type { FileReadAuthority } from "@/lib/library-file-resources";
import { useLibraryFileReadAuthority } from "@/lib/use-library-navigation";
import { parseMessageText, splitMessageContent } from "../../../shared/message-content";
import { readImagePlaceholders } from "../../../shared/message-agent-input";
import type { MarkdownBlock } from "../../../shared/nodex-markdown";

/**
 * A written message, read-only, as a bubble shows it: the images attached to it as a row of
 * thumbnails where they sit, usually above its text, and the text in chat typography, collapsed
 * after as many lines as a chat message, or, as a `brief`, after its opening three lines (see
 * `BriefText`). `contentKey` identifies the message, so an expanded message collapses again when
 * it changes. `fileAuthority` reads the message's Library Files; without it, images show as
 * unavailable. `lead` opens the first line of text, which flows on after it and wraps beneath it.
 */
export function MessageDocument({
  blocks,
  contentKey,
  fileAuthority,
  collapsedLineCount,
  brief = false,
  recede = false,
  lead,
}: {
  readonly blocks: readonly MarkdownBlock[];
  readonly contentKey: string;
  readonly fileAuthority: FileReadAuthority | null;
  readonly collapsedLineCount?: number;
  /** Text written for the reader by someone else, or about it, read as a brief. */
  readonly brief?: boolean;
  /** Beneath a headline, a brief's opening recedes so the headline leads. */
  readonly recede?: boolean;
  readonly lead?: ReactNode;
}) {
  const { text, attachments, attachmentsAt } = splitMessageContent(blocks);
  const images = attachments.length > 0 ? <MessageImages images={attachments} /> : null;
  return (
    <FileReferenceIntentProvider sidePanel={false} markdownContext>
      <FileReadBoundary authority={fileAuthority}>
        <div className="flex min-w-0 flex-col gap-2">
          {/* With no text, the lead opens the message on a line of its own. */}
          {lead != null && text.length === 0 ? (
            <span className="flex h-lh items-center">{lead}</span>
          ) : null}
          {attachmentsAt === "start" ? images : null}
          {text.length > 0 && brief ? (
            <BriefText
              blocks={text}
              contentKey={contentKey}
              lead={lead}
              recede={recede}
              className="codex-markdown-user text-size-chat leading-relaxed"
            />
          ) : text.length > 0 ? (
            <UserMessageCollapse contentKey={contentKey} collapsedLineCount={collapsedLineCount}>
              <NfmDocument
                lead={lead}
                blocks={[...text]}
                density="message"
                className="codex-markdown codex-markdown-user text-size-chat"
              />
            </UserMessageCollapse>
          ) : null}
          {attachmentsAt === "end" ? images : null}
        </div>
      </FileReadBoundary>
    </FileReferenceIntentProvider>
  );
}

/**
 * Text someone wrote to an Agent, such as a chat message or a prompt, read as message text.
 * Relative file links resolve from `cwd`, else the Project workspace. The text belongs to no
 * Page, so its Library images read with the Library's own access, as the Agent reads them.
 */
export function MessageText({
  text,
  cwd,
  projectWorkspacePath,
  collapsedLineCount,
  brief,
}: {
  readonly text: string;
  readonly cwd?: string | null;
  readonly projectWorkspacePath?: string | null;
  readonly collapsedLineCount?: number;
  readonly brief?: boolean;
}) {
  const fileAuthority = useLibraryFileReadAuthority();
  return (
    <FileLinkWorkspaceProvider cwd={cwd} workspacePath={projectWorkspacePath}>
      <MessageDocument
        blocks={readImagePlaceholders(parseMessageText(text))}
        contentKey={text}
        fileAuthority={fileAuthority}
        collapsedLineCount={collapsedLineCount}
        brief={brief}
      />
    </FileLinkWorkspaceProvider>
  );
}

function MessageImages({ images }: { readonly images: readonly MarkdownBlock[] }) {
  const [preview, setPreview] = useState<{
    readonly index: number;
    readonly trigger: HTMLButtonElement;
  } | null>(null);
  return (
    <div className="flex flex-wrap gap-2" data-message-images="true">
      {images.map((image, index) => (
        <MessageImage
          key={index}
          image={image}
          onOpen={(trigger) => setPreview({ index, trigger })}
        />
      ))}
      {preview ? (
        <MessageImagePreview
          images={images}
          index={preview.index}
          onIndexChange={(index) => setPreview({ ...preview, index })}
          onClose={() => setPreview(null)}
          finalFocus={preview.trigger}
        />
      ) : null}
    </div>
  );
}

const messageImageAlt = defineMessage({
  id: "components.messageDocument.image",
  defaultMessage: "Image",
  description: "Alt text for an image attachment when it has no caption or name",
});

function getMessageImageAlt(image: MarkdownBlock, intl: IntlShape): string {
  return String(image.props?.caption || image.props?.name || intl.formatMessage(messageImageAlt));
}

function MessageImage({
  image,
  onOpen,
}: {
  readonly image: MarkdownBlock;
  readonly onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const intl = useIntl();
  const { url, failed, onError } = useMarkdownImage(String(image.props?.url ?? ""));
  if (failed) return <ImageErrorTile />;
  if (!url)
    return (
      <ImageLoadingTile
        label={intl.formatMessage({
          id: "components.messageDocument.loadingImage",
          defaultMessage: "Loading image",
        })}
      />
    );
  return (
    <UserImageButton
      src={url}
      alt={getMessageImageAlt(image, intl)}
      fit="cover"
      bordered
      onOpenPreview={onOpen}
      onImageError={onError}
    />
  );
}

/** The image viewer over a message's images, starting at `index`. */
export function MessageImagePreview({
  images,
  index,
  onIndexChange,
  onClose,
  finalFocus,
}: {
  readonly images: readonly MarkdownBlock[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** Takes focus back when the viewer closes. */
  readonly finalFocus: HTMLElement | null;
}) {
  const intl = useIntl();
  const image = images[index]!;
  const { url, failed } = useMarkdownImage(String(image.props?.url ?? ""));
  return (
    <ImagePreviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      finalFocus={() => {
        finalFocus?.focus();
        return false;
      }}
      src={url ?? ""}
      loading={!url && !failed}
      unavailable={failed}
      alt={getMessageImageAlt(image, intl)}
      title={String(image.props?.caption || image.props?.name || "") || undefined}
      sequence={{
        images: images.map((each, at) => ({
          id: String(at),
          name: getMessageImageAlt(each, intl),
        })),
        index,
        onSelect: onIndexChange,
        renderThumbnail: (at) => <MessageImageThumbnail image={images[at]!} />,
      }}
    />
  );
}

function MessageImageThumbnail({ image }: { readonly image: MarkdownBlock }) {
  const { url, failed } = useMarkdownImage(String(image.props?.url ?? ""));
  return <ImageSequenceThumbnail src={url} failed={failed} />;
}
