import { inflateSync } from "node:zlib";

/** What the colors of an encoded picture mean. One that does not say has those of sRGB. */
export interface PictureColors {
  /** The chunks that say so in a PNG. */
  readonly pngChunks: Buffer;
  readonly iccProfile: Buffer | null;
}

/** Where a PNG says what its colors mean: behind its signature and its first chunk, IHDR. */
const PNG_COLORS_OFFSET = 33;
const PNG_COLOR_CHUNKS = new Set(["cHRM", "cICP", "gAMA", "iCCP", "sRGB"]);

/** Where a JPEG says it, right behind its signature, in one or more APP2 segments. */
const JPEG_COLORS_OFFSET = 2;
const JPEG_PROFILE_NAME = Buffer.from("ICC_PROFILE\0", "latin1");
const JPEG_PROFILE_PART_BYTES = 65_519;

const insert = (bytes: Buffer, offset: number, added: readonly Buffer[]): Buffer =>
  Buffer.concat([bytes.subarray(0, offset), ...added, bytes.subarray(offset)]);

export function readPngColors(png: Buffer): PictureColors | null {
  const chunks: Buffer[] = [];
  let iccProfile: Buffer | null = null;
  for (let start = PNG_COLORS_OFFSET; start + 8 <= png.length;) {
    const type = png.toString("latin1", start + 4, start + 8);
    if (type === "IDAT") break;
    const end = start + 12 + png.readUInt32BE(start);
    if (PNG_COLOR_CHUNKS.has(type)) chunks.push(png.subarray(start, end));
    if (type === "iCCP") {
      const data = png.subarray(start + 8, end - 4);
      // The profile's name ends with a zero, and one byte says how the profile is compressed. PNG
      // knows a single way.
      iccProfile = inflateSync(data.subarray(data.indexOf(0) + 2));
    }
    start = end;
  }
  return chunks.length > 0 ? { pngChunks: Buffer.concat(chunks), iccProfile } : null;
}

export function tagPng(png: Buffer, { pngChunks }: PictureColors): Buffer {
  return insert(png, PNG_COLORS_OFFSET, [pngChunks]);
}

export function tagJpeg(jpeg: Buffer, profile: Buffer): Buffer {
  const count = Math.ceil(profile.length / JPEG_PROFILE_PART_BYTES);
  const segments = Array.from({ length: count }, (_, index) => {
    const start = index * JPEG_PROFILE_PART_BYTES;
    const part = profile.subarray(start, start + JPEG_PROFILE_PART_BYTES);
    const place = Buffer.from([index + 1, count]);
    const marker = Buffer.from([0xff, 0xe2, 0, 0]);
    marker.writeUInt16BE(2 + JPEG_PROFILE_NAME.length + place.length + part.length, 2);
    return Buffer.concat([marker, JPEG_PROFILE_NAME, place, part]);
  });
  return insert(jpeg, JPEG_COLORS_OFFSET, segments);
}
