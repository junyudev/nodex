import { getIntl, useIntl } from "@/lib/i18n";
import {
  useFilePlacementRuntime,
  useFileReadSnapshot,
} from "@/components/board/editor/file-runtime";
import { toast } from "@/components/ui/toast";
import {
  ImagePreviewDialog,
  ImageSequenceThumbnail,
  type ImageSequence,
} from "@/features/user-attachment-image-editor";
import { fileSource } from "../../../shared/file-resources";

type FileRuntime = ReturnType<typeof useFilePlacementRuntime>;

/** Saving reports its own failure; the preview stays open either way. */
async function saveFile(runtime: FileRuntime, source: ReturnType<typeof fileSource>, name: string) {
  try {
    await runtime?.save(source, name);
  } catch (error) {
    toast.danger(
      error instanceof Error
        ? error.message
        : getIntl().formatMessage({
            id: "pageFiles.pageFileImagePreview.saveFailed",
            defaultMessage: "Couldn’t save File",
          }),
    );
  }
}

function usePageFileImage(fileId: string) {
  const runtime = useFilePlacementRuntime();
  const source = fileSource(fileId);
  const snapshot = useFileReadSnapshot(runtime, source, { objectUrl: true });
  const unavailable = !runtime || Boolean(snapshot.contentError || snapshot.metadataError);
  return { runtime, source, url: snapshot.objectUrl ?? null, unavailable };
}

/** One of the Page's images, small, in the filmstrip of its preview. */
export function PageFileImageThumbnail({ fileId }: { readonly fileId: string }) {
  const { url, unavailable } = usePageFileImage(fileId);
  return <ImageSequenceThumbnail src={url} failed={unavailable} />;
}

/**
 * One Page image shown over the Page it belongs to, read through the surrounding File read
 * boundary. Looking at an image opens no tab; `onOpenInTab` is how the person asks for one.
 */
export function PageFileImagePreview({
  fileId,
  name,
  onClose,
  sequence,
  onOpenInTab,
}: {
  readonly fileId: string;
  readonly name: string;
  readonly onClose: () => void;
  /** The Page's images, when the preview was opened from their list. */
  readonly sequence?: ImageSequence;
  readonly onOpenInTab?: () => void;
}) {
  const intl = useIntl();
  const { runtime, source, url, unavailable } = usePageFileImage(fileId);
  return (
    <ImagePreviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      src={url ?? ""}
      loading={!url && !unavailable}
      unavailable={unavailable}
      alt={name}
      title={name}
      onDownload={() => saveFile(runtime, source, name)}
      sequence={sequence}
      openIn={
        onOpenInTab
          ? {
              label: intl.formatMessage({
                id: "pageFiles.pageFileImagePreview.openInTab",
                defaultMessage: "Open in tab",
              }),
              open: onOpenInTab,
            }
          : undefined
      }
    />
  );
}
