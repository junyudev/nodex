import { CHAT_IMAGE_MAX_BYTES } from "@nodex/agent-runtime/contracts";

/**
 * The largest image Nodex takes in, however it arrives: pasted, dropped, picked, handed over from
 * the Browser or sent to an Agent. Chats reference a person’s file and keep other originals when
 * they store a fitted copy.
 */
export const MAX_IMAGE_BYTES = CHAT_IMAGE_MAX_BYTES;
/** The longest data URL an image within {@link MAX_IMAGE_BYTES} takes: `data:image/webp;base64,…`. */
export const MAX_IMAGE_DATA_URL_LENGTH =
  "data:image/webp;base64,".length + 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
export const MAX_MANAGED_RESOURCE_BYTES = 64 * 1024 * 1024;

/** How a refused image is named to a person: the bound, in the units people read. */
export const MAX_IMAGE_SIZE_LABEL = "64 MB";
/** Why Main refuses an image over {@link MAX_IMAGE_BYTES}; the renderer words it per locale. */
export const IMAGE_SIZE_LIMIT_MESSAGE = `Images can be up to ${MAX_IMAGE_SIZE_LABEL}`;

export interface ManagedAssetUploadInput {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface ManagedImageSaveResult {
  readonly source: string;
  readonly fileName: string;
}

export interface ManagedCanvasImageMaterializationResult {
  readonly source: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly contentHash: string;
  readonly byteLength: number;
}

export interface ManagedResourceSaveResult {
  readonly source: string;
  readonly fileName: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
}

export interface ManagedAssetImageBytes {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface ManagedFolderManifestEntry {
  readonly path: string;
  readonly kind: "file" | "folder";
  readonly bytes?: number;
}

export interface ManagedFolderManifest {
  readonly rootName: string;
  readonly generatedAt: string;
  readonly maxEntries: number;
  readonly maxDepth: number;
  readonly truncated: boolean;
  readonly entries: ManagedFolderManifestEntry[];
}
