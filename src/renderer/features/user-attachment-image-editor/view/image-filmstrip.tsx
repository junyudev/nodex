import { useIntl } from "@/lib/i18n";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type WheelEvent,
} from "react";
import { ImageIcon } from "@/components/shared/icons";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

import {
  FILMSTRIP_GAP_PX,
  FILMSTRIP_INSET_PX,
  FILMSTRIP_THUMBNAIL_HEIGHT_PX,
  FILMSTRIP_THUMBNAIL_WIDTH_PX,
  filmstripRange,
  filmstripScrollLeft,
  initialFilmstripRange,
} from "../model/image-filmstrip";

/**
 * The images a viewer moves between, in order, and the one it shows. The surface that owns them
 * reads each one where it lives, so it also renders their thumbnails, asked for only near the
 * part of the filmstrip on screen.
 */
export interface ImageSequence {
  readonly images: readonly { readonly id: string; readonly name: string }[];
  readonly index: number;
  readonly onSelect: (index: number) => void;
  /** Usually an `ImageSequenceThumbnail` over whatever reads the image. */
  readonly renderThumbnail: (index: number) => ReactNode;
}

/** One image of a sequence, small. Until it is read its slot stays quietly empty. */
export function ImageSequenceThumbnail({
  src,
  failed = false,
}: {
  readonly src: string | null;
  readonly failed?: boolean;
}) {
  const [undecodable, setUndecodable] = useState<string | null>(null);
  if (failed || (src && src === undecodable))
    return <ImageIcon className="icon-xs shrink-0 text-white/40" aria-hidden="true" />;
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      // A tall screenshot is recognized by its top.
      className="size-full object-cover object-top"
      onError={() => setUndecodable(src)}
    />
  );
}

function scrollFilmstrip(strip: HTMLElement, left: number, smooth: boolean) {
  // A jump past what is on screen would only sweep through images nobody asked to see.
  if (smooth && Math.abs(left - strip.scrollLeft) <= strip.clientWidth)
    strip.scrollTo({ left, behavior: "smooth" });
  else strip.scrollLeft = left;
}

/** A wheel that only turns one way still moves the strip, which only scrolls sideways. */
function scrollFilmstripByWheel(event: WheelEvent<HTMLElement>) {
  if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
  const strip = event.currentTarget;
  const unit =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? strip.clientWidth
        : 1;
  strip.scrollLeft += event.deltaY * unit;
}

/**
 * Every image of a viewer's sequence at a glance. Scrolling only looks around; choosing a
 * thumbnail shows its image, and whichever way the image changes the strip brings it to the middle.
 */
export function ImageFilmstrip({ images, index, onSelect, renderThumbnail }: ImageSequence) {
  const intl = useIntl();
  const reducedMotion = useResolvedReducedMotion();
  const stripRef = useRef<HTMLDivElement | null>(null);
  const count = images.length;
  const [range, setRange] = useState(() => initialFilmstripRange(index, count));

  const readAround = (strip: HTMLElement) => {
    // Before layout, as in a window that is not shown yet, the opening range holds.
    if (strip.clientWidth === 0) return;
    const next = filmstripRange({ scrollLeft: strip.scrollLeft, width: strip.clientWidth }, count);
    setRange((current) =>
      current.start === next.start && current.end === next.end ? current : next,
    );
  };
  const settle = useEffectEvent((strip: HTMLElement) => {
    scrollFilmstrip(strip, filmstripScrollLeft(index, count, strip.clientWidth), false);
    readAround(strip);
  });

  // The strip first gets its size here, and keeps its image in the middle as the window changes.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => settle(strip));
    observer.observe(strip);
    return () => observer.disconnect();
  }, []);

  const opened = useRef(false);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const smooth = opened.current && !reducedMotion;
    opened.current = true;
    scrollFilmstrip(strip, filmstripScrollLeft(index, count, strip.clientWidth), smooth);
    // Focus inside the strip follows the image, which is the strip's one tab stop.
    if (strip.contains(document.activeElement))
      strip.querySelector<HTMLElement>("[aria-current='true']")?.focus({ preventScroll: true });
  }, [index, count, reducedMotion]);

  return (
    <div
      ref={stripRef}
      role="group"
      aria-label={intl.formatMessage({
        id: "imageEditor.imageFilmstrip.images",
        defaultMessage: "Images",
      })}
      data-image-filmstrip=""
      className="pointer-events-auto z-10 mt-2 max-w-full shrink-0 overflow-x-auto overflow-y-hidden py-1 [mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)] [scrollbar-width:none] [@media(max-height:479px)]:hidden"
      onScroll={(event) => readAround(event.currentTarget)}
      onWheel={scrollFilmstripByWheel}
    >
      <div
        className="flex w-max"
        style={{ gap: FILMSTRIP_GAP_PX, paddingInline: FILMSTRIP_INSET_PX }}
      >
        {images.map((image, at) => (
          <button
            key={image.id}
            type="button"
            aria-current={at === index ? "true" : undefined}
            aria-label={intl.formatMessage(
              {
                id: "imageEditor.imageFilmstrip.image",
                defaultMessage: "{name}, {position} of {count}",
              },
              { name: image.name, position: at + 1, count },
            )}
            tabIndex={at === index ? 0 : -1}
            className={cn(
              // Only the image dims: a see-through slot would show the app behind the viewer.
              "flex shrink-0 cursor-interaction items-center justify-center overflow-hidden rounded-md bg-gray-800",
              at === index
                ? "outline-2 outline-offset-2 outline-white/90 focus-visible:outline-token-focus-border"
                : "outline-none *:opacity-50 hover:*:opacity-100",
            )}
            style={{ width: FILMSTRIP_THUMBNAIL_WIDTH_PX, height: FILMSTRIP_THUMBNAIL_HEIGHT_PX }}
            onClick={() => onSelect(at)}
          >
            {/* The image on screen keeps its thumbnail wherever the strip is, and with it its bytes. */}
            {at === index || (at >= range.start && at < range.end) ? renderThumbnail(at) : null}
          </button>
        ))}
      </div>
    </div>
  );
}
