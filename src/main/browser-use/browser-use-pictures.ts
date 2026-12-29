import { z } from "zod";
import {
  areaOfView,
  type BrowserPageArea,
  type BrowserPagePictureRequest,
  type BrowserPageView,
} from "../browser/browser-page-pictures";
import type { NativeImage } from "../platform/electron/ElectronPictures";
import { BROWSER_USE_NATIVE_PIPE_MAX_FRAME_BYTES } from "./native-pipe-framing";

/** What the answer around a picture may take of its frame on the pipe. */
const ANSWER_BYTES = 4_096;
const LOWER_JPEG_QUALITIES = [60, 40, 20];

/** The page that the browser client wants a picture of. */
export interface PicturedPage {
  readonly readView: () => Promise<BrowserPageView>;
  readonly take: (request: BrowserPagePictureRequest) => Promise<NativeImage>;
}

const EncodingSchema = z.object({
  format: z.string().default("png"),
  quality: z.number().min(0).max(100).default(80),
});

const CaptureScreenshotSchema = EncodingSchema.extend({
  captureBeyondViewport: z.boolean().default(false),
  clip: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
      scale: z.number().finite().positive().default(1),
    })
    .optional(),
  optimizeForSpeed: z.boolean().default(false),
});

const StartScreencastSchema = EncodingSchema.extend({
  maxWidth: z.number().finite().optional(),
  maxHeight: z.number().finite().optional(),
});

function encodePicture(
  picture: NativeImage,
  { format, quality }: z.infer<typeof EncodingSchema>,
): string {
  if (format !== "png" && format !== "jpeg") {
    throw new Error(`Pictures of a page are "png" or "jpeg", not "${format}".`);
  }
  const attempts =
    format === "png"
      ? [() => picture.toPNG()]
      : [quality, ...LOWER_JPEG_QUALITIES.filter((lower) => lower < quality)].map(
          (attempt) => () => picture.toJPEG(attempt),
        );
  for (const encode of attempts) {
    const bytes = encode();
    const base64Length = Math.ceil(bytes.length / 3) * 4;
    if (base64Length > 0 && base64Length + ANSWER_BYTES <= BROWSER_USE_NATIVE_PIPE_MAX_FRAME_BYTES)
      return bytes.toString("base64");
  }
  throw new Error(
    `This picture is too large to send. Take a smaller part of the page${format === "png" ? ', or a "jpeg"' : ""}.`,
  );
}

/**
 * What to ask for to get all that a page shows, in the page's own scale. It shows itself smaller than
 * that when it is too wide for its phone, and larger when it is pinched, and then this is a part of it
 * like any other.
 */
const shownArea = (view: BrowserPageView): BrowserPageArea | null =>
  view.magnification === 1 ? null : areaOfView(view);

/** Answers the client's Page.captureScreenshot. */
export async function captureScreenshot(
  page: PicturedPage,
  commandParams: unknown,
): Promise<{ readonly data: string }> {
  const { captureBeyondViewport, clip, optimizeForSpeed, ...encoding } =
    CaptureScreenshotSchema.parse(commandParams ?? {});
  const take = async (area: BrowserPageArea | null, scale: number, asDrawn = false) => ({
    data: encodePicture(await page.take({ area, scale, asDrawn }), encoding),
  });
  // The client watches a page for codes to scan this way, several times a second.
  if (!clip && !captureBeyondViewport && optimizeForSpeed) return await take(null, 1, true);
  const view = await page.readView();
  if (!clip) {
    if (!captureBeyondViewport) return await take(shownArea(view), 1);
    const { height, width } = view.page;
    return await take({ x: 0, y: 0, width: width * view.zoom, height: height * view.zoom }, 1);
  }
  const { scale, ...area } = clip;
  if (captureBeyondViewport || view.width !== area.width || view.height !== area.height) {
    return await take(area, scale);
  }
  // The client means all that the page shows. Its clip can be from before the page scrolled, and it
  // counts in CSS pixels whatever the page's zoom is, so only its size and scale are of use.
  const picture = await page.take({ area: shownArea(view), scale });
  const pixels = (length: number) => Math.round(length * view.pixelRatio * scale);
  const size = { width: pixels(view.width), height: pixels(view.height) };
  return { data: encodePicture(picture.crop({ x: 0, y: 0, ...size }), encoding) };
}

/**
 * Takes the frame that opens the client's Page.startScreencast, which is how it takes most of its
 * pictures. Chromium fits all that a page shows into the size asked for, although that leaves out the
 * page's scrollbar, so its frames are a little narrow and positions read from them are off. In this
 * one a pixel is as large as the client expects, and with these parameters Chromium goes on in the
 * same size.
 */
export async function takeFirstFrame(
  page: PicturedPage,
  commandParams: Record<string, unknown> | undefined,
): Promise<{
  readonly frame: Record<string, unknown>;
  readonly commandParams: Record<string, unknown>;
}> {
  const { maxWidth, maxHeight, ...encoding } = StartScreencastSchema.parse(commandParams ?? {});
  const view = await page.readView();
  const fit = (most: number | undefined, length: number) =>
    most !== undefined && most > 0 ? most / (length * view.pixelRatio) : 1;
  const scale = Math.min(1, fit(maxWidth, view.width), fit(maxHeight, view.height));
  const picture = await page.take({ area: shownArea(view), scale });
  const { width, height } = picture.getSize();
  const density = (view.pixelRatio / view.zoom) * scale;
  return {
    frame: {
      data: encodePicture(picture, encoding),
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: width / density,
        deviceHeight: height / density,
        scrollOffsetX: view.x,
        scrollOffsetY: view.y,
        timestamp: Date.now() / 1_000,
      },
    },
    commandParams: { ...commandParams, maxWidth: width, maxHeight: height },
  };
}
