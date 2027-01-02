import * as Effect from "effect/Effect";
import { nativeImage, type NativeImage } from "electron";
import { ElectronHiddenPageError, openElectronHiddenPage } from "./ElectronHiddenPage";

/** Runs in the hidden page. */
async function drawImage(source: string): Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")?.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * Decodes any image that a page can show. `nativeImage` reads only PNG and JPEG, so Chromium draws
 * it, in a page of its own that has no address and no one else's scripts.
 */
export const decodeWebImage = Effect.fn("ElectronWebImages.decode")(function* (image: {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}): Effect.fn.Return<NativeImage, ElectronHiddenPageError> {
  const source = `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`;
  const drawn = yield* openElectronHiddenPage({ viewport: { width: 1, height: 1 } }).pipe(
    Effect.flatMap((page) => page.evaluate(`(${drawImage.toString()})(${JSON.stringify(source)})`)),
    Effect.scoped,
  );
  const decoded = nativeImage.createFromDataURL(String(drawn));
  if (!decoded.isEmpty()) return decoded;
  return yield* new ElectronHiddenPageError({
    operation: "decode-image",
    cause: new Error("The image has no pixels"),
  });
});
