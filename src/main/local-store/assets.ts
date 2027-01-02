import { renamePath } from "@nodex/agent-runtime/windows-file-holds";
import * as asyncFs from "node:fs/promises";
import * as fs from "fs";
import * as path from "path";
import { createHash, randomUUID } from "node:crypto";

import { getAssetSource, isSafeAssetFileName, parseAssetSource } from "../../shared/assets";
import {
  IMAGE_SIZE_LIMIT_MESSAGE,
  MAX_IMAGE_BYTES,
  MAX_MANAGED_RESOURCE_BYTES,
  type ManagedAssetImageBytes,
  type ManagedAssetUploadInput,
  type ManagedCanvasImageMaterializationResult,
  type ManagedFolderManifest,
  type ManagedFolderManifestEntry,
  type ManagedImageSaveResult,
  type ManagedResourceSaveResult,
} from "../../shared/managed-assets";

export const MAX_RESOURCE_UPLOAD_BYTES = MAX_MANAGED_RESOURCE_BYTES;

const IMAGE_MIME_TO_EXTENSION: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
};

const EXTENSION_TO_IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

const EXTENSION_TO_TEXT_MIME: Record<string, string> = {
  ".c": "text/x-c",
  ".cc": "text/x-c++src",
  ".cpp": "text/x-c++src",
  ".cs": "text/x-csharp",
  ".css": "text/css",
  ".csv": "text/csv",
  ".go": "text/x-go",
  ".h": "text/x-c",
  ".hpp": "text/x-c++hdr",
  ".html": "text/html",
  ".java": "text/x-java-source",
  ".js": "text/javascript",
  ".json": "application/json",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".mjs": "text/javascript",
  ".py": "text/x-python",
  ".rb": "text/x-ruby",
  ".rs": "text/x-rustsrc",
  ".sh": "text/x-shellscript",
  ".sql": "application/sql",
  ".toml": "application/toml",
  ".ts": "text/typescript",
  ".tsx": "text/tsx",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".zsh": "text/x-shellscript",
};

export function isSupportedImageMimeType(mimeType: string): boolean {
  return mimeType in IMAGE_MIME_TO_EXTENSION;
}

function assertAssetPathInsideRoot(targetPath: string, assetsRootPath: string): void {
  const rootPath = path.resolve(assetsRootPath);
  const pathPrefix = `${rootPath}${path.sep}`;
  if (targetPath === rootPath || targetPath.startsWith(pathPrefix)) {
    return;
  }

  throw new Error("Invalid asset path");
}

export function resolveAssetPathInRoot(assetsRootPath: string, fileName: string): string {
  if (!isSafeAssetFileName(fileName)) {
    throw new Error("Invalid file name");
  }

  const resolvedPath = path.resolve(assetsRootPath, fileName);
  assertAssetPathInsideRoot(resolvedPath, assetsRootPath);
  return resolvedPath;
}

export function getMimeTypeForAssetFile(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  return (
    EXTENSION_TO_IMAGE_MIME[extension] ??
    EXTENSION_TO_TEXT_MIME[extension] ??
    "application/octet-stream"
  );
}

export function getImageMimeTypeForAssetFile(fileName: string): string | null {
  const extension = path.extname(fileName).toLowerCase();
  return EXTENSION_TO_IMAGE_MIME[extension] ?? null;
}

function sanitizeExtension(extension: string): string {
  if (!extension) return "";
  return /^[A-Za-z0-9._-]+$/.test(extension) ? extension : "";
}

function resolveStoredExtension(fileName: string, mimeType: string): string {
  const fromName = sanitizeExtension(path.extname(fileName).toLowerCase());
  if (fromName) return fromName;

  const imageExtension = IMAGE_MIME_TO_EXTENSION[mimeType];
  if (imageExtension) return imageExtension;

  const textExtension = Object.entries(EXTENSION_TO_TEXT_MIME).find(
    ([, candidateMimeType]) => candidateMimeType === mimeType,
  )?.[0];
  return textExtension ?? "";
}

async function writeAssetBytesAtRoot(
  assetsRootPath: string,
  fileName: string,
  bytes: Buffer,
): Promise<string> {
  const absolutePath = resolveAssetPathInRoot(assetsRootPath, fileName);
  const stagingRootPath = `${path.resolve(assetsRootPath)}.staging`;
  await asyncFs.mkdir(assetsRootPath, { recursive: true, mode: 0o700 });
  await asyncFs.mkdir(stagingRootPath, { recursive: true, mode: 0o700 });
  const temporaryPath = resolveAssetPathInRoot(
    stagingRootPath,
    `.${fileName}.${process.pid}.${randomUUID()}.tmp`,
  );
  const handle = await asyncFs.open(temporaryPath, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    await renamePath(temporaryPath, absolutePath);
  } finally {
    await handle.close();
    await asyncFs.rm(temporaryPath, { force: true });
  }
  return absolutePath;
}

const assertContentAddressedAsset = (absolutePath: string, expectedHash: string): void => {
  const stats = fs.lstatSync(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error("Cached media must be a regular file");
  }
  const actualHash = createHash("sha256").update(fs.readFileSync(absolutePath)).digest("hex");
  if (actualHash === expectedHash) return;
  throw new Error("Cached media content hash does not match");
};

const isAlreadyExistsError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && "code" in error && error.code === "EEXIST";

export const cacheContentAddressedBytes = (
  assetsRootPath: string,
  fileName: string,
  bytes: Buffer,
  contentHash: string,
): void => {
  const absolutePath = resolveAssetPathInRoot(assetsRootPath, fileName);
  const stagingRootPath = `${path.resolve(assetsRootPath)}.staging`;
  fs.mkdirSync(assetsRootPath, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stagingRootPath, { recursive: true, mode: 0o700 });
  if (fs.existsSync(absolutePath)) {
    assertContentAddressedAsset(absolutePath, contentHash);
    return;
  }

  const temporaryName = `.${fileName}.${process.pid}.${randomUUID()}.tmp`;
  const temporaryPath = resolveAssetPathInRoot(stagingRootPath, temporaryName);
  let fileDescriptor: number | null = null;
  try {
    fileDescriptor = fs.openSync(temporaryPath, "wx", 0o600);
    fs.writeFileSync(fileDescriptor, bytes);
    fs.fsyncSync(fileDescriptor);
    fs.closeSync(fileDescriptor);
    fileDescriptor = null;
    try {
      fs.linkSync(temporaryPath, absolutePath);
    } catch (error) {
      if (!isAlreadyExistsError(error)) throw error;
    }
    assertContentAddressedAsset(absolutePath, contentHash);
  } finally {
    if (fileDescriptor !== null) fs.closeSync(fileDescriptor);
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error) {
      if (!isAlreadyExistsError(error) && fs.existsSync(temporaryPath)) {
        throw error;
      }
    }
  }
};

const materializeCanvasImageBytesAtRoot = (
  bytes: Buffer,
  mimeType: string,
  assetsRootPath: string,
): ManagedCanvasImageMaterializationResult => {
  if (!isSupportedImageMimeType(mimeType)) {
    throw new Error(`Unsupported Canvas image type: ${mimeType}`);
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
  }
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const extension = IMAGE_MIME_TO_EXTENSION[mimeType] ?? "";
  const fileName = `canvas-${contentHash}${extension}`;
  cacheContentAddressedBytes(assetsRootPath, fileName, bytes, contentHash);
  return {
    source: getAssetSource(fileName),
    fileName,
    mimeType,
    contentHash,
    byteLength: bytes.byteLength,
  };
};

function materializeCanvasImageAtRoot(
  input: ManagedAssetUploadInput,
  assetsRootPath: string,
): ManagedCanvasImageMaterializationResult {
  const upload = normalizeAssetUploadInput(input);
  return materializeCanvasImageBytesAtRoot(upload.bytes, upload.mimeType, assetsRootPath);
}

function inferMimeTypeFromLocalPath(localPath: string): string {
  const extension = path.extname(localPath).toLowerCase();
  return (
    EXTENSION_TO_IMAGE_MIME[extension] ??
    EXTENSION_TO_TEXT_MIME[extension] ??
    "application/octet-stream"
  );
}

function normalizeMimeType(mimeType: string): string {
  const normalized = mimeType.trim().split(";")[0]?.trim();
  return normalized && normalized.length > 0 ? normalized : "application/octet-stream";
}

async function buildFolderManifest(
  rootPath: string,
  maxEntries = 100,
  maxDepth = 3,
): Promise<ManagedFolderManifest> {
  const entries: ManagedFolderManifestEntry[] = [];
  const normalizedRootPath = path.resolve(rootPath);
  let truncated = false;

  const visit = async (currentPath: string, depth: number): Promise<void> => {
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }
    if (depth > maxDepth) {
      truncated = true;
      return;
    }

    const directory = await asyncFs.opendir(currentPath);
    for await (const child of directory) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }

      const absoluteChildPath = path.join(currentPath, child.name);
      const relativeChildPath = path.relative(normalizedRootPath, absoluteChildPath) || child.name;
      if (child.isDirectory()) {
        entries.push({ path: relativeChildPath, kind: "folder" });
        await visit(absoluteChildPath, depth + 1);
        continue;
      }

      const stats = await asyncFs.stat(absoluteChildPath);
      entries.push({
        path: relativeChildPath,
        kind: "file",
        bytes: stats.size,
      });
    }
  };

  await visit(normalizedRootPath, 1);

  return {
    rootName: path.basename(normalizedRootPath),
    generatedAt: new Date().toISOString(),
    maxEntries,
    maxDepth,
    truncated,
    entries: entries.sort((left, right) => left.path.localeCompare(right.path)),
  };
}

function normalizeAssetUploadInput(input: ManagedAssetUploadInput): {
  name: string;
  mimeType: string;
  bytes: Buffer;
} {
  if (!input || typeof input !== "object") {
    throw new Error("Asset upload is required");
  }
  if (!(input.bytes instanceof Uint8Array)) {
    throw new Error("Asset upload bytes are invalid");
  }

  const name = input.name
    .replace(/[\u0000-\u001F\u007F]/gu, "")
    .trim()
    .slice(0, 512);
  const mimeType = normalizeMimeType(input.mimeType);
  return {
    name,
    mimeType,
    bytes: Buffer.from(input.bytes),
  };
}

async function saveUploadedImageAtRoot(
  input: ManagedAssetUploadInput,
  assetsRootPath: string,
): Promise<ManagedImageSaveResult> {
  const upload = normalizeAssetUploadInput(input);
  if (!isSupportedImageMimeType(upload.mimeType)) {
    throw new Error(`Unsupported image type: ${upload.mimeType || "unknown"}`);
  }

  if (upload.bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
  }

  const extension = IMAGE_MIME_TO_EXTENSION[upload.mimeType] ?? "";
  const fileName = `${crypto.randomUUID()}${extension}`;
  await writeAssetBytesAtRoot(assetsRootPath, fileName, upload.bytes);

  return {
    source: getAssetSource(fileName),
    fileName,
  };
}

async function saveUploadedResourceAtRoot(
  input: ManagedAssetUploadInput,
  assetsRootPath: string,
): Promise<ManagedResourceSaveResult> {
  const upload = normalizeAssetUploadInput(input);
  if (upload.bytes.byteLength > MAX_RESOURCE_UPLOAD_BYTES) {
    throw new Error("Resource exceeds 64MB upload limit");
  }

  const normalizedMimeType = normalizeMimeType(
    upload.mimeType === "application/octet-stream" && upload.name
      ? inferMimeTypeFromLocalPath(upload.name)
      : upload.mimeType,
  );
  const extension = resolveStoredExtension(upload.name, normalizedMimeType);
  const fileName = `${crypto.randomUUID()}${extension}`;
  await writeAssetBytesAtRoot(assetsRootPath, fileName, upload.bytes);

  return {
    source: getAssetSource(fileName),
    fileName,
    name: upload.name || fileName,
    mimeType: normalizedMimeType,
    bytes: upload.bytes.byteLength,
  };
}

async function materializeLocalResourceAtRoot(
  localPath: string,
  assetsRootPath: string,
): Promise<ManagedResourceSaveResult> {
  const trimmedLocalPath = localPath.trim();
  if (!path.isAbsolute(trimmedLocalPath)) {
    throw new Error("Local resource path must be absolute");
  }
  const normalizedLocalPath = path.resolve(trimmedLocalPath);
  const stats = await asyncFs.stat(normalizedLocalPath);
  if (stats.isDirectory()) {
    const manifest = await buildFolderManifest(normalizedLocalPath);
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
    const fileName = `${crypto.randomUUID()}.json`;
    await writeAssetBytesAtRoot(assetsRootPath, fileName, manifestBytes);
    return {
      source: getAssetSource(fileName),
      fileName,
      name: path.basename(normalizedLocalPath),
      mimeType: "application/json",
      bytes: manifestBytes.byteLength,
    };
  }

  if (stats.size > MAX_RESOURCE_UPLOAD_BYTES) {
    throw new Error("Resource exceeds 64MB upload limit");
  }

  const mimeType = inferMimeTypeFromLocalPath(normalizedLocalPath);
  const extension = resolveStoredExtension(normalizedLocalPath, mimeType);
  const fileName = `${crypto.randomUUID()}${extension}`;
  const fileBytes = await asyncFs.readFile(normalizedLocalPath);
  if (fileBytes.byteLength > MAX_RESOURCE_UPLOAD_BYTES)
    throw new Error("Resource exceeds 64MB upload limit");
  await writeAssetBytesAtRoot(assetsRootPath, fileName, fileBytes);

  return {
    source: getAssetSource(fileName),
    fileName,
    name: path.basename(normalizedLocalPath),
    mimeType,
    bytes: stats.size,
  };
}

function readAssetFileBounded(assetsRootPath: string, fileName: string, maxBytes: number): Buffer {
  const absolutePath = resolveAssetPathInRoot(assetsRootPath, fileName);
  if (!fs.existsSync(absolutePath)) {
    throw new Error("Asset not found");
  }
  const stats = fs.lstatSync(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error("Managed asset must be a regular file");
  }

  const descriptor = fs.openSync(absolutePath, "r");
  try {
    const bytes = Buffer.alloc(Math.min(stats.size, maxBytes + 1));
    const bytesRead = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    fs.closeSync(descriptor);
  }
}

function parseManagedAssetFileName(source: string): string {
  const parsed = parseAssetSource(source);
  if (!parsed) throw new Error("Invalid managed asset source");
  return parsed.fileName;
}

function readManagedAssetImageAtRoot(
  source: string,
  assetsRootPath: string,
): ManagedAssetImageBytes {
  const fileName = parseManagedAssetFileName(source);
  const mimeType = getImageMimeTypeForAssetFile(fileName);
  if (!mimeType) throw new Error("Managed asset is not a supported image");

  const bytes = readAssetFileBounded(assetsRootPath, fileName, MAX_IMAGE_BYTES);
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(IMAGE_SIZE_LIMIT_MESSAGE);
  }
  return { mimeType, bytes };
}

export interface TemporaryAssetsService {
  readonly rootPath: string;
  readonly resolveAssetPath: (fileName: string) => string;
  readonly materializeCanvasImage: (
    input: ManagedAssetUploadInput,
  ) => ManagedCanvasImageMaterializationResult;
  readonly saveUploadedImage: (input: ManagedAssetUploadInput) => Promise<ManagedImageSaveResult>;
  readonly saveUploadedResource: (
    input: ManagedAssetUploadInput,
  ) => Promise<ManagedResourceSaveResult>;
  readonly materializeLocalResource: (localPath: string) => Promise<ManagedResourceSaveResult>;
  readonly readManagedAssetImage: (source: string) => ManagedAssetImageBytes;
  /**
   * Deletes the file saved for one draft, named by its source or its path. Anything else stays:
   * a person's own file, and media shared by its content.
   */
  readonly release: (source: string) => Promise<void>;
}

/** Each upload is saved under an id of its own, so nothing else can hold the same file. */
const UPLOAD_FILE_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.[A-Za-z0-9]+)?$/u;

/** Binds all managed-asset operations to one immutable Profile root. */
export function makeTemporaryAssets(input: {
  readonly assetsRootPath: string;
}): TemporaryAssetsService {
  const rootPath = path.resolve(input.assetsRootPath);
  const service: TemporaryAssetsService = {
    rootPath,
    resolveAssetPath: (fileName) => {
      const resolved = resolveAssetPathInRoot(rootPath, fileName);
      if (!fs.lstatSync(resolved).isFile()) throw new Error("Temporary media is unavailable");
      return resolved;
    },
    materializeCanvasImage: (upload) => materializeCanvasImageAtRoot(upload, rootPath),
    saveUploadedImage: (upload) => saveUploadedImageAtRoot(upload, rootPath),
    saveUploadedResource: (upload) => saveUploadedResourceAtRoot(upload, rootPath),
    materializeLocalResource: (localPath) => materializeLocalResourceAtRoot(localPath, rootPath),
    readManagedAssetImage: (source) => readManagedAssetImageAtRoot(source, rootPath),
    release: async (source) => {
      const fileName =
        parseAssetSource(source)?.fileName ??
        (path.dirname(source) === rootPath ? path.basename(source) : "");
      if (UPLOAD_FILE_NAME.test(fileName))
        await asyncFs.rm(path.join(rootPath, fileName), { force: true });
    },
  };
  return Object.freeze(service);
}
