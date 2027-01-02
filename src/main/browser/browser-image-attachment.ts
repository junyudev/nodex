import path from "node:path";
import { IMAGE_SIZE_LIMIT_MESSAGE, MAX_IMAGE_BYTES } from "../../shared/managed-assets";
import { isSupportedImageMimeType } from "../local-store/assets";

const tooLarge = () => new Error(IMAGE_SIZE_LIMIT_MESSAGE);

/** A page's session cannot read a `blob:` of it, and no page may have Nodex read a local file. */
const FETCHABLE_IMAGE_PROTOCOLS = new Set(["data:", "http:", "https:"]);

interface FetchBrowserImageInput {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  headers: Readonly<Record<string, string>>;
  sourceUrl: string;
}

export interface FetchedBrowserImage {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}

export function canFetchBrowserImage(sourceUrl: string): boolean {
  if (!URL.canParse(sourceUrl)) return false;
  const { protocol, username, password } = new URL(sourceUrl);
  return FETCHABLE_IMAGE_PROTOCOLS.has(protocol) && !username && !password;
}

function imageName(url: URL, mimeType: string): string {
  const candidate = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "")
    .replace(/[\u0000-\u001F\u007F/\\]/gu, "")
    .slice(0, 512);
  if (candidate) return candidate;
  const extension =
    mimeType === "image/jpeg"
      ? ".jpg"
      : mimeType === "image/png"
        ? ".png"
        : mimeType === "image/gif"
          ? ".gif"
          : mimeType === "image/webp"
            ? ".webp"
            : "";
  return `browser-image${extension}`;
}

async function readBoundedResponseBody(response: Response): Promise<Uint8Array> {
  const declaredLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
    throw tooLarge();
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw tooLarge();
    }
    return bytes;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    totalBytes += result.value.byteLength;
    if (totalBytes > MAX_IMAGE_BYTES) {
      await reader.cancel("Image exceeds attachment limit");
      throw tooLarge();
    }
    chunks.push(result.value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function fetchBrowserImage({
  fetch,
  headers,
  sourceUrl,
}: FetchBrowserImageInput): Promise<FetchedBrowserImage> {
  if (!canFetchBrowserImage(sourceUrl)) throw new Error("This image URL is not allowed");
  const url = new URL(sourceUrl);
  const response = await fetch(url.href, { headers });
  if (!response.ok) {
    throw new Error(`Image request failed with status ${response.status}`);
  }

  const mimeType =
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!isSupportedImageMimeType(mimeType)) {
    throw new Error("The selected resource is not a supported image");
  }
  const bytes = await readBoundedResponseBody(response);
  if (bytes.byteLength === 0) throw new Error("The selected image is empty");

  return {
    bytes,
    mimeType,
    name: path.basename(imageName(url, mimeType)),
  };
}
