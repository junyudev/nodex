/** Fewest images a filmstrip is worth: between two, the arrows already reach everything. */
export const FILMSTRIP_MINIMUM_IMAGES = 3;

export const FILMSTRIP_THUMBNAIL_WIDTH_PX = 64;
export const FILMSTRIP_THUMBNAIL_HEIGHT_PX = 48;
export const FILMSTRIP_GAP_PX = 8;
/** Room at both ends, where the strip fades out, so the first and last images can rest clear. */
export const FILMSTRIP_INSET_PX = 24;

const STRIDE_PX = FILMSTRIP_THUMBNAIL_WIDTH_PX + FILMSTRIP_GAP_PX;
/** Images read ahead of each end, so an ordinary scroll reaches pictures rather than slots. */
const OVERSCAN = 6;
/** The widest strip assumed before it is measured. */
const UNMEASURED_VIEWPORT_PX = 1280;

export interface FilmstripViewport {
  readonly scrollLeft: number;
  readonly width: number;
}

/** Slots from `start` up to, not including, `end`. */
export interface FilmstripRange {
  readonly start: number;
  readonly end: number;
}

function filmstripContentWidth(count: number): number {
  return FILMSTRIP_INSET_PX * 2 + Math.max(count * STRIDE_PX - FILMSTRIP_GAP_PX, 0);
}

/** Where the strip rests with an image in its middle, or as near as its ends allow. */
export function filmstripScrollLeft(index: number, count: number, width: number): number {
  const center = FILMSTRIP_INSET_PX + index * STRIDE_PX + FILMSTRIP_THUMBNAIL_WIDTH_PX / 2;
  const furthest = Math.max(filmstripContentWidth(count) - width, 0);
  return Math.min(Math.max(center - width / 2, 0), furthest);
}

/** The images near enough to the strip's viewport to be read; the rest stay empty slots. */
export function filmstripRange(viewport: FilmstripViewport, count: number): FilmstripRange {
  const first = Math.floor((viewport.scrollLeft - FILMSTRIP_INSET_PX) / STRIDE_PX);
  const last = Math.floor((viewport.scrollLeft + viewport.width - FILMSTRIP_INSET_PX) / STRIDE_PX);
  return {
    start: Math.min(Math.max(first - OVERSCAN, 0), count),
    end: Math.min(Math.max(last + 1 + OVERSCAN, 0), count),
  };
}

/** The images read before the strip has been laid out, around the one it opens on. */
export function initialFilmstripRange(index: number, count: number): FilmstripRange {
  const width = UNMEASURED_VIEWPORT_PX;
  return filmstripRange({ scrollLeft: filmstripScrollLeft(index, count, width), width }, count);
}
