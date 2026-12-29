import { EventEmitter } from "node:events";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, test } from "vite-plus/test";
import type {
  BrowserPageDrawing,
  BrowserSidebarPagePictureEvent,
} from "../../shared/browser-sidebar";
import type { BrowserPageSize } from "../../shared/browser/browser-page-viewport";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import type { NativeImage, PicturePiece } from "../platform/electron/ElectronPictures";
import {
  BROWSER_PAGE_NOT_DRAWN,
  BrowserPagePictures,
  divideBrowserPicture,
  placeInView,
} from "./browser-page-pictures";

const identity = {
  browserConversationId: "conversation-1",
  browserViewScopeId: "scope-1",
  browserTabId: "tab-1",
} as const;

/** A page of 100 × 100 CSS pixels at two pixels of the screen each, scrolled down by 40. */
const makePage = ({
  heldSize = null,
  shownScale = 1,
  drawing = { pageSize: { width: 100, height: 100 }, drawnSize: { width: 100, height: 100 } },
  scrollsTo = 40,
  refuses,
}: {
  /** The page has this size, and its window gives it that once it draws the page. */
  readonly heldSize?: BrowserPageSize | null;
  readonly shownScale?: number | null;
  readonly drawing?: BrowserPageDrawing | null;
  /** Where the page scrolls by itself while it is captured. */
  readonly scrollsTo?: number;
  /** What the debugger says instead of capturing the page. */
  readonly refuses?: string;
} = {}) => {
  const steps: unknown[] = [];
  let composed: { readonly pieces: readonly PicturePiece[]; readonly size: unknown } | null = null;
  let pageY = 40;
  // Nothing is there to capture until the page has drawn itself.
  let hasDrawn = false;
  let surface: BrowserPageSize = { width: 200, height: 200 };
  const contents = Object.assign(new EventEmitter(), {
    id: 101,
    isDestroyed: () => false,
    capturePage: async () => {
      if (!hasDrawn) throw new Error("Current display surface not available for capture");
      pageY = scrollsTo;
      return { isEmpty: (): boolean => false, getSize: () => surface };
    },
    insertCSS: async () => {
      steps.push("scrollbar kept");
      return "style-1";
    },
    removeInsertedCSS: async (key: string) => void steps.push({ removed: key }),
    debugger: {
      sendCommand: async (method: string, params?: Record<string, unknown>) => {
        if (method === "Page.getLayoutMetrics") {
          return {
            cssContentSize: { width: 100, height: 5_000 },
            cssLayoutViewport: { clientWidth: 100 },
            cssVisualViewport: { pageX: 0, pageY, clientWidth: 100, clientHeight: 100 },
            visualViewport: { clientWidth: 200 },
          };
        }
        throw new Error(`${method} is not for the debugger: ${JSON.stringify(params)}`);
      },
    },
  });
  const window = {
    id: 7,
    isDestroyed: () => false,
    setBackgroundThrottling: (allowed: boolean) => steps.push(allowed ? "asleep" : "awake"),
    send: (_channel: string, event: BrowserSidebarPagePictureEvent) => {
      steps.push(event.hold ? (event.hold.still ? "covered" : "uncovered") : "put back");
      if (heldSize) surface = { width: heldSize.width * 2, height: heldSize.height * 2 };
      if (event.hold && drawing) pictures.held(event.pictureId, drawing);
    },
  };
  const pictures = new BrowserPagePictures({
    pictures: {
      fromScreen: (_captured, scale, part) => {
        steps.push({ captured: scale, ...(part && { part }) });
        return {} as NativeImage;
      },
      compose: (size) => {
        const pieces: PicturePiece[] = [];
        composed = { pieces, size };
        return { add: (piece) => void pieces.push(piece), finish: () => ({}) as NativeImage };
      },
      toStill: (_captured, scale) => {
        steps.push({ still: scale });
        return new Uint8Array();
      },
    },
    findPage: () => ({
      contents: contents as unknown as BrowserWebContentsLike,
      heldSize,
      identity,
      shownScale,
      window: window as unknown as BrowserWebContentsLike,
    }),
    changed: () => undefined,
    capture: (_contents, { clip }) =>
      Effect.tryPromise(async () => {
        if (refuses) throw new Error(refuses);
        hasDrawn = true;
        steps.push(clip ?? "redraw");
        return Buffer.from("part").toString("base64");
      }),
  });
  return { composed: () => composed, contents, pictures, steps };
};

describe("BrowserPagePictures", () => {
  it.effect("takes what a page shows without moving it, as long as it shows large enough", () =>
    Effect.gen(function* () {
      const { pictures, steps } = makePage({ shownScale: 0.5 });
      yield* pictures.take(identity, { area: null, scale: 0.5 });
      yield* pictures.take(identity, { area: null, scale: 1, asDrawn: true });
      expect(steps).toEqual(
        [0.5, 1].flatMap((scale) => ["awake", "redraw", { captured: scale }, "asleep"]),
      );
    }),
  );

  it.effect("draws a page in its own size behind a still of it when it shows smaller", () =>
    Effect.gen(function* () {
      const { pictures, steps } = makePage({ shownScale: 0.5 });
      yield* pictures.take(identity, { area: null, scale: 1 });
      expect(steps).toEqual([
        "awake",
        "redraw",
        { still: 0.5 },
        "covered",
        "redraw",
        { captured: 1 },
        "put back",
        "asleep",
      ]);
    }),
  );

  it.effect("waits for the window to give a page the size it is held at", () =>
    Effect.gen(function* () {
      const { pictures, steps } = makePage({ heldSize: { width: 60, height: 90 } });
      const picture = pictures.take(identity, { area: null, scale: 1 });
      yield* picture;
      expect(steps.splice(0)).toEqual([
        "awake",
        "redraw",
        "redraw",
        { still: 1 },
        "covered",
        "redraw",
        { captured: 1 },
        "put back",
        "asleep",
      ]);
      yield* picture;
      expect(steps).toEqual(["awake", "redraw", { captured: 1 }, "asleep"]);
    }),
  );

  it.effect("takes an area that the page shows from what it shows, unless the page scrolls", () =>
    Effect.gen(function* () {
      const area = { x: 10, y: 60, width: 80, height: 50 };
      const resting = makePage();
      yield* resting.pictures.take(identity, { area, scale: 0.5 });
      expect(resting.steps).toEqual([
        "awake",
        "redraw",
        { captured: 0.5, part: { x: 20, y: 40, width: 160, height: 100 } },
        "asleep",
      ]);
      const scrolling = makePage({ scrollsTo: 90 });
      yield* scrolling.pictures.take(identity, { area, scale: 0.5 });
      expect(scrolling.steps).toEqual([
        "awake",
        "redraw",
        "redraw",
        { still: 1 },
        "covered",
        "redraw",
        { ...area, scale: 0.5 },
        "put back",
        "asleep",
      ]);
    }),
  );

  it.effect("keeps the space of a page's scrollbar while it takes parts beyond the view", () =>
    Effect.gen(function* () {
      const size = { width: 115, height: 100 };
      const { pictures, steps } = makePage({ drawing: { pageSize: size, drawnSize: size } });
      const area = { x: 0, y: 1_000, width: 100, height: 50 };
      yield* pictures.take(identity, { area, scale: 1 });
      yield* Effect.promise(() => Promise.resolve());
      expect(steps.slice(4)).toEqual([
        "scrollbar kept",
        "redraw",
        { ...area, scale: 1 },
        "put back",
        "asleep",
        { removed: "style-1" },
      ]);
    }),
  );

  it.effect("puts an area together from parts no larger than the page draws at once", () =>
    Effect.gen(function* () {
      const { composed, pictures, steps } = makePage({ shownScale: null });
      const area = { x: 10, y: 1_000, width: 80, height: 250 };
      yield* pictures.take(identity, { area, scale: 0.5 });
      expect(steps).toEqual([
        "awake",
        "uncovered",
        "redraw",
        { x: 10, y: 1_000, width: 80, height: 200, scale: 0.5 },
        { x: 10, y: 1_200, width: 80, height: 50, scale: 0.5 },
        "put back",
        "asleep",
      ]);
      expect(composed()).toMatchObject({
        size: { width: 80, height: 250 },
        pieces: [
          { x: 0, y: 0, width: 80, height: 200 },
          { x: 0, y: 200, width: 80, height: 50 },
        ],
      });
    }),
  );

  it.effect("puts the page back when its window never drew it, and takes the next picture", () =>
    Effect.gen(function* () {
      const { pictures, steps } = makePage({ shownScale: null, drawing: null });
      const first = yield* pictures
        .take(identity, { area: null, scale: 1 })
        .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
      const second = yield* pictures
        .take(identity, { area: null, scale: 1, withinMs: 8_000 })
        .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
      const tried = ["awake", "uncovered", "put back", "asleep"];
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual((yield* Fiber.join(first)).message, BROWSER_PAGE_NOT_DRAWN);
      expect(steps).toEqual([...tried, ...tried.slice(0, 2)]);
      yield* TestClock.adjust("3 seconds");
      assert.strictEqual((yield* Fiber.join(second)).message, BROWSER_PAGE_NOT_DRAWN);
      expect(steps).toEqual([...tried, ...tried]);
    }),
  );

  it.effect("gives up as soon as the page goes somewhere else, whatever has yet to answer", () =>
    Effect.gen(function* () {
      const { contents, pictures, steps } = makePage({ shownScale: null, drawing: null });
      const leaves = [["did-navigate"], ["did-fail-load", {}, -102, "", "", true]] as const;
      for (const [event, ...details] of leaves) {
        const taken = yield* pictures
          .take(identity, { area: null, scale: 1 })
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        contents.emit(event, ...details);
        expect((yield* Fiber.join(taken)).message).toContain("The page changed");
        expect(steps.splice(0)).toEqual(["awake", "uncovered", "put back", "asleep"]);
        expect(contents.listenerCount(event)).toBe(0);
      }
    }),
  );

  it.effect("tells a page that refuses its picture from one that has nothing drawn", () =>
    Effect.gen(function* () {
      const why = (page: ReturnType<typeof makePage>) =>
        page.pictures.take(identity, { area: null, scale: 1 }).pipe(
          Effect.flip,
          Effect.map(({ message }) => message),
        );
      expect(yield* why(makePage({ refuses: "Unable to capture screenshot" }))).toContain(
        "The page changed",
      );
      const empty = makePage();
      const { capturePage } = empty.contents;
      empty.contents.capturePage = async () => ({ ...(await capturePage()), isEmpty: () => true });
      expect(yield* why(empty)).toBe(BROWSER_PAGE_NOT_DRAWN);
    }),
  );
});

describe("placeInView", () => {
  /** What a page at 110 % shows 545.45 of its CSS pixels wide, on a screen of two pixels each. */
  const view = {
    x: 0,
    y: 400,
    width: 600 / 1.1,
    height: 800 / 1.1,
    page: { width: 600 / 1.1, height: 6_000 },
    layoutWidth: 600 / 1.1,
    magnification: 1,
    zoom: 1.1,
    pixelRatio: 2.2,
  };
  const shown = { x: 0, y: 440, width: 600, height: 800 };

  test.each([
    { area: shown, place: [0, 0, 1_200, 1_600] },
    { area: { x: 10.25, y: 500, width: 100.5, height: 20 }, place: [20.5, 120, 201, 40] },
  ])("finds $area on what the page shows", ({ area, place }) => {
    const [x, y, width, height] = place.map((length) => expect.closeTo(length) as number);
    expect(placeInView(area, view)).toEqual({ x, y, width, height });
  });

  test.each([
    { ...shown, y: 439 },
    { ...shown, height: 801 },
    { ...shown, x: -1 },
    { ...shown, width: 601 },
  ])("does not find $x,$y $width × $height, which reaches beyond it", (area) => {
    expect(placeInView(area, view)).toBeNull();
  });

  test("does not find anything on a page that a pinch enlarged", () => {
    expect(placeInView({ ...shown, height: 10 }, { ...view, magnification: 1.5 })).toBeNull();
  });
});

describe("divideBrowserPicture", () => {
  test.each([
    { area: { x: 0, y: 0, width: 584, height: 7_000 }, density: 1, most: [1_168, 1_624] },
    { area: { x: 33.4, y: 812.5, width: 843.33, height: 541 }, density: 3, most: [800, 700] },
    { area: { x: 5, y: 5, width: 0.2, height: 900 }, density: 0.27, most: [77, 100] },
  ])("covers $area once, in parts Chromium cuts to the pixel", ({ area, density, most }) => {
    const [width, height] = most as [number, number];
    const { size, parts } = divideBrowserPicture(area, density, { width, height });
    const covered = parts.reduce((sum, part) => sum + part.width * part.height, 0);
    expect(covered).toBe(size.width * size.height);
    for (const { clip, ...part } of parts) {
      expect(part.width).toBeLessThanOrEqual(width);
      expect(part.height).toBeLessThanOrEqual(height);
      expect([clip.width * density, clip.height * density].map(Math.round)).toEqual([
        part.width,
        part.height,
      ]);
      expect((clip.y - area.y) * density).toBeCloseTo(part.y);
    }
  });
});
