/* @effect-diagnostics asyncFunction:off -- Real codec behavior is the Adapter contract. */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, test } from "vite-plus/test";
import { AGENT_IMAGE_LIMITS } from "../../agent-backend/AgentImageFitting";
import { fitAgentImage, validateAgentImage } from "./ImageFitting";

test("keeps an oversized screenshot as PNG when it fits at the longest edge", async () => {
  const budget = AGENT_IMAGE_LIMITS.imageBytes;
  const bytes = await sharp({
    create: { width: 3000, height: 1500, channels: 3, background: "#123456" },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();

  expect(bytes.length).toBeGreaterThan(budget);
  const directory = await mkdtemp(join(tmpdir(), "nodex-image-codec-"));
  try {
    const source = join(directory, "original.png");
    await writeFile(source, bytes);
    const fitted = await fitAgentImage(source, budget);
    expect(fitted).toMatchObject({ mediaType: "image/png", width: 2048, height: 1024 });
    expect(fitted.bytes.byteLength).toBeLessThanOrEqual(budget);
    expect(await sharp(fitted.bytes).metadata()).toMatchObject({
      format: "png",
      width: fitted.width,
      height: fitted.height,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each(["gif", "webp"] as const)(
  "fits only the first frame of an animated %s",
  async (format) => {
    const width = 96;
    const height = 64;
    const frameBytes = width * height * 3;
    const pixels = Buffer.concat([Buffer.alloc(frameBytes, 255), randomBytes(frameBytes)]);
    const bytes = await sharp(pixels, {
      raw: { width, height: height * 2, channels: 3, pageHeight: height },
    })
      .toFormat(format)
      .toBuffer();

    const budget = 1024;
    expect(bytes.length).toBeGreaterThan(budget);
    expect((await sharp(bytes).metadata()).pages).toBe(2);
    const fitted = await fitAgentImage(bytes, budget);
    expect(fitted.mediaType).toBe("image/png");
    expect(fitted.bytes.byteLength).toBeLessThanOrEqual(budget);
    const { data, info } = await sharp(fitted.bytes).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width, height });
    expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
  },
);

test("applies JPEG EXIF orientation without enlarging the image", async () => {
  const bytes = await sharp({
    create: { width: 120, height: 40, channels: 3, background: "#123456" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();

  const budget = 512;
  expect(bytes.length).toBeGreaterThan(budget);
  const fitted = await fitAgentImage(bytes, budget);
  expect(fitted.mediaType).toBe("image/png");
  expect(await sharp(fitted.bytes).metadata()).toMatchObject({
    format: "png",
    width: 40,
    height: 120,
  });
});

test("steps down when JPEG at the current edge exceeds the budget and flattens onto white", async () => {
  const width = 2048;
  const height = 1024;
  const noise = await sharp(randomBytes((width / 2) * height * 3), {
    raw: { width: width / 2, height, channels: 3 },
  })
    .png()
    .toBuffer();
  const bytes = await sharp({
    create: { width, height, channels: 4, background: "#00000000" },
  })
    .composite([{ input: noise, left: 0, top: 0 }])
    .png()
    .toBuffer();

  const budget = 400_000;
  const fitted = await fitAgentImage(bytes, budget);
  expect(fitted).toMatchObject({ mediaType: "image/jpeg", width: 1568, height: 784 });
  expect(fitted.bytes.byteLength).toBeLessThanOrEqual(budget);
  const { data, info } = await sharp(fitted.bytes).raw().toBuffer({ resolveWithObject: true });
  expect(info).toMatchObject({ width: 1568, height: 784, channels: 3 });
  expect([...data.subarray(-3)]).toEqual([255, 255, 255]);
});

test("refuses unreadable pixels even when validating a small image", async () => {
  await expect(validateAgentImage(Buffer.from("invalid image"))).rejects.toThrow(
    "An image can’t be read. Remove it or add it again.",
  );
});

test("refuses an image over the decode pixel bound as too large, not unreadable", async () => {
  const bytes = await sharp({
    create: { width: 10_001, height: 10_000, channels: 3, background: "#000000" },
  })
    .png()
    .toBuffer();

  expect(bytes.length).toBeLessThan(AGENT_IMAGE_LIMITS.imageBytes);
  await expect(validateAgentImage(bytes)).rejects.toThrow(
    "An image is too large to send to the Agent",
  );
});
