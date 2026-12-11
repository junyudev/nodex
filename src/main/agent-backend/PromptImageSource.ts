import { lstat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBase64DataUrl } from "@nodex/agent-runtime/image-mime";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import { parseAssetSource } from "../../shared/assets";
import {
  IMAGE_SIZE_LIMIT_MESSAGE,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DATA_URL_LENGTH,
} from "../../shared/managed-assets";
import { unreadableImage } from "./AgentImageFitting";

export const imageExtensions = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
} satisfies Record<AgentPromptImage["mediaType"], string>;

const imageTypesByExtension = new Map<string, string>([
  ...Object.entries(imageExtensions).map(([type, extension]): [string, string] => [
    extension,
    type,
  ]),
  [".jpeg", "image/jpeg"],
]);

export const isNativePromptImageType = (
  mimeType: string,
): mimeType is AgentPromptImage["mediaType"] => Object.hasOwn(imageExtensions, mimeType);

/** Scratch directories used by chat picture exports, attachment transfers and message staging. */
const chatImageTempPrefixes = [
  "nodex-chat-picture-",
  "nodex-attachment-",
  "nodex-native-attachment-",
  "nodex-message-",
];

const pathIsWithin = (root: string, path: string) => {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
};

const isChatTempPath = (root: string, path: string) => {
  if (!pathIsWithin(root, path)) return false;
  const [directory, ...rest] = relative(root, path).split(sep);
  return (
    directory !== undefined &&
    rest.length > 0 &&
    chatImageTempPrefixes.some((prefix) => directory.startsWith(prefix))
  );
};

/** Check the written path and its physical location, including aliases into the Profile. */
export async function isPersonImageFile(
  path: string,
  ownedRoots: readonly string[],
): Promise<boolean> {
  const temporary = tmpdir();
  if (ownedRoots.some((root) => pathIsWithin(root, path)) || isChatTempPath(temporary, path))
    return false;

  const physicalPath = await realpath(path);
  const physical = (root: string) => realpath(root).catch(() => root);
  const [physicalTemp, physicalRoots] = await Promise.all([
    physical(temporary),
    Promise.all(ownedRoots.map(physical)),
  ]);
  return (
    !isChatTempPath(physicalTemp, physicalPath) &&
    !physicalRoots.some((root) => pathIsWithin(root, physicalPath))
  );
}

const validImageType = () => new Error("Attach a valid PNG, JPEG, GIF or WebP image");

type ResolvedPromptImage = {
  readonly mimeType: AgentPromptImage["mediaType"];
  readonly sizeBytes: number;
} & ({ readonly path: string } | { readonly base64: string });

/** Resolve image metadata while leaving on-disk originals in place. */
export async function resolvePromptImage(
  source: string,
  resolveAssetPath?: (fileName: string) => string,
  expected?: { readonly mimeType: string; readonly sizeBytes: number },
): Promise<ResolvedPromptImage> {
  if (expected && expected.sizeBytes > MAX_IMAGE_BYTES) throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
  if (source.startsWith("data:")) {
    if (source.length > MAX_IMAGE_DATA_URL_LENGTH) throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
    const parsed = parseBase64DataUrl(source);
    if (!parsed) throw expected ? unreadableImage() : validImageType();
    if (!isNativePromptImageType(parsed.mimeType)) throw validImageType();
    const sizeBytes = Buffer.byteLength(parsed.base64, "base64");
    if (sizeBytes > MAX_IMAGE_BYTES) throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
    if (
      !sizeBytes ||
      (expected && (sizeBytes !== expected.sizeBytes || parsed.mimeType !== expected.mimeType))
    )
      throw unreadableImage();
    return { base64: parsed.base64, mimeType: parsed.mimeType, sizeBytes };
  }

  const asset = parseAssetSource(source);
  let filePath: string;
  if (asset && !resolveAssetPath) throw unreadableImage();
  try {
    filePath =
      asset && resolveAssetPath
        ? resolveAssetPath(asset.fileName)
        : source.startsWith("file:")
          ? fileURLToPath(source)
          : source;
  } catch (cause) {
    throw unreadableImage(cause);
  }
  if (!isAbsolute(filePath)) throw new Error("Attach a local image file");
  const mimeType = expected?.mimeType ?? imageTypesByExtension.get(extname(filePath).toLowerCase());
  if (!mimeType || !isNativePromptImageType(mimeType)) throw validImageType();
  const info = await lstat(filePath).catch((cause: unknown) => {
    throw unreadableImage(cause);
  });
  if (!info.isFile()) throw unreadableImage();
  if (info.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
  if (!info.size || (expected && info.size !== expected.sizeBytes)) throw unreadableImage();
  return { path: filePath, mimeType, sizeBytes: info.size };
}
