import { useIntl } from "@/lib/i18n";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { showConversationImageMenu } from "@/components/conversation-media/conversation-image-menu";
import {
  ImagePreviewDialog,
  ImageSequenceThumbnail,
} from "@/features/user-attachment-image-editor";
import {
  conversationMediaFilename,
  createImageDownloadFilename,
  createConversationImageActions,
  downloadImageDataUrl,
  fetchImageSourceAsDataUrl,
  useContentImage,
  readOriginalImageOrCopy,
  useContentImageScope,
} from "@/lib/content-image";
import { classifyImageSource } from "../../../../../shared/image-source";

/**
 * An image's actions at the pointer, as every image in a chat has them, for an image read from
 * `source` and shown from `url`; nothing shows until the image has loaded. A pending action ends
 * once the image shows other bytes, leaves, or its chat no longer shows this content.
 */
export function useContentImageMenu(
  source: string,
  url: string | null,
  alt: string,
  originalSource?: string,
) {
  const scope = useContentImageScope();
  const client = useQueryClient();
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!url && !originalSource) return;
    return () => lifetime.current?.abort();
  }, [url, originalSource]);
  return (event: ReactMouseEvent<HTMLElement>) => {
    if (!url) return;
    lifetime.current?.abort();
    const controller = new AbortController();
    lifetime.current = controller;
    const image = event.currentTarget.querySelector("img") ?? undefined;
    const classified = classifyImageSource(source);
    const isCurrent = () =>
      !controller.signal.aborted && (image?.isConnected ?? true) && scope.isCurrent();
    const filename = conversationMediaFilename(source);
    const readOriginal = originalSource
      ? () => readOriginalImageOrCopy(client, originalSource, scope, url)
      : undefined;
    const actions = createConversationImageActions({
      url,
      image,
      raw: source,
      alt,
      hostId: scope.hostId,
      threadId: scope.conversationId ?? undefined,
      path: classified.kind === "path" ? classified.path : null,
      composerTarget: scope.composerTarget ?? undefined,
      isCurrent,
      signal: controller.signal,
      readOriginal,
      download: async () => {
        const data = readOriginal
          ? await readOriginal()
          : await fetchImageSourceAsDataUrl(url, undefined, {
              signal: controller.signal,
              isCurrent,
              image,
            });
        if (isCurrent())
          await downloadImageDataUrl(
            data,
            readOriginal ? createImageDownloadFilename(data) : filename,
          );
      },
    });
    if (showConversationImageMenu(actions, { x: event.clientX, y: event.clientY }, isCurrent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
}

/** An image of a sequence, small, read where its content lives. */
export function ContentImageThumbnail({
  source,
  onRead,
}: {
  readonly source: string;
  /** Lends the image's bytes out for as long as the thumbnail has them. */
  readonly onRead?: (dataUrl: string | null) => void;
}) {
  const { dataUrl, previewSrc, isError } = useContentImage(source);
  const report = useEffectEvent((read: string | null) => onRead?.(read));
  useEffect(() => {
    if (!dataUrl) return;
    report(dataUrl);
    return () => report(null);
  }, [dataUrl]);
  return <ImageSequenceThumbnail src={previewSrc} failed={isError} />;
}

/** One image of a batch, as the surface that shows the batch has it. */
export interface ViewerImage {
  readonly source: string;
  /** What the image is, such as its file's name. */
  readonly name?: string;
  /** The image's bytes, when the surface has read them; the viewer shows exactly those. */
  readonly dataUrl?: string;
}

/** Where a surface shows an image, or what stands for it there; null when it does not. */
type ElementForImage = (source: string) => HTMLElement | null;

interface ContentImageViewer {
  readonly open: (images: readonly ViewerImage[], index: number, surfaceId: string) => void;
  readonly register: (surfaceId: string, elementFor: ElementForImage) => () => void;
}

interface ViewerSession {
  /** The batch as it was when it opened: work that follows neither grows nor reorders it. */
  readonly images: readonly ViewerImage[];
  readonly index: number;
  readonly surfaceId: string;
  readonly conversationId: string | null;
}

const ContentImageViewerContext = createContext<ContentImageViewer | null>(null);

/** The viewer of the chat around a surface; null where nothing provides one. */
export const useContentImageViewer = () => useContext(ContentImageViewerContext);

/**
 * One image viewer for the batches a chat shows, such as the pictures of a step. It belongs to
 * the chat rather than to the row an image was opened from, so it stays open when that row folds
 * away, as when the Agent's turn settles. Closing it returns focus to the image it last showed,
 * wherever the chat shows that image by then.
 */
export function ContentImageViewerProvider({ children }: { readonly children: ReactNode }) {
  const { conversationId } = useContentImageScope();
  const [session, setSession] = useState<ViewerSession | null>(null);
  const surfaces = useRef(new Map<string, ElementForImage>());
  const viewer = useMemo<ContentImageViewer>(
    () => ({
      open: (images, index, surfaceId) => setSession({ images, index, surfaceId, conversationId }),
      register: (surfaceId, elementFor) => {
        const registered = surfaces.current;
        registered.set(surfaceId, elementFor);
        return () => {
          if (registered.get(surfaceId) === elementFor) registered.delete(surfaceId);
        };
      },
    }),
    [conversationId],
  );
  // A viewer never outlives the chat whose images it reads.
  const shown = session?.conversationId === conversationId ? session : null;

  return (
    <ContentImageViewerContext value={viewer}>
      {children}
      {shown ? (
        <ContentImageViewerDialog
          images={shown.images}
          index={shown.index}
          onSelect={(index) => setSession({ ...shown, index })}
          onClose={() => setSession(null)}
          finalFocus={() => {
            const { source } = shown.images[shown.index]!;
            const opener = surfaces.current.get(shown.surfaceId);
            for (const elementFor of [...(opener ? [opener] : []), ...surfaces.current.values()]) {
              const element = elementFor(source);
              if (element?.isConnected) return element;
            }
            return false;
          }}
        />
      ) : null}
    </ContentImageViewerContext>
  );
}

function ContentImageViewerDialog({
  images,
  index,
  onSelect,
  onClose,
  finalFocus,
}: {
  readonly images: readonly ViewerImage[];
  readonly index: number;
  readonly onSelect: (index: number) => void;
  readonly onClose: () => void;
  readonly finalFocus: () => HTMLElement | false;
}) {
  const intl = useIntl();
  const scope = useContentImageScope();
  // Bytes the filmstrip has read, so moving to a thumbnail on screen shows its image at once.
  const [reads, setReads] = useState<ReadonlyMap<number, string>>(() => new Map());
  const sourceOf = (at: number) => images[at]!.dataUrl ?? images[at]!.source;
  const image = images[index]!;
  const asset = useContentImage(image.dataUrl ?? reads.get(index) ?? image.source);
  // A tool's result picture has no file name; it is named for where it came from.
  const unnamed = intl.formatMessage({
    id: "conversation.stepImages.toolOutput",
    defaultMessage: "Tool output",
  });
  return (
    <ImagePreviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      src={asset.previewSrc ?? ""}
      downloadSrc={asset.downloadSrc ?? undefined}
      downloadFileName={image.name}
      loading={asset.isLoading}
      unavailable={asset.isError}
      title={image.name}
      alt={image.name ?? unnamed}
      isCurrent={scope.isCurrent}
      sequence={{
        images: images.map(({ name }, at) => ({ id: String(at), name: name ?? unnamed })),
        index,
        onSelect,
        renderThumbnail: (at) => (
          <ContentImageThumbnail
            source={sourceOf(at)}
            onRead={(dataUrl) =>
              setReads((current) => {
                if ((current.get(at) ?? null) === dataUrl) return current;
                const next = new Map(current);
                if (dataUrl) next.set(at, dataUrl);
                else next.delete(at);
                return next;
              })
            }
          />
        ),
      }}
      finalFocus={finalFocus}
    />
  );
}
