import { LruCache } from "./lru-cache";
import { getIntl } from "@/lib/i18n";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_SIZE_LABEL,
  MAX_MANAGED_RESOURCE_BYTES,
  type ManagedResourceSaveResult,
} from "../../shared/managed-assets";
import { parseAssetSource } from "../../shared/assets";
import { buildAppFilesystemUrl, isAbsoluteAppFilesystemPath } from "../../shared/app-protocol";
import { parseLocalImagePath } from "../../shared/image-source";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";

export interface UploadedResourceAssetResponse {
  source: string;
  name: string;
  mimeType: string;
  bytes: number;
}

export type ManagedAssetPathResolver = (source: string) => string | null;

const managedAssetDisplayUrlCache = new LruCache<string, string>(256);

const saveImageAssetCommand = defineRendererCommand({
  key: "asset.image.save",
  channel: "asset:image:save",
  authority: "main",
  owner: "ManagedAssets",
  protocol: { kind: "returned_value" },
});

const saveResourceAssetCommand = defineRendererCommand({
  key: "asset.resource.save",
  channel: "asset:resource:save",
  authority: "main",
  owner: "ManagedAssets",
  protocol: { kind: "returned_value" },
});

function resolveManagedAssetPathFromPreload(source: string): string | null {
  if (typeof window === "undefined") return null;
  return window.api?.resolveManagedAssetPath?.(source) ?? null;
}

export function clearManagedAssetDisplayUrlCache(): void {
  managedAssetDisplayUrlCache.clear();
}

export function resolveAssetSourceToDisplayUrl(
  source: string,
  resolveManagedAssetPath: ManagedAssetPathResolver = resolveManagedAssetPathFromPreload,
): string | null {
  if (!parseAssetSource(source)) return source;

  // The resolver checks current access. Memoize URL encoding after the check.
  const localPath = resolveManagedAssetPath(source)?.trim() ?? "";
  if (!localPath || !isAbsoluteAppFilesystemPath(localPath)) return null;

  const cached = managedAssetDisplayUrlCache.get(localPath);
  if (cached) return cached;
  const displayUrl = buildAppFilesystemUrl(localPath);
  managedAssetDisplayUrlCache.set(localPath, displayUrl);
  return displayUrl;
}

/**
 * Where an image source displays from on this computer: a file path or a managed asset through
 * the app's file transport, any other source as written.
 */
export function resolveLocalImageDisplayUrl(source: string): string | null {
  const localPath = parseLocalImagePath(source);
  return localPath ? buildAppFilesystemUrl(localPath) : resolveAssetSourceToDisplayUrl(source);
}

function fileToUploadInput(file: File, bytes: Uint8Array) {
  return {
    name: file.name,
    mimeType: file.type,
    bytes,
  };
}

export async function uploadImageAsset(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error(
      getIntl().formatMessage(
        { id: "lib.assets.imageLimit", defaultMessage: "Images can be up to {limit}" },
        { limit: MAX_IMAGE_SIZE_LABEL },
      ),
    );
  }
  const result = await invokePlainCommand(
    saveImageAssetCommand,
    fileToUploadInput(file, new Uint8Array(await file.arrayBuffer())),
  );
  return result.source;
}

function toUploadedResourceAssetResponse(
  result: ManagedResourceSaveResult,
): UploadedResourceAssetResponse {
  return {
    source: result.source,
    name: result.name,
    mimeType: result.mimeType,
    bytes: result.bytes,
  };
}

export async function uploadResourceAsset(file: File): Promise<UploadedResourceAssetResponse> {
  if (file.size > MAX_MANAGED_RESOURCE_BYTES) {
    throw new Error(
      getIntl().formatMessage({
        id: "lib.assets.resourceLimit",
        defaultMessage: "Resource exceeds 64MB upload limit",
      }),
    );
  }
  return toUploadedResourceAssetResponse(
    await invokePlainCommand(
      saveResourceAssetCommand,
      fileToUploadInput(file, new Uint8Array(await file.arrayBuffer())),
    ),
  );
}

export async function resolveManagedAssetPath(source: string): Promise<string | null> {
  const resolved = await invokeRendererQuery("asset:resolve-path", source);
  return resolved?.trim() || null;
}

export function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        reader.error ??
          new Error(
            getIntl().formatMessage({
              id: "lib.assets.assetReadFailed",
              defaultMessage: "Asset read failed",
            }),
          ),
      );
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }
      reject(new Error("Asset reader returned a non-string result"));
    };
    reader.readAsDataURL(blob);
  });
}

export async function readManagedImageDataUrl(source: string): Promise<string> {
  const result = await invokeRendererQuery("asset:image:read", source);
  return await readBlobAsDataUrl(
    new Blob([new Uint8Array(result.bytes)], { type: result.mimeType }),
  );
}

export async function readManagedImageByteLength(source: string): Promise<number> {
  const result = await invokeRendererQuery("asset:image:read", source);
  return result.bytes.byteLength;
}
