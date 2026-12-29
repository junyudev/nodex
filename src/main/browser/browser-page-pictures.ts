import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Rectangle } from "electron";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { z } from "zod";
import type {
  BrowserPageDrawing,
  BrowserSidebarPagePictureEvent,
  BrowserSidebarTabIdentity,
} from "../../shared/browser-sidebar";
import type { BrowserPageSize } from "../../shared/browser/browser-page-viewport";
import { safeSendToWebContents } from "../ipc-safe-send";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import type { ElectronPictures, NativeImage } from "../platform/electron/ElectronPictures";
import { keepWindowAwake } from "../platform/electron/WindowWakefulness";
import { onAnotherDocument } from "./browser-committed-page";
import type { BrowserPageEmulationRuntime } from "./browser-page-emulation";

const PAGE_PICTURE_CHANNEL = "browser-sidebar-page-picture";
/** A larger picture takes seconds, and no reader takes it in as a whole. */
const MOST_PIXELS = 40_000_000;
const LONGEST_SIDE = 32_767;
/** Any rule of the page's own comes before it. */
const SCROLLBAR_SPACE_CSS = ":where(:root) { scrollbar-gutter: stable }";

/** A part of a page in the page's own pixels, which are CSS pixels times its zoom. */
export interface BrowserPageArea extends BrowserPageSize {
  readonly x: number;
  readonly y: number;
}

export interface BrowserPagePictureRequest {
  /** Anywhere on the page, or null for all that it shows now. */
  readonly area: BrowserPageArea | null;
  /** How large the picture is on the screen the page is on: 1 has every pixel of the screen. */
  readonly scale: number;
  /** Takes a page that shows smaller than its own size as it is, however coarse that leaves it. */
  readonly asDrawn?: boolean;
  readonly withinMs?: number;
}

/** What a page shows of itself, in CSS pixels and without its scrollbars. */
export interface BrowserPageView extends BrowserPageArea {
  /** The page from end to end. */
  readonly page: BrowserPageSize;
  /** How wide the page lays itself out. A scrollbar beside it takes away from that. */
  readonly layoutWidth: number;
  /** How much larger than laid out a pinch makes the page show. */
  readonly magnification: number;
  readonly zoom: number;
  /** Pixels of the screen for each CSS pixel, as the page reads them from devicePixelRatio. */
  readonly pixelRatio: number;
}

export class BrowserPagePictureError extends Schema.TaggedError<BrowserPagePictureError>()(
  "BrowserPagePictureError",
  { message: Schema.String },
) {}

const pageChanged = () =>
  new BrowserPagePictureError({
    message: "The page changed before a picture of it could be taken. Try again.",
  });
export const BROWSER_PAGE_NOT_DRAWN =
  "The page did not draw itself in time for a picture. It may be busy or waiting for an answer in a dialog. Try again when it is ready.";
const pageNotDrawn = () => new BrowserPagePictureError({ message: BROWSER_PAGE_NOT_DRAWN });

type PageDebugger = Pick<NonNullable<BrowserWebContentsLike["debugger"]>, "sendCommand">;

const LayoutMetricsSchema = z.object({
  cssContentSize: z.object({ width: z.number(), height: z.number() }),
  cssLayoutViewport: z.object({ clientWidth: z.number() }),
  cssVisualViewport: z.object({
    pageX: z.number(),
    pageY: z.number(),
    clientWidth: z.number().positive(),
    clientHeight: z.number().positive(),
    scale: z.number().positive().default(1),
    zoom: z.number().positive().default(1),
  }),
  visualViewport: z.object({ clientWidth: z.number().positive() }),
});

/** Reads what a page shows of itself. One without a size shows nothing yet. */
export async function readBrowserPageView(port: PageDebugger): Promise<BrowserPageView> {
  const metrics = LayoutMetricsSchema.safeParse(await port.sendCommand("Page.getLayoutMetrics"));
  if (!metrics.success) throw pageNotDrawn();
  const { cssVisualViewport: css, visualViewport: device } = metrics.data;
  return {
    x: css.pageX,
    y: css.pageY,
    width: css.clientWidth,
    height: css.clientHeight,
    page: metrics.data.cssContentSize,
    layoutWidth: metrics.data.cssLayoutViewport.clientWidth,
    magnification: css.scale,
    zoom: css.zoom,
    pixelRatio: device.clientWidth / css.clientWidth,
  };
}

/** Pixels of the screen for each of the page's own. */
const densityOf = ({ pixelRatio, zoom }: BrowserPageView): number => pixelRatio / zoom;

/** All that a page shows of itself. */
export const areaOfView = ({ x, y, width, height, zoom }: BrowserPageView): BrowserPageArea => ({
  x: x * zoom,
  y: y * zoom,
  width: width * zoom,
  height: height * zoom,
});

/**
 * Where on a capture of a page an area of it is, in pixels of the screen. Null when the page does not
 * show all of the area.
 */
export function placeInView(area: BrowserPageArea, view: BrowserPageView): BrowserPageArea | null {
  if (view.magnification !== 1) return null;
  const density = densityOf(view);
  const shown = areaOfView(view);
  const place = {
    x: (area.x - shown.x) * density,
    y: (area.y - shown.y) * density,
    width: area.width * density,
    height: area.height * density,
  };
  // Half a pixel of the screen rounds to the same picture.
  const holds = (from: number, length: number, all: number) =>
    from > -0.5 && from + length < all * density + 0.5;
  return holds(place.x, place.width, shown.width) && holds(place.y, place.height, shown.height)
    ? place
    : null;
}

/** One capture of a picture: where it belongs in the picture, and what of the page it shows. */
export interface BrowserPicturePart extends BrowserPageArea {
  readonly clip: BrowserPageArea;
}

/**
 * Divides a picture of an area, with `density` pixels for each of the page's own, into captures. The
 * page draws only so many pixels at once, `most`, and a larger capture would repeat them.
 */
export function divideBrowserPicture(
  area: BrowserPageArea,
  density: number,
  most: BrowserPageSize,
): { readonly size: BrowserPageSize; readonly parts: readonly BrowserPicturePart[] } {
  const pixels = (length: number) => Math.max(1, Math.round(length * density));
  const size = { width: pixels(area.width), height: pixels(area.height) };
  const parts: BrowserPicturePart[] = [];
  for (let y = 0; y < size.height; y += most.height) {
    for (let x = 0; x < size.width; x += most.width) {
      const width = Math.min(most.width, size.width - x);
      const height = Math.min(most.height, size.height - y);
      parts.push({
        x,
        y,
        width,
        height,
        clip: {
          x: area.x + x / density,
          y: area.y + y / density,
          width: width / density,
          height: height / density,
        },
      });
    }
  }
  return { size, parts };
}

/** A page as it is when its picture is taken. */
export interface PicturedBrowserPage {
  readonly identity: BrowserSidebarTabIdentity;
  readonly contents: BrowserWebContentsLike;
  readonly window: BrowserWebContentsLike;
  /** The size the page is held at. Null while it takes that of its place. */
  readonly heldSize: BrowserPageSize | null;
  /** How large the page shows on screen, 1 being its own size. Null while it does not show. */
  readonly shownScale: number | null;
}

interface BrowserPagePicturesDeps {
  readonly pictures: ElectronPictures;
  readonly capture: BrowserPageEmulationRuntime["capture"];
  readonly findPage: (identity: BrowserSidebarTabIdentity) => PicturedBrowserPage | null;
  /** A picture of a page begins or is done. */
  readonly changed: (page: PicturedBrowserPage) => void;
}

/**
 * Takes pictures of pages for Agents, annotations and the clipboard.
 *
 * A picture never resizes a page, because a page answers another size with another layout. It never
 * shows on screen either: whatever has to happen to a page that someone is looking at happens behind
 * a still of it, which the page's window puts in its place.
 */
export class BrowserPagePictures {
  /** Pictures of one page wait for each other, since each may move the page to another place. */
  private readonly lanes = new WeakMap<BrowserWebContentsLike, Semaphore.Semaphore>();
  private readonly underWay = new Set<BrowserWebContentsLike>();
  private readonly holds = new Map<string, Deferred.Deferred<BrowserPageDrawing>>();

  constructor(private readonly deps: BrowserPagePicturesDeps) {}

  isTaking(contents: BrowserWebContentsLike): boolean {
    return this.underWay.has(contents);
  }

  /** The window has drawn the page the way its picture needs it. */
  held(pictureId: string, drawing: BrowserPageDrawing): void {
    const hold = this.holds.get(pictureId);
    if (hold) Deferred.doneUnsafe(hold, Effect.succeed(drawing));
  }

  take(
    identity: BrowserSidebarTabIdentity,
    request: BrowserPagePictureRequest,
  ): Effect.Effect<NativeImage, BrowserPagePictureError> {
    return this.findPage(identity).pipe(
      Effect.flatMap(({ contents }) => {
        const lane = this.lanes.get(contents) ?? Semaphore.makeUnsafe(1);
        this.lanes.set(contents, lane);
        return lane.withPermit(
          this.takeNow(identity, request).pipe(
            Effect.scoped,
            Effect.raceFirst(this.untilPageLeaves(contents)),
          ),
        );
      }),
      Effect.timeoutOrElse({
        duration: request.withinMs ?? "5 seconds",
        orElse: () => Effect.fail(pageNotDrawn()),
      }),
    );
  }

  private takeNow(
    identity: BrowserSidebarTabIdentity,
    { area, scale, asDrawn }: BrowserPagePictureRequest,
  ): Effect.Effect<NativeImage, BrowserPagePictureError, Scope.Scope> {
    return Effect.gen(
      function* (this: BrowserPagePictures) {
        const page = yield* this.findPage(identity);
        yield* this.keepAwake(page);
        // Only a capture beyond the view can show more detail than the screen.
        const view = scale <= 1 ? this.view(page, area, scale) : Effect.succeed(null);
        if (page.shownScale !== null && (asDrawn || page.shownScale >= scale)) {
          const picture = yield* view;
          if (picture) return picture;
        }
        const drawing = yield* this.hold(page);
        const { pageSize, drawnSize } = drawing;
        if (pageSize.width <= drawnSize.width && pageSize.height <= drawnSize.height) {
          const picture = yield* view;
          if (picture) return picture;
        }
        return yield* this.parts(page, area, scale, drawing);
      }.bind(this),
    );
  }

  private findPage(
    identity: BrowserSidebarTabIdentity,
  ): Effect.Effect<PicturedBrowserPage, BrowserPagePictureError> {
    return Effect.suspend(() => {
      const page = this.deps.findPage(identity);
      return page ? Effect.succeed(page) : Effect.fail(pageChanged());
    });
  }

  /** A page that goes somewhere else may leave whatever it was asked before that unanswered. */
  private untilPageLeaves(
    contents: BrowserWebContentsLike,
  ): Effect.Effect<never, BrowserPagePictureError> {
    return Effect.callback((resume) => {
      const stopHearing = onAnotherDocument(contents, () => {
        stopHearing();
        resume(Effect.fail(pageChanged()));
      });
      return Effect.sync(stopHearing);
    });
  }

  /** Has the page and its window draw even if nobody sees them. */
  private keepAwake(page: PicturedBrowserPage): Effect.Effect<void, never, Scope.Scope> {
    return Effect.acquireRelease(
      Effect.sync(() => {
        this.underWay.add(page.contents);
        this.deps.changed(page);
      }),
      () =>
        Effect.sync(() => {
          this.underWay.delete(page.contents);
          this.deps.changed(page);
        }),
    ).pipe(Effect.andThen(keepWindowAwake(page.window)));
  }

  /** Has the window draw the page in its own size until the Scope closes. */
  private hold({
    contents,
    identity,
    shownScale,
    window,
  }: PicturedBrowserPage): Effect.Effect<BrowserPageDrawing, BrowserPagePictureError, Scope.Scope> {
    return Effect.gen(
      function* (this: BrowserPagePictures) {
        const still = shownScale === null ? null : yield* this.still(contents, shownScale);
        const pictureId = randomUUID();
        const held = yield* Deferred.make<BrowserPageDrawing>();
        const tell = (hold: BrowserSidebarPagePictureEvent["hold"]) => {
          const event: BrowserSidebarPagePictureEvent = { ...identity, pictureId, hold };
          safeSendToWebContents(window, PAGE_PICTURE_CHANNEL, [event]);
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            this.holds.set(pictureId, held);
            tell({ still });
          }),
          () =>
            Effect.sync(() => {
              this.holds.delete(pictureId);
              tell(null);
            }),
        );
        return yield* Deferred.await(held);
      }.bind(this),
    );
  }

  /** The page as it is on screen, for its window to show in its place. */
  private still(
    contents: BrowserWebContentsLike,
    shownScale: number,
  ): Effect.Effect<Uint8Array<ArrayBuffer>, BrowserPagePictureError> {
    return this.capture(contents).pipe(
      Effect.flatMap((captured) =>
        this.attempt("still", async () => this.deps.pictures.toStill(captured, shownScale)),
      ),
    );
  }

  /**
   * What the page shows, or an area of that, without moving it. Null when the page does not show all
   * of the area, or its window has yet to give it the size it is held at.
   */
  private view(
    { contents, heldSize }: PicturedBrowserPage,
    area: BrowserPageArea | null,
    scale: number,
  ): Effect.Effect<NativeImage | null, BrowserPagePictureError> {
    return Effect.gen(
      function* (this: BrowserPagePictures) {
        const locate = this.measure(contents).pipe(
          Effect.map((view) => area && placeInView(area, view)),
        );
        const place = area ? yield* locate : null;
        if (area && !place) return null;
        const captured = yield* this.capture(contents);
        if (heldSize) {
          const density = densityOf(yield* this.measure(contents));
          const { width, height } = captured.getSize();
          // A fraction of a pixel may count as a whole one.
          const isDrawn = (pixels: number, held: number) => Math.abs(pixels - held * density) < 2;
          if (!isDrawn(width, heldSize.width) || !isDrawn(height, heldSize.height)) return null;
        }
        // The page may have scrolled meanwhile.
        if (place && !isDeepStrictEqual(place, yield* locate)) return null;
        return yield* this.attempt("scale", async () =>
          this.deps.pictures.fromScreen(captured, scale, place ?? undefined),
        );
      }.bind(this),
    );
  }

  private measure(
    contents: BrowserWebContentsLike,
  ): Effect.Effect<BrowserPageView, BrowserPagePictureError> {
    return this.attempt("measure", async () => {
      if (!contents.debugger) throw new Error("The page has no debugger");
      return await readBrowserPageView(contents.debugger);
    });
  }

  /**
   * What the page shows. A capture takes what the page last drew, which may be from before its latest
   * change, and of a page that has just arrived it takes nothing or never answers. Only the
   * debugger's own screenshot waits for the page to draw, so one that nobody keeps comes first.
   */
  private capture(
    contents: BrowserWebContentsLike,
    part?: Rectangle,
  ): Effect.Effect<NativeImage, BrowserPagePictureError> {
    const captured = this.attempt("capture", async () => {
      const image = await (part ? contents.capturePage(part) : contents.capturePage());
      if (image.isEmpty()) throw pageNotDrawn();
      return image;
    });
    return this.screenshot(contents, { format: "jpeg", quality: 1 }).pipe(Effect.andThen(captured));
  }

  /** An area that the page does not show at once, from captures of one part after another. */
  private parts(
    { contents, heldSize }: PicturedBrowserPage,
    wanted: BrowserPageArea | null,
    scale: number,
    { drawnSize, pageSize }: BrowserPageDrawing,
  ): Effect.Effect<NativeImage, BrowserPagePictureError, Scope.Scope> {
    return Effect.gen(
      function* (this: BrowserPagePictures) {
        const view = yield* this.measure(contents);
        const area = wanted ?? areaOfView(view);
        const screenDensity = densityOf(view);
        const { size, parts } = divideBrowserPicture(area, screenDensity * scale, {
          width: Math.max(1, Math.floor(drawnSize.width * screenDensity)),
          height: Math.max(1, Math.floor(drawnSize.height * screenDensity)),
        });
        const { width, height } = size;
        if (width * height > MOST_PIXELS || Math.max(width, height) > LONGEST_SIDE) {
          return yield* new BrowserPagePictureError({
            message: `This picture would have ${width} × ${height} pixels, which is too large. Take the page in several parts instead.`,
          });
        }
        if ((heldSize ?? pageSize).width / view.zoom - view.layoutWidth > 1) {
          yield* this.keepScrollbarSpace(contents);
        }
        const captured = yield* this.capture(contents, { x: 0, y: 0, width: 1, height: 1 });
        const picture = this.deps.pictures.compose(size, captured);
        for (const { clip, ...place } of parts) {
          const png = yield* this.screenshot(contents, {
            format: "png",
            captureBeyondViewport: true,
            clip: { ...clip, scale },
          });
          yield* this.attempt("add", async () => picture.add({ ...place, png }));
        }
        return picture.finish();
      }.bind(this),
    );
  }

  /**
   * Chromium hides the scrollbars of a page to capture beyond what it shows. The page would lay
   * itself out in the space of its own one, and look different from what everyone else sees of it.
   */
  private keepScrollbarSpace(
    contents: BrowserWebContentsLike,
  ): Effect.Effect<void, BrowserPagePictureError, Scope.Scope> {
    return Effect.acquireRelease(
      Effect.sync(() => contents.insertCSS(SCROLLBAR_SPACE_CSS)),
      (inserted) =>
        Effect.sync(() => {
          // A page that is gone took its styles along.
          inserted.then((key) => contents.removeInsertedCSS(key)).catch(() => undefined);
        }),
    ).pipe(
      Effect.flatMap((inserted) => this.attempt("scrollbar", () => inserted)),
      Effect.asVoid,
    );
  }

  /** The debugger's own picture of a page, which it has the page draw first. */
  private screenshot(
    contents: BrowserWebContentsLike,
    params: Record<string, unknown>,
  ): Effect.Effect<Buffer, BrowserPagePictureError> {
    const taken = this.deps.capture(contents, { ...params, optimizeForSpeed: true });
    return this.explain("screenshot", taken).pipe(
      Effect.flatMap((data) =>
        data === null ? Effect.fail(pageChanged()) : Effect.succeed(Buffer.from(data, "base64")),
      ),
    );
  }

  private attempt<A>(
    step: string,
    run: () => Promise<A>,
  ): Effect.Effect<A, BrowserPagePictureError> {
    return this.explain(step, Effect.tryPromise(run));
  }

  /**
   * A page that is busy leaves a step without an answer. One that refuses it is on its way somewhere
   * else or gone, which its events may tell only a moment later. The exact reason is for the log.
   */
  private explain<A>(
    step: string,
    work: Effect.Effect<A, Cause.UnknownError>,
  ): Effect.Effect<A, BrowserPagePictureError> {
    return work.pipe(
      Effect.tapError(({ cause }) =>
        Effect.logDebug("Taking a picture of a page failed").pipe(
          Effect.annotateLogs({ step, error: String(cause) }),
        ),
      ),
      Effect.mapError(({ cause }) =>
        cause instanceof BrowserPagePictureError ? cause : pageChanged(),
      ),
    );
  }
}
