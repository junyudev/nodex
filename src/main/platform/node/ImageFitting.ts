/* @effect-diagnostics asyncFunction:off -- The image codec Adapter calls sharp's Promise APIs. */
import * as Layer from "effect/Layer";
import {
  AgentImageFitting,
  imageTooLargeToSend,
  unreadableImage,
  type FittedPromptImage,
  type FitPromptImage,
} from "../../agent-backend/AgentImageFitting";

// Takes a 48–50 MP phone photo and 8K UHD with room to spare, while bounding one unscaled 8-bit
// RGBA frame to about 400 MB. JPEG decodes shrink on load, so photos rarely come near it.
const INPUT_PIXEL_LIMIT = 100_000_000;
const MAX_FITTED_EDGE = 2048;
const SMALLER_EDGES = [1568, 1024, 768] as const;
const JPEG_QUALITIES = [85, 70] as const;

let sharpModule: Promise<typeof import("sharp")> | undefined;

const loadSharp = () =>
  (sharpModule ??= import("sharp").catch((cause: unknown) => {
    sharpModule = undefined;
    throw cause;
  }));

const decode = (sharp: (typeof import("sharp"))["default"], source: string | Uint8Array) =>
  // Decode the first frame at the largest output size. Reuse those pixels for every encode.
  sharp(source, {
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

const throwImageFailure = (cause: unknown): never => {
  if (cause instanceof Error && /pixel limit/iu.test(cause.message)) throw imageTooLargeToSend();
  throw unreadableImage(cause);
};

const fitWithSharp = async (
  input: string | Uint8Array,
  budgetBytes: number,
): Promise<FittedPromptImage | undefined> => {
  const { default: sharp } = await loadSharp();
  const {
    data,
    info: { width, height, channels },
  } = await decode(sharp, input);
  const longestEdge = Math.max(width, height);
  const edges = [longestEdge, ...SMALLER_EDGES.filter((edge) => edge < longestEdge)];
  const source = sharp(data, { raw: { width, height, channels } });
  for (const edge of edges) {
    const sized = source.clone().resize({ width: edge, height: edge, fit: "inside" });
    const png = await sized.clone().png().toBuffer({ resolveWithObject: true });
    if (png.data.byteLength <= budgetBytes)
      return {
        mediaType: "image/png",
        bytes: png.data,
        width: png.info.width,
        height: png.info.height,
      };

    const opaque = sized.flatten({ background: "#ffffff" });
    for (const quality of JPEG_QUALITIES) {
      const jpeg = await opaque.clone().jpeg({ quality }).toBuffer({ resolveWithObject: true });
      if (jpeg.data.byteLength <= budgetBytes)
        return {
          mediaType: "image/jpeg",
          bytes: jpeg.data,
          width: jpeg.info.width,
          height: jpeg.info.height,
        };
    }
  }
};

export const fitAgentImage: FitPromptImage = async (source, budgetBytes) => {
  const fitted = await fitWithSharp(source, budgetBytes).catch(throwImageFailure);
  if (!fitted) throw imageTooLargeToSend();
  return fitted;
};

export const validateAgentImage = (bytes: Uint8Array) =>
  loadSharp()
    .then(({ default: sharp }) => decode(sharp, bytes))
    .then(() => undefined, throwImageFailure);

export const live = Layer.succeed(AgentImageFitting, {
  fit: fitAgentImage,
  validate: validateAgentImage,
});
