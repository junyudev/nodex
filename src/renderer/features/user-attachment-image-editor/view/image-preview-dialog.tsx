import { getIntl, useIntl } from "@/lib/i18n";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  BrowserBackIcon,
  ImageZoomMinusIcon,
  DownloadIcon,
  EditIcon,
  LoadingIcon,
  OpenInIcon,
  PlusIcon,
} from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  trackImageView,
  type ImageViewAnalytics,
  useResolvedImageAsset,
  createImageDownloadFilename,
  downloadImageDataUrl,
} from "@/lib/content-image";

import { computeFitZoomPercent, computeManualImageSize } from "../model/image-geometry";
import { FILMSTRIP_MINIMUM_IMAGES } from "../model/image-filmstrip";
import type { ImageSize } from "../model/types";
import { ImageFilmstrip, type ImageSequence } from "./image-filmstrip";

const ZOOM_RAMP = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
] as const;

export interface ImagePreviewDialogProps {
  analytics?: ImageViewAnalytics;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string;
  /** Full-resolution bytes arriving after the visible preview. */
  originalSrc?: string;
  downloadSrc?: string;
  downloadFileName?: string;
  materializeDownload?: () => Promise<string>;
  /** Saves the image the way its owner does, instead of downloading what is displayed. */
  onDownload?: () => void | Promise<void>;
  alt?: string;
  /** Names the image above it. */
  title?: string;
  /** The owner is still reading the image; `src` is not shown yet. */
  loading?: boolean;
  /** The owner could not read the image. */
  unavailable?: boolean;
  referrerPolicy?: React.ImgHTMLAttributes<HTMLImageElement>["referrerPolicy"];
  /** The images shown together with this one, which the preview moves between. */
  sequence?: ImageSequence;
  onEditImage?: () => void;
  /** Leaves the preview for a lasting view of the same image, such as its File tab. */
  openIn?: { readonly label: string; readonly open: () => void };
  allowLocalPath?: boolean;
  showZoomControls?: boolean;
  closeOnSpace?: boolean;
  finalFocus?: React.ComponentProps<typeof NodexDialogContent>["finalFocus"];
  /** Retired conversation sources must not publish a late download. */
  isCurrent?: () => boolean;
}

function nextZoom(currentZoom: number, direction: "in" | "out"): number {
  if (direction === "in") {
    return ZOOM_RAMP.find((value) => value > currentZoom) ?? ZOOM_RAMP.at(-1) ?? currentZoom;
  }
  return [...ZOOM_RAMP].reverse().find((value) => value < currentZoom) ?? ZOOM_RAMP[0];
}

/** Where a key moves within a sequence, which ends at its ends; null for any other key. */
function sequenceKeyTarget(key: string, index: number, count: number): number | null {
  if (key === "ArrowLeft") return Math.max(index - 1, 0);
  if (key === "ArrowRight") return Math.min(index + 1, count - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest("input, textarea, select, [contenteditable='true']") !== null
  );
}

async function downloadPreviewImage(
  materialize: () => Promise<string>,
  source: string | undefined,
  filename: string | undefined,
  isCurrent: (() => boolean) | undefined,
  publishPending: (pending: boolean) => void,
) {
  if (isCurrent?.() === false) return;
  publishPending(true);
  try {
    const dataUrl = await materialize();
    if (isCurrent?.() === false) return;
    await downloadImageDataUrl(dataUrl, createImageDownloadFilename(source ?? dataUrl, filename));
  } catch {
    if (isCurrent?.() !== false)
      toast.danger(
        getIntl().formatMessage({
          id: "imageEditor.imagePreviewDialog.downloadFailed",
          defaultMessage: "Could not download image",
        }),
      );
  } finally {
    // Pending belongs to the dialog, which may already show another image of its sequence.
    publishPending(false);
  }
}

/** Scroll positions belong to the native viewport, separate from React's element snapshot. */
function setPreviewScroll(viewport: HTMLDivElement, left: number, top: number) {
  viewport.scrollLeft = left;
  viewport.scrollTop = top;
}

export function ImagePreviewDialog({
  analytics,
  open,
  onOpenChange,
  src,
  originalSrc,
  downloadSrc = src,
  downloadFileName,
  materializeDownload,
  onDownload,
  alt: imageAlt,
  title,
  loading = false,
  unavailable = false,
  referrerPolicy = "no-referrer",
  sequence,
  onEditImage,
  openIn,
  allowLocalPath = false,
  showZoomControls = true,
  closeOnSpace = false,
  finalFocus,
  isCurrent,
}: ImagePreviewDialogProps) {
  const intl = useIntl();
  const alt =
    imageAlt ??
    intl.formatMessage({
      id: "imageEditor.imagePreviewDialog.userAttachment",
      defaultMessage: "User attachment",
    });
  const previewAsset = useResolvedImageAsset(src, { allowLocalPath });
  const downloadAsset = useResolvedImageAsset(downloadSrc, { allowLocalPath });
  const [manualLayoutZoom, setManualLayoutZoom] = useState<number | null>(null);
  const [naturalImageSize, setNaturalImageSize] = useState<ImageSize | null>(null);
  const [viewportSize, setViewportSize] = useState<ImageSize | null>(null);
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [decodedOriginal, setDecodedOriginal] = useState<{
    preview: string;
    original: string;
    width: number;
  } | null>(null);
  const analyticsAvailableImageCount = analytics?.availableImageCount;
  const analyticsEntrypoint = analytics?.entrypoint;
  const analyticsImageSource = analytics?.imageSource;
  const panStateRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const showingOriginal =
    decodedOriginal?.preview === src && decodedOriginal.original === originalSrc;
  const displaySrc = showingOriginal ? originalSrc : (previewAsset.previewSrc ?? src);
  const imageCount = sequence?.images.length ?? 1;
  const imageIndex = sequence?.index ?? 0;
  const imageId = sequence?.images[imageIndex]?.id;
  const hasNavigation = imageCount > 1;
  const showImage = (index: number) => {
    if (index !== imageIndex && index >= 0 && index < imageCount) sequence?.onSelect(index);
  };
  // Once the strip has made room for itself, a sequence that shrinks does not move the image.
  const [hasFilmstrip, setHasFilmstrip] = useState(false);
  if (!hasFilmstrip && imageCount >= FILMSTRIP_MINIMUM_IMAGES) setHasFilmstrip(true);
  const canDownload = Boolean(onDownload || materializeDownload || downloadSrc);
  const fitLayoutZoom = computeFitZoomPercent({ naturalImageSize, viewportSize });
  const layoutZoom = manualLayoutZoom ?? fitLayoutZoom ?? 100;
  const imageSize = computeManualImageSize({ naturalImageSize, zoomPercent: layoutZoom });
  // The preview reserves the box. Zoom is measured against the full-size pixels once available.
  const originalScale =
    showingOriginal && decodedOriginal.width > 0 && naturalImageSize
      ? naturalImageSize.width / decodedOriginal.width
      : 1;
  const fitZoomPercent = fitLayoutZoom === null ? null : fitLayoutZoom * originalScale;
  const zoomPercent = layoutZoom * originalScale;
  const changeZoom = useCallback(
    (direction: "in" | "out") => {
      setManualLayoutZoom(nextZoom(zoomPercent, direction) / originalScale);
    },
    [originalScale, zoomPercent],
  );
  const zoomRamp =
    fitZoomPercent === null || ZOOM_RAMP.some((value) => value === fitZoomPercent)
      ? ZOOM_RAMP
      : [...ZOOM_RAMP, fitZoomPercent].sort((left, right) => left - right);
  const minimumZoom = zoomRamp[0] ?? zoomPercent;
  const maximumZoom = zoomRamp.at(-1) ?? zoomPercent;
  const canZoomOut = zoomPercent > minimumZoom;
  const canZoomIn = zoomPercent < maximumZoom;
  const imageOverflows =
    imageSize !== null &&
    viewportSize !== null &&
    (imageSize.width > viewportSize.width || imageSize.height > viewportSize.height);

  const [previousTarget, setPreviousTarget] = useState({ open, src, imageId });
  if (
    previousTarget.open !== open ||
    previousTarget.src !== src ||
    previousTarget.imageId !== imageId
  ) {
    setPreviousTarget({ open, src, imageId });
    if (open) {
      setManualLayoutZoom(null);
      setNaturalImageSize(null);
      setLoadFailed(false);
      setDecodedOriginal(null);
    }
  }

  useEffect(() => {
    if (!open || !originalSrc || originalSrc === src) return;
    let current = true;
    const image = new Image();
    image.referrerPolicy = referrerPolicy;
    image.src = originalSrc;
    void image.decode().then(
      () => {
        if (!current) return;
        setLoadFailed(false);
        setDecodedOriginal({ preview: src, original: originalSrc, width: image.naturalWidth });
      },
      () => {}, // A preview remains usable if the original cannot be decoded.
    );
    return () => {
      current = false;
      image.removeAttribute("src");
    };
  }, [open, originalSrc, referrerPolicy, src]);

  useEffect(() => {
    if (
      !open ||
      analyticsAvailableImageCount === undefined ||
      analyticsEntrypoint === undefined ||
      analyticsImageSource === undefined
    )
      return;
    trackImageView({
      availableImageCount: analyticsAvailableImageCount,
      entrypoint: analyticsEntrypoint,
      imageSource: analyticsImageSource,
      view: "preview_dialog",
    });
  }, [analyticsAvailableImageCount, analyticsEntrypoint, analyticsImageSource, open]);

  useEffect(() => {
    if (!viewportNode) return;
    const updateSize = () => {
      const width = viewportNode.clientWidth;
      const height = viewportNode.clientHeight;
      if (width <= 0 || height <= 0) return;
      setViewportSize((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(viewportNode);
    return () => observer.disconnect();
  }, [viewportNode]);

  const handleSequenceKey = useEffectEvent((event: KeyboardEvent): boolean => {
    if (!hasNavigation) return false;
    const target = sequenceKeyTarget(event.key, imageIndex, imageCount);
    if (target === null) return false;
    showImage(target);
    return true;
  });

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      if (handleSequenceKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        closeOnSpace &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (event.code === "Space" || event.key === " " || event.key === "Spacebar")
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onOpenChange(false);
        return;
      }
      if (!showZoomControls || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        changeZoom("in");
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        changeZoom("out");
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        setManualLayoutZoom(null);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [closeOnSpace, onOpenChange, open, showZoomControls, changeZoom]);

  const handleDownload = () => {
    if (isDownloading || isCurrent?.() === false) return;
    if (onDownload) return onDownload();
    return downloadPreviewImage(
      materializeDownload ?? downloadAsset.materialize,
      materializeDownload ? undefined : downloadSrc,
      downloadFileName,
      isCurrent,
      setIsDownloading,
    );
  };

  const measureImage = (image: HTMLImageElement | null) => {
    if (!image) return;
    const { naturalHeight: height, naturalWidth: width } = image;
    if (height <= 0 || width <= 0) return;
    setNaturalImageSize((current) =>
      // Keep the same fitted box, scroll position and zoom when its pixels are upgraded.
      current && (showingOriginal || (current.height === height && current.width === width))
        ? current
        : { height, width },
    );
  };

  const handlePanStart = (event: PointerEvent<HTMLImageElement>) => {
    if (event.pointerType === "touch" || !imageOverflows || !viewportNode) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    panStateRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      scrollLeft: viewportNode.scrollLeft,
      scrollTop: viewportNode.scrollTop,
    };
  };

  const handlePanMove = (event: PointerEvent<HTMLImageElement>) => {
    const pan = panStateRef.current;
    if (!pan || !viewportNode || pan.pointerId !== event.pointerId) return;
    event.preventDefault();
    setPreviewScroll(
      viewportNode,
      pan.scrollLeft - (event.clientX - pan.clientX),
      pan.scrollTop - (event.clientY - pan.clientY),
    );
  };

  const handlePanEnd = (event: PointerEvent<HTMLImageElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panStateRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  };

  const handleDismiss = (event: MouseEvent<HTMLDivElement>) => {
    // The second click of the double click that opened the preview lands here; it is not a dismissal.
    if (event.detail > 1) return;
    if (event.target === event.currentTarget) onOpenChange(false);
  };

  const controlClassName =
    "pointer-events-auto flex size-10 cursor-interaction items-center justify-center rounded-full bg-token-editor-background/95 text-token-foreground shadow-md ring-1 ring-black/5 backdrop-blur-sm transition-transform hover:bg-token-menu-background hover:ring-token-focus-border focus:outline-none focus-visible:ring-1 focus-visible:ring-token-focus-border active:scale-95 disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <NodexDialog open={open} onOpenChange={onOpenChange}>
      <NodexDialogContent
        unstyledContent
        showCloseButton
        closeButtonAriaLabel={intl.formatMessage({
          id: "imageEditor.imagePreviewDialog.close",
          defaultMessage: "Close image preview",
        })}
        closeButtonClassName="pointer-events-auto top-(--window-content-actions-top,12px) right-3 z-20 flex size-10 items-center justify-center rounded-full bg-token-editor-background/95 p-0 text-token-foreground shadow-md ring-1 ring-black/5 backdrop-blur-sm transition-transform hover:bg-token-menu-background hover:ring-token-focus-border active:scale-95"
        closeIconClassName="icon-sm"
        aria-label={intl.formatMessage({
          id: "imageEditor.imagePreviewDialog.title",
          defaultMessage: "Image preview",
        })}
        aria-describedby={undefined}
        overlayClassName="!bg-black/90"
        className="pointer-events-none inset-0 top-0 left-0 h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 overflow-visible rounded-none bg-transparent p-0 shadow-none ring-0 backdrop-blur-none"
        finalFocus={finalFocus}
      >
        <NodexDialogTitle className="sr-only">
          {intl.formatMessage({
            id: "imageEditor.imagePreviewDialog.title",
            defaultMessage: "Image preview",
          })}
        </NodexDialogTitle>
        <NodexDialogDescription className="sr-only">
          {intl.formatMessage({
            id: "imageEditor.imagePreviewDialog.description",
            defaultMessage: "Preview of the selected image.",
          })}
        </NodexDialogDescription>

        <div
          className={cn(
            "pointer-events-auto relative flex size-full flex-col items-center justify-center pt-(--window-content-top,48px) pb-8",
            hasNavigation ? "px-16 sm:px-20" : "px-4 sm:px-8",
          )}
          onClick={handleDismiss}
        >
          {title || hasNavigation ? (
            <div
              aria-live="polite"
              className="pointer-events-none absolute top-(--window-content-actions-top,12px) left-1/2 z-10 flex h-10 max-w-[45%] -translate-x-1/2 items-center gap-2 text-sm text-white/80"
            >
              {title ? <span className="truncate">{title}</span> : null}
              {hasNavigation ? (
                <>
                  <span
                    aria-hidden="true"
                    className={cn("shrink-0 tabular-nums", title && "text-white/50")}
                  >
                    {`${imageIndex + 1} / ${imageCount}`}
                  </span>
                  <span className="sr-only">
                    {intl.formatMessage(
                      {
                        id: "imageEditor.imagePreviewDialog.position",
                        defaultMessage: "Image {position} of {count}",
                      },
                      { position: imageIndex + 1, count: imageCount },
                    )}
                  </span>
                </>
              ) : null}
            </div>
          ) : null}
          <div className="absolute top-(--window-content-actions-top,12px) right-[60px] z-10 flex items-center gap-2">
            {openIn ? (
              <NodexTooltip tooltipContent={openIn.label}>
                <button
                  type="button"
                  className={controlClassName}
                  aria-label={openIn.label}
                  onClick={() => {
                    openIn.open();
                    onOpenChange(false);
                  }}
                >
                  <OpenInIcon className="icon-xs" />
                </button>
              </NodexTooltip>
            ) : null}
            {onEditImage ? (
              <button
                type="button"
                className={controlClassName}
                aria-label={intl.formatMessage({
                  id: "imageEditor.imagePreviewDialog.edit",
                  defaultMessage: "Edit image",
                })}
                onClick={() => {
                  onEditImage();
                  onOpenChange(false);
                }}
              >
                <EditIcon className="icon-xs" />
              </button>
            ) : null}
            <button
              type="button"
              className={controlClassName}
              aria-label={intl.formatMessage({
                id: "imageEditor.imagePreviewDialog.download",
                defaultMessage: "Download image",
              })}
              disabled={isDownloading || !canDownload}
              onClick={() => void handleDownload()}
            >
              {isDownloading ? (
                <LoadingIcon className="icon-xs animate-spin" aria-hidden="true" />
              ) : (
                <DownloadIcon className="icon-xs" />
              )}
            </button>
          </div>

          {imageIndex > 0 ? (
            <button
              type="button"
              className={cn(controlClassName, "absolute top-1/2 left-3 z-10 -translate-y-1/2")}
              aria-label={intl.formatMessage({
                id: "imageEditor.imagePreviewDialog.previous",
                defaultMessage: "Previous image",
              })}
              onClick={() => showImage(imageIndex - 1)}
            >
              <BrowserBackIcon className="icon-sm" />
            </button>
          ) : null}
          {imageIndex < imageCount - 1 ? (
            <button
              type="button"
              className={cn(controlClassName, "absolute top-1/2 right-3 z-10 -translate-y-1/2")}
              aria-label={intl.formatMessage({
                id: "imageEditor.imagePreviewDialog.next",
                defaultMessage: "Next image",
              })}
              onClick={() => showImage(imageIndex + 1)}
            >
              <BrowserBackIcon className="icon-sm rotate-180" />
            </button>
          ) : null}

          <div
            key={`${imageId ?? ""}:${src}`}
            ref={setViewportNode}
            data-testid="image-preview-dismiss-area"
            className="flex min-h-0 w-full flex-1 items-start justify-start overflow-auto"
            onClick={handleDismiss}
          >
            {loading || (!showingOriginal && previewAsset.isLoading && !unavailable) ? (
              <div className="m-auto flex items-center gap-2 text-sm text-white/70" role="status">
                <LoadingIcon className="icon-xs animate-spin" aria-hidden="true" />
                {intl.formatMessage({
                  id: "imageEditor.imagePreviewDialog.loading",
                  defaultMessage: "Loading image…",
                })}
              </div>
            ) : unavailable || (!showingOriginal && previewAsset.isError) || loadFailed ? (
              <div
                className="m-auto flex flex-col items-center gap-3 text-sm text-white/70"
                role="alert"
              >
                <span>
                  {intl.formatMessage({
                    id: "imageEditor.imagePreviewDialog.unavailable",
                    defaultMessage: "Image unavailable",
                  })}
                </span>
                {unavailable ? null : (
                  <button
                    type="button"
                    className="rounded-full bg-white/10 px-3 py-1.5 text-white hover:bg-white/15 focus-visible:ring-1 focus-visible:ring-white focus-visible:outline-none"
                    onClick={() => {
                      setLoadFailed(false);
                      void previewAsset.refetch();
                    }}
                  >
                    {intl.formatMessage({
                      id: "imageEditor.imagePreviewDialog.retry",
                      defaultMessage: "Try again",
                    })}
                  </button>
                )}
              </div>
            ) : (
              <img
                src={displaySrc}
                alt={alt}
                draggable={false}
                referrerPolicy={referrerPolicy}
                className={cn(
                  "m-auto block max-w-none rounded-lg object-contain select-none",
                  imageOverflows ? "cursor-grab active:cursor-grabbing" : "max-h-full max-w-full",
                )}
                style={
                  imageSize === null
                    ? undefined
                    : {
                        height: imageSize.height,
                        width: imageSize.width,
                      }
                }
                onError={() => setLoadFailed(true)}
                // An image its thumbnail already decoded is complete before it first paints.
                ref={measureImage}
                onLoad={(event) => measureImage(event.currentTarget)}
                onPointerDown={handlePanStart}
                onPointerMove={handlePanMove}
                onPointerUp={handlePanEnd}
                onPointerCancel={handlePanEnd}
                onClick={(event) => event.stopPropagation()}
              />
            )}
          </div>

          {/* Zoom keeps its place at the bottom edge, with or without a filmstrip above it. */}
          {hasFilmstrip && sequence ? <ImageFilmstrip {...sequence} /> : null}
          {showZoomControls ? (
            <div
              className={cn(
                "pointer-events-auto z-10 flex items-center gap-1 rounded-full bg-token-editor-background/95 p-1 text-token-foreground shadow-md ring-1 ring-black/5 backdrop-blur-sm",
                hasFilmstrip ? "mt-3" : "mt-5",
              )}
            >
              <button
                type="button"
                className="flex size-9 cursor-interaction items-center justify-center rounded-full bg-token-foreground/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-token-focus-border disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={intl.formatMessage({
                  id: "imageEditor.imagePreviewDialog.zoomOut",
                  defaultMessage: "Zoom out image",
                })}
                disabled={!canZoomOut}
                onClick={() => changeZoom("out")}
              >
                <ImageZoomMinusIcon />
              </button>
              <div className="flex min-w-16 items-center justify-center px-2 text-center text-sm tabular-nums no-drag">
                {naturalImageSize ? <span>{`${Math.round(zoomPercent)}%`}</span> : null}
              </div>
              <button
                type="button"
                className="flex size-9 cursor-interaction items-center justify-center rounded-full bg-token-foreground/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-token-focus-border disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={intl.formatMessage({
                  id: "imageEditor.imagePreviewDialog.zoomIn",
                  defaultMessage: "Zoom in image",
                })}
                disabled={!canZoomIn}
                onClick={() => changeZoom("in")}
              >
                <PlusIcon className="icon-xs" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </NodexDialogContent>
    </NodexDialog>
  );
}
