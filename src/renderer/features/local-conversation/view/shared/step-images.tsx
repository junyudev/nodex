import { useIntl } from "@/lib/i18n";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ImageIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { useContentImage } from "@/lib/content-image";
import type { CodexStepImage, CodexUnavailableImage } from "@/lib/types";
import {
  ContentImageViewerProvider,
  useContentImageMenu,
  useContentImageViewer,
} from "./content-image-viewer";
import { NO_UNAVAILABLE_IMAGES, UnavailableImageGlyph } from "./unavailable-image";

/** Thumbnails a strip shows before the rest collapse into a count. */
const SHOWN_STEP_IMAGES = 3;

export const NO_STEP_IMAGES: readonly CodexStepImage[] = [];

const THUMBNAIL_FRAME_CLASS_NAME =
  "flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[3px]";

/**
 * The pictures a step brought back for its Agent, small, right after the step's summary: whatever
 * the tool, a picture the Agent saw shows without opening the step. Hovering one gives a closer
 * look; any of them opens full size, and the viewer moves between all of the strip's pictures.
 * Past the first few, a count stands for the rest and opens the first of them; they are read only
 * once the viewer reaches them.
 */
export function StepImageStrip(props: {
  readonly images: readonly CodexStepImage[];
  readonly unavailableImages?: readonly CodexUnavailableImage[];
}) {
  const viewer = useContentImageViewer();
  if (props.images.length === 0 && !props.unavailableImages?.length) return null;
  if (viewer) return <StepImages {...props} viewer={viewer} />;
  // A step shown outside a chat brings its own viewer.
  return (
    <ContentImageViewerProvider>
      <StepImageStrip {...props} />
    </ContentImageViewerProvider>
  );
}

function StepImages({
  images,
  unavailableImages = NO_UNAVAILABLE_IMAGES,
  viewer,
}: {
  readonly images: readonly CodexStepImage[];
  readonly unavailableImages?: readonly CodexUnavailableImage[];
  readonly viewer: NonNullable<ReturnType<typeof useContentImageViewer>>;
}) {
  const intl = useIntl();
  const stripId = useId();
  const stripRef = useRef<HTMLSpanElement | null>(null);
  // Bytes the shown thumbnails read, by position, which the viewer then shows as they are.
  const reads = useRef(new Map<number, string>());
  // A count stands for two or more pictures; one more picture simply shows.
  const counted = images.length > SHOWN_STEP_IMAGES + 1;
  const shown = counted ? images.slice(0, SHOWN_STEP_IMAGES) : images;
  const hiddenCount = images.length - shown.length;

  const elementFor = useEffectEvent((source: string) => {
    const at = images.findIndex((image) => image.source === source);
    if (at < 0) return null;
    // The picture's own button, else what stands for it, else the strip's nearest way back in.
    const strip = stripRef.current;
    return (
      strip?.querySelector<HTMLElement>(`[data-step-image="${at}"]`) ??
      strip?.querySelector<HTMLElement>("[data-step-image-count]") ??
      strip?.querySelector<HTMLElement>("[data-step-image]") ??
      null
    );
  });
  useEffect(() => viewer.register(stripId, (source) => elementFor(source)), [viewer, stripId]);
  const openAt = (index: number) =>
    viewer.open(
      images.map((image, at) => ({ ...image, dataUrl: reads.current.get(at) })),
      index,
      stripId,
    );

  return (
    <span ref={stripRef} className="flex items-center gap-1" data-step-images="">
      {shown.map((image, index) => (
        <StepImageThumbnail
          key={`${image.source}:${index}`}
          image={image}
          index={index}
          onOpen={() => openAt(index)}
          onRead={(dataUrl) => {
            if (dataUrl) reads.current.set(index, dataUrl);
            else reads.current.delete(index);
          }}
        />
      ))}
      {hiddenCount > 0 ? (
        <button
          type="button"
          data-step-image-count=""
          className={`${THUMBNAIL_FRAME_CLASS_NAME} cursor-interaction px-1 text-[11px] leading-none text-token-description-foreground tabular-nums ring-[0.5px] ring-token-border ring-inset hover:text-token-foreground hover:ring-token-border-heavy focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none`}
          aria-label={intl.formatMessage(
            {
              id: "conversation.stepImages.more",
              defaultMessage: "{count, plural, one {# more image} other {# more images}}",
            },
            { count: hiddenCount },
          )}
          onClick={() => openAt(SHOWN_STEP_IMAGES)}
        >
          +{hiddenCount}
        </button>
      ) : null}
      {unavailableImages.map((image, index) => (
        <UnavailableImageGlyph key={`${image.sourcePath}:${index}`} image={image} />
      ))}
    </span>
  );
}

function StepImageThumbnail({
  image,
  index,
  onOpen,
  onRead,
}: {
  readonly image: CodexStepImage;
  readonly index: number;
  readonly onOpen: () => void;
  readonly onRead: (dataUrl: string | null) => void;
}) {
  const intl = useIntl();
  // A tool's result picture has no file name; it is named for where it came from.
  const alt =
    image.name ??
    intl.formatMessage({ id: "conversation.stepImages.toolOutput", defaultMessage: "Tool output" });
  const { dataUrl, previewSrc, isLoading, isError } = useContentImage(image.source);
  const [undecodable, setUndecodable] = useState<string | null>(null);
  const src = isError || previewSrc === undecodable ? null : previewSrc;
  const onContextMenu = useContentImageMenu(image.source, src, alt);
  const report = useEffectEvent(onRead);
  useEffect(() => {
    if (!dataUrl) return;
    report(dataUrl);
    return () => report(null);
  }, [dataUrl]);

  if (isLoading)
    return (
      <span
        role="status"
        aria-label={intl.formatMessage(
          { id: "conversation.stepImages.loading", defaultMessage: "Loading {name}" },
          { name: alt },
        )}
        className={`${THUMBNAIL_FRAME_CLASS_NAME} w-7 bg-token-foreground/5`}
      />
    );
  if (!src)
    return (
      <span
        role="img"
        aria-label={intl.formatMessage({
          id: "conversation.stepImages.failed",
          defaultMessage: "Image failed to load",
        })}
        className={`${THUMBNAIL_FRAME_CLASS_NAME} border border-dashed border-token-border text-token-description-foreground`}
      >
        <ImageIcon className="size-3" aria-hidden="true" />
      </span>
    );
  return (
    <NodexTooltip
      surface="rich"
      side="top"
      delay={300}
      tooltipBodyClassName="p-1"
      tooltipContent={
        <img
          src={src}
          alt=""
          className="block max-h-64 max-w-80 rounded-[5px] object-contain"
          draggable={false}
        />
      }
    >
      <button
        type="button"
        data-step-image={index}
        aria-label={
          image.name
            ? intl.formatMessage(
                { id: "conversation.stepImages.open", defaultMessage: "Open {name}" },
                { name: image.name },
              )
            : intl.formatMessage({
                id: "conversation.stepImages.openToolOutput",
                defaultMessage: "Open tool output",
              })
        }
        className="group/step-image relative block h-5 shrink-0 cursor-zoom-in overflow-hidden rounded-[3px] focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none"
        onClick={onOpen}
        onContextMenu={onContextMenu}
      >
        <img
          src={src}
          alt={alt}
          className="block h-full w-auto max-w-9 min-w-5 object-cover"
          draggable={false}
          onError={() => setUndecodable(previewSrc)}
        />
        <span className="pointer-events-none absolute inset-0 rounded-[3px] ring-[0.5px] ring-token-border ring-inset group-hover/step-image:ring-token-border-heavy" />
      </button>
    </NodexTooltip>
  );
}
