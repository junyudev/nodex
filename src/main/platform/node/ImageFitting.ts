/* @effect-diagnostics asyncFunction:off -- The image codec Adapter calls sharp's Promise APIs. */
import * as Layer from "effect/Layer";
import {
  AgentImageFitting,
  imageTooLargeToSend,
  unreadableImage,
  type FitPromptImage,
  type PromptImageBytes,
} from "../../agent-backend/AgentImageFitting";

// Takes a 48–50 MP phone photo and 8K UHD with room to spare, while bounding one unscaled 8-bit
// RGBA frame to about 400 MB. JPEG decodes shrink on load, so photos rarely come near it.
const INPUT_PIXEL_LIMIT = 100_000_000;
const MAX_FITTED_EDGE = 2048;
const SMALLER_EDGES = [1568, 1024, 768] as const;
const JPEG_QUALITIES = [85, 70] as const;

let sharpModule: Promise<typeof import("sharp")> | undefined;

async function fitWithSharp(
  image: PromptImageBytes,
  budgetBytes: number,
): Promise<PromptImageBytes | undefined> {
  const { default: sharp } = await (sharpModule ??= import("sharp").catch((cause: unknown) => {
    sharpModule = undefined;
    throw cause;
  }));
  // Decode the first frame at the largest output size. Reuse those pixels for every encode.
  const {
    data,
    info: { width, height, channels },
  } = await sharp(image.bytes, {
    limitInputPixels: INPUT_PIXEL_LIMIT,
    pages: 1,
  })
    .rotate()
    .resize({
      width: MAX_FITTED_EDGE,
      height: MAX_FITTED_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Direct calls can validate pixel readability without re-encoding an image.
  if (image.bytes.byteLength <= budgetBytes) return image;

  const longestEdge = Math.max(width, height);
  const edges = [longestEdge, ...SMALLER_EDGES.filter((edge) => edge < longestEdge)];
  const source = sharp(data, { raw: { width, height, channels } });
  for (const edge of edges) {
    const sized = source.clone().resize({ width: edge, height: edge, fit: "inside" });
    const png = await sized.clone().png().toBuffer();
    if (png.byteLength <= budgetBytes) return { mediaType: "image/png", bytes: png };

    const opaque = sized.flatten({ background: "#ffffff" });
    for (const quality of JPEG_QUALITIES) {
      const jpeg = await opaque.clone().jpeg({ quality }).toBuffer();
      if (jpeg.byteLength <= budgetBytes) return { mediaType: "image/jpeg", bytes: jpeg };
    }
  }
}

export const fitAgentImage: FitPromptImage = async (image, budgetBytes) => {
  const fitted = await fitWithSharp(image, budgetBytes).catch((cause: unknown) => {
    // sharp refuses an image over the pixel bound before decoding it: it is readable, just huge.
    if (cause instanceof Error && /pixel limit/iu.test(cause.message)) throw imageTooLargeToSend();
    throw unreadableImage(cause);
  });
  if (!fitted) throw imageTooLargeToSend();
  return fitted;
};

export const live = Layer.succeed(AgentImageFitting, { fit: fitAgentImage });
