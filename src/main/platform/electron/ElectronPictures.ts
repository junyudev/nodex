import { nativeImage, type NativeImage } from "electron";
import { readPngColors, tagJpeg, tagPng } from "./picture-colors";

export type { NativeImage };

interface PictureSize {
  readonly width: number;
  readonly height: number;
}

interface PictureArea extends PictureSize {
  readonly x: number;
  readonly y: number;
}

/** A capture of one part of a larger picture. */
export interface PicturePiece extends PictureArea {
  readonly png: Buffer;
}

export interface ComposedPicture {
  readonly add: (piece: PicturePiece) => void;
  readonly finish: () => NativeImage;
}

export interface ElectronPictures {
  /**
   * Makes a picture of what was captured from the screen, or of a part of that, `scale` times as
   * large. A part may lie between the pixels.
   */
  readonly fromScreen: (captured: NativeImage, scale: number, part?: PictureArea) => NativeImage;
  /** Begins a picture of pieces from the screen that `captured` is from as well. */
  readonly compose: (size: PictureSize, captured: NativeImage) => ComposedPicture;
  /** Encodes what was captured from a screen, for that screen to show in the same colors. */
  readonly toStill: (captured: NativeImage, scale: number) => Uint8Array<ArrayBuffer>;
}

const BYTES_PER_PIXEL = 4;
/** A still is there for a moment only, but whoever looks at the page should not notice it. */
const STILL_QUALITY = 95;

const wholePixels = (length: number) => Math.max(1, Math.round(length));

const scaleDown = (captured: NativeImage, scale: number, size: PictureSize): NativeImage =>
  scale < 1
    ? captured.resize({
        width: wholePixels(size.width * scale),
        height: wholePixels(size.height * scale),
        quality: "best",
      })
    : captured;

function cut(captured: NativeImage, part: PictureArea): NativeImage {
  const whole = captured.getSize();
  const width = Math.min(whole.width, wholePixels(part.width));
  const height = Math.min(whole.height, wholePixels(part.height));
  const within = (from: number, most: number) => Math.max(0, Math.min(Math.round(from), most));
  return captured.crop({
    x: within(part.x, whole.width - width),
    y: within(part.y, whole.height - height),
    width,
    height,
  });
}

/** The colors of the screen that something was captured from. */
const readScreenColors = (captured: NativeImage) =>
  readPngColors(captured.crop({ x: 0, y: 0, width: 1, height: 1 }).toPNG());

/**
 * Pictures leave here in sRGB. A capture has the colors of the screen it was taken from, and a JPEG
 * does not say which those are, so on a wide-gamut screen everyone who reads it would see dull ones.
 */
export const electronPictures: ElectronPictures = {
  fromScreen: (captured, scale, part) => {
    const shown = part ? cut(captured, part) : captured;
    // Converting the colors costs more than scaling does, so it comes after.
    const picture = scaleDown(shown, scale, part ?? captured.getSize());
    return nativeImage.createFromBitmap(picture.toBitmap(), picture.getSize());
  },
  compose: (size, captured) => {
    const colors = readScreenColors(captured);
    const picture = Buffer.alloc(size.width * size.height * BYTES_PER_PIXEL);
    return {
      add: ({ x, y, width, height, png }) => {
        // Chromium leaves a capture that it had to cut without the colors of its screen.
        const isTagged = !colors || readPngColors(png) !== null;
        const piece = nativeImage.createFromBuffer(isTagged ? png : tagPng(png, colors));
        const actual = piece.getSize();
        if (actual.width !== width || actual.height !== height) {
          throw new Error(
            `Expected a piece of ${width} × ${height} pixels, but got ${actual.width} × ${actual.height}`,
          );
        }
        const pixels = piece.toBitmap();
        for (let row = 0; row < height; row += 1) {
          const from = row * width * BYTES_PER_PIXEL;
          const to = ((y + row) * size.width + x) * BYTES_PER_PIXEL;
          pixels.copy(picture, to, from, from + width * BYTES_PER_PIXEL);
        }
      },
      finish: () => nativeImage.createFromBitmap(picture, { ...size }),
    };
  },
  toStill: (captured, scale) => {
    const jpeg = scaleDown(captured, scale, captured.getSize()).toJPEG(STILL_QUALITY);
    const profile = readScreenColors(captured)?.iccProfile;
    return new Uint8Array(profile ? tagJpeg(jpeg, profile) : jpeg);
  },
};
