import type { NativeContextMenuIconKey } from "../../../shared/native-context-menu";
import { getIntl } from "@/lib/i18n";
import type { ImageEditComposerTarget } from "./types";
import { openUserAttachmentImagePreview } from "./image-preview-opener";
import { dataUrlToBlob, fetchImageSourceAsDataUrl } from "./image-bytes";
import { uploadImageAsset } from "../assets";
import { captureComposerImageAttachmentTarget } from "../composer-image-attachment-channel";
import { writeImageToClipboard, writeTextToClipboardStrict } from "../clipboard";
import { openFileLink } from "../file-system-operations";
import { conversationMediaFilename, conversationMediaMimeType } from "./media-target";
import { getFileManagerRevealMessage } from "../../../shared/file-link-openers";

export interface ConversationImageAction {
  readonly id: "open" | "address" | "add" | "copy" | "reveal" | "download";
  readonly label: string;
  readonly iconKey: NativeContextMenuIconKey;
  readonly run: () => Promise<void>;
}
interface ImageActionInput {
  readonly url: string;
  readonly image?: HTMLImageElement;
  readonly mimeType?: string;
  readonly isAnimated?: boolean;
  readonly platform?: string;
  readonly raw: string;
  readonly alt: string;
  readonly hostId?: string;
  readonly threadId?: string;
  readonly path: string | null;
  readonly composerTarget?: ImageEditComposerTarget;
  readonly isCurrent: () => boolean;
  readonly signal: AbortSignal;
  /** Reads the original when available and otherwise returns the visible copy. */
  readonly readOriginal?: () => Promise<string>;
  readonly download: () => Promise<void>;
}

export function conversationImageWebAddress(...sources: readonly string[]): string | null {
  for (const source of sources) {
    try {
      const url = new URL(source);
      if (url.protocol === "http:" || url.protocol === "https:") return source;
    } catch {
      // Other locators are not addresses that can be shared outside their owner.
    }
  }
  return null;
}

async function imageData(input: ImageActionInput): Promise<string | null> {
  if (!input.isCurrent() || input.signal.aborted) return null;
  const data = input.readOriginal
    ? await input.readOriginal()
    : /^data:image\//iu.test(input.url)
      ? input.url
      : await fetchImageSourceAsDataUrl(input.url, undefined, {
          signal: input.signal,
          image: input.image,
        });
  return input.isCurrent() && !input.signal.aborted ? data : null;
}

/** Actions share the already admitted resource; authored filesystem locators never reach generic OS readers. */
export function createConversationImageActions(
  input: ImageActionInput,
): readonly ConversationImageAction[] {
  const filename = conversationMediaFilename(input.raw);
  const mimeType =
    input.mimeType ??
    /^data:([^;,]+)/iu.exec(input.url)?.[1] ??
    conversationMediaMimeType(
      conversationImageWebAddress(input.raw) ? new URL(input.raw).pathname : input.raw,
    );
  const canSelectOrCopy =
    input.isAnimated !== true && mimeType?.split(";", 1)[0]?.trim().toLowerCase() !== "image/gif";
  const current = () => input.isCurrent() && !input.signal.aborted;
  const actions: ConversationImageAction[] = [
    {
      id: "open",
      iconKey: "newTab",
      label: getIntl().formatMessage({
        id: "lib.imageActions.openTab",
        defaultMessage: "Open image in new tab",
      }),
      run: async () => {
        if (!current()) return;
        let source = conversationImageWebAddress(input.url);
        if (!source) {
          const data = await imageData(input);
          if (!data || !current()) return;
          const blob = dataUrlToBlob(data);
          source = await uploadImageAsset(new File([blob], filename, { type: blob.type }));
          if (!current()) return;
        }
        const opened = await openUserAttachmentImagePreview({
          src: source,
          attachmentSrc: source,
          alt: input.alt,
          title: filename,
          threadId: input.threadId,
          hostId: input.hostId,
          openInEditor: true,
          readOnly: true,
        });
        if (!opened && current())
          throw new Error(
            getIntl().formatMessage({
              id: "lib.imageActions.openFailed",
              defaultMessage: "Could not open image",
            }),
          );
      },
    },
  ];
  if (
    canSelectOrCopy &&
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  )
    actions.push({
      id: "copy",
      iconKey: "copy",
      label: getIntl().formatMessage({ id: "lib.imageActions.copy", defaultMessage: "Copy image" }),
      run: async () => {
        const data = await imageData(input);
        if (!data || !current()) return;
        const result = await writeImageToClipboard(data);
        if (!result.ok && current()) throw new Error(result.message);
      },
    });
  const address = conversationImageWebAddress(input.raw, input.url);
  if (address)
    actions.push({
      id: "address",
      iconKey: "link",
      label: getIntl().formatMessage({
        id: "lib.imageActions.copyAddress",
        defaultMessage: "Copy image link",
      }),
      run: async () => {
        if (current()) await writeTextToClipboardStrict(address);
      },
    });
  const composer = captureComposerImageAttachmentTarget(input.composerTarget);
  if (canSelectOrCopy && composer)
    actions.push({
      id: "add",
      iconKey: "attach",
      label: getIntl().formatMessage({
        id: "lib.imageActions.addToChat",
        defaultMessage: "Add to chat",
      }),
      run: async () => {
        const data = await imageData(input);
        if (!data || !current()) return;
        const accepted = composer.append(
          [
            {
              src: data,
              filename,
              mimeType: /^data:([^;,]+)/iu.exec(data)?.[1],
              origin: "conversation",
              ...(input.path && input.hostId === composer.hostId && input.path.trim() === input.path
                ? { localPath: input.path, hostId: input.hostId }
                : {}),
            },
          ],
          current,
        );
        if (!accepted && current())
          throw new Error(
            getIntl().formatMessage({
              id: "lib.imageActions.addFailed",
              defaultMessage: "Could not add image to chat",
            }),
          );
      },
    });
  if (input.hostId === "local" && input.path)
    actions.push({
      id: "reveal",
      iconKey: "folder",
      label: getIntl().formatMessage(
        getFileManagerRevealMessage(
          input.platform ?? (typeof navigator !== "undefined" ? navigator.platform : ""),
        ),
      ),
      run: async () => {
        if (!current() || !input.path) return;
        if (!(await openFileLink({ path: input.path }, "fileManager")) && current())
          throw new Error(
            getIntl().formatMessage({
              id: "lib.imageActions.revealFailed",
              defaultMessage: "Could not reveal image",
            }),
          );
      },
    });
  actions.push({
    id: "download",
    iconKey: "download",
    label: getIntl().formatMessage({
      id: "lib.imageActions.download",
      defaultMessage: "Save a copy",
    }),
    run: async () => {
      if (current()) await input.download();
    },
  });
  return actions;
}
