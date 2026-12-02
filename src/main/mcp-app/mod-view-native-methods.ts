import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { BrowserWindow } from "electron";
import { z } from "zod";
import type { AgentPluginFailure } from "../../shared/agent-plugins/ipc";
import { FILE_MAX_BYTES } from "../../shared/file-resources";
import { sanitizeNativeSaveFileName } from "../../shared/native-file-save";
import { ElectronClipboard } from "../platform/electron/ElectronClipboard";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { writeRegularFile } from "../platform/node/write-regular-file";

const MAX_CLIPBOARD_BYTES = 8 * 1024 * 1024;
const MAX_CLIPBOARD_PIXELS = 16 * 1024 * 1024;
const PNG_PREFIX = "data:image/png;base64,";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const clipboardInput = z.union([
  z.strictObject({
    image: z
      .string()
      .startsWith(PNG_PREFIX)
      .max(PNG_PREFIX.length + Math.ceil(MAX_CLIPBOARD_BYTES / 3) * 4),
  }),
  z.strictObject({ text: z.string().max(MAX_CLIPBOARD_BYTES) }),
]);

const mimeType = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u;
const saveFields = {
  suggestedName: z.string().trim().min(1).max(1024),
  mimeType: z.string().max(128).regex(mimeType).optional(),
};
const saveInput = z.union([
  z.strictObject({ ...saveFields, dataUrl: z.string().max(FILE_MAX_BYTES * 3 + 1024) }),
  z.strictObject({ ...saveFields, text: z.string().max(FILE_MAX_BYTES) }),
]);

function decodeBase64(value: string, maxBytes: number): Buffer | undefined {
  if (value.length > Math.ceil(maxBytes / 3) * 4) return;
  const decoded = Buffer.from(value, "base64");
  if (decoded.length > maxBytes || decoded.toString("base64") !== value) return;
  return decoded;
}

function decodeDataUrl(value: string): Buffer | undefined {
  const comma = value.indexOf(",");
  if (!value.startsWith("data:") || comma < 5 || comma > 1024) return;
  const header = value.slice(5, comma);
  const [type] = header.split(";", 1);
  if (type && !mimeType.test(type)) return;
  const payload = value.slice(comma + 1);
  if (/;base64$/i.test(header)) return decodeBase64(payload, FILE_MAX_BYTES);
  if (/%(?![\da-f]{2})/iu.test(payload)) return;
  const encoded = Buffer.from(payload, "utf8").toString("latin1");
  const decoded = Buffer.from(
    encoded.replace(/%([\da-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    "latin1",
  );
  if (decoded.length <= FILE_MAX_BYTES) return decoded;
}

function decodeClipboardPng(dataUrl: string): Buffer | undefined {
  const bytes = decodeBase64(dataUrl.slice(PNG_PREFIX.length), MAX_CLIPBOARD_BYTES);
  if (!bytes || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width && height && width * height <= MAX_CLIPBOARD_PIXELS) return bytes;
}

export const makeModViewNativeMethods = Effect.fnUntraced(function* ({
  documentsPath,
  windowFor,
}: {
  readonly documentsPath: string;
  readonly windowFor: (id: number) => BrowserWindow | null;
}) {
  const desktop = yield* ElectronDesktop;
  const clipboard = yield* ElectronClipboard;
  const clipboardInvalid = {
    code: "invalid_input",
    message: "Provide text or a valid PNG image within the clipboard size limit.",
  };
  const clipboardFailed = {
    code: "clipboard_failed",
    message: "Could not write to the clipboard.",
  };
  const saveInvalid = {
    code: "invalid_input",
    message: "Provide a file name and either text or a valid data URL within the file size limit.",
  };
  const saveFailed = { code: "save_failed", message: "Could not save the file." };

  const writeClipboard = Effect.fnUntraced(function* (params: unknown) {
    const input = clipboardInput.safeParse(params);
    if (!input.success) return yield* Effect.fail(clipboardInvalid);
    if ("text" in input.data) {
      const { text } = input.data;
      if (Buffer.byteLength(text) > MAX_CLIPBOARD_BYTES)
        return yield* Effect.fail(clipboardInvalid);
      yield* clipboard.writeText(text).pipe(Effect.mapError(() => clipboardFailed));
      return {};
    }
    const png = decodeClipboardPng(input.data.image);
    if (!png) return yield* Effect.fail(clipboardInvalid);
    const image = yield* Effect.try({
      try: () => clipboard.createImageFromBuffer(png),
      catch: () => clipboardInvalid,
    });
    yield* clipboard
      .writeImage(image)
      .pipe(
        Effect.mapError(({ reason }) =>
          reason === "invalid_payload" || reason === "too_large"
            ? clipboardInvalid
            : clipboardFailed,
        ),
      );
    return {};
  });

  const saveFile = Effect.fnUntraced(function* (
    windowId: number,
    params: unknown,
    assertCurrent: Effect.Effect<void, AgentPluginFailure>,
  ) {
    const input = saveInput.safeParse(params);
    if (!input.success) return yield* Effect.fail(saveInvalid);
    const { suggestedName } = input.data;
    const bytes =
      "text" in input.data
        ? Buffer.from(input.data.text, "utf8")
        : decodeDataUrl(input.data.dataUrl);
    if (!bytes || bytes.length > FILE_MAX_BYTES) return yield* Effect.fail(saveInvalid);
    const window = windowFor(windowId);
    if (!window) return yield* Effect.fail(saveFailed);
    const choice = yield* Effect.tryPromise({
      try: () =>
        desktop.dialog.showSaveDialog(window, {
          defaultPath: join(documentsPath, sanitizeNativeSaveFileName(suggestedName)),
        }),
      catch: () => saveFailed,
    });
    if (choice.canceled || !choice.filePath) return { status: "cancelled" } as const;
    yield* assertCurrent;
    const path = choice.filePath;
    yield* Effect.tryPromise({
      try: () => writeRegularFile(path, bytes),
      catch: () => saveFailed,
    });
    return { status: "saved" } as const;
  });

  return { writeClipboard, saveFile };
});
