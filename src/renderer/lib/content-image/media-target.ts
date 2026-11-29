import type { ContentImageScope } from "./content-image-scope";
import mimeDatabase from "mime-db/db.json";
import { isAbsoluteAppFilesystemPath, buildAppFilesystemUrl } from "../../../shared/app-protocol";
import { interpretConversationFilePath } from "../markdown/conversation-markdown-targets";
import { classifyImageSource, resolveRelativeImagePath } from "../../../shared/image-source";
import { isHostedChat } from "../hosted-chat";

export type ConversationMediaKind = "image" | "audio" | "video";
// Mirror mime-types 3's mime-score without pulling node:path into the renderer.
function mimeScore(type: string, source: string | undefined): number {
  if (type === "application/octet-stream") return 0;
  const [category, subtype = ""] = type.split("/");
  const facet = subtype.replace(/(\.|x-).*/, "$1");
  const facetScores: Readonly<Record<string, number>> = {
    "prs.": 100,
    "x-": 200,
    "x.": 300,
    "vnd.": 400,
  };
  const sourceScores: Readonly<Record<string, number>> = { nginx: 10, apache: 20, iana: 40 };
  const typeScores: Readonly<Record<string, number>> = {
    application: 1,
    font: 2,
    audio: 2,
    video: 3,
  };
  return (
    (facetScores[facet] ?? 900) +
    (sourceScores[source ?? ""] ?? 30) +
    (typeScores[category ?? ""] ?? 0) +
    1 -
    type.length / 100
  );
}

const database: Readonly<
  Record<
    string,
    {
      readonly source?: string;
      readonly extensions?: readonly string[];
      readonly compressible?: boolean;
      readonly charset?: string;
    }
  >
> = mimeDatabase;
const mimeTypes = new Map<string, string>();
for (const [type, entry] of Object.entries(database)) {
  for (const extension of entry.extensions ?? []) {
    const previous = mimeTypes.get(extension);
    if (previous && mimeScore(previous, database[previous]?.source) > mimeScore(type, entry.source))
      continue;
    mimeTypes.set(extension, type);
  }
}

/** MIME lookup consumes the raw locator, before any authored URI interpretation. */
export function conversationMediaMimeType(source: string): string | null {
  const dataType = /^data:([^;,]+)/iu.exec(source);
  if (dataType) return dataType[1] ?? null;
  const path = `x.${source}`.replace(/\/+$/u, "");
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0 || basename === "..") return null;
  return mimeTypes.get(basename.slice(dot + 1).toLowerCase()) ?? null;
}

/** An absolute path, a `file:` URL or a path relative to the content's folder. */
function namesConversationFile(source: string): boolean {
  return (
    isAbsoluteAppFilesystemPath(source) ||
    /^file:/iu.test(source) ||
    classifyImageSource(source).kind === "relative"
  );
}

/**
 * A file plays by its name wherever it is written from: an absolute path, a `file:` URL or a path
 * relative to the content's folder. A web locator remains an image even when its pathname has an
 * audio/video extension.
 */
export function classifyConversationMedia(source: string): ConversationMediaKind {
  if (!/^data:(?:audio|image|video)\//iu.test(source) && !namesConversationFile(source))
    return "image";
  const mime = conversationMediaMimeType(source);
  if (mime?.startsWith("audio/")) return "audio";
  if (mime?.startsWith("video/")) return "video";
  return "image";
}

/**
 * A file whose name says it is neither image, audio nor video, such as an HTML page or a PDF:
 * written with image syntax, it is a reference to the file, not media to show. A file with no
 * known type is still tried as an image.
 */
export function namesConversationDocument(source: string): boolean {
  if (!namesConversationFile(source)) return false;
  const mime = conversationMediaMimeType(source);
  return mime !== null && !/^(?:audio|image|video)\//u.test(mime);
}

export type ConversationMediaTarget =
  | { readonly kind: "blocked" }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "file"; readonly hostId: string; readonly path: string }
  | {
      readonly kind: "stream";
      readonly hostId: "local";
      readonly path: string;
      readonly url: string;
    };

/**
 * Files are admitted only while the owner of the content around them holds its source, read on
 * the content's host; authored app/blob URLs are never capabilities.
 */
export function resolveConversationMediaTarget(
  source: string,
  scope: ContentImageScope | null,
): ConversationMediaTarget {
  if (!source || /[\0\r\n]/u.test(source) || source.startsWith("//")) return { kind: "blocked" };
  if (/^data:(?:audio|image|video)\/[^;,]+(?:;[^,]*)?,/iu.test(source))
    return { kind: "url", url: source };
  if (/^https?:/iu.test(source)) {
    try {
      const url = new URL(source);
      return url.username || url.password ? { kind: "blocked" } : { kind: "url", url: url.href };
    } catch {
      return { kind: "blocked" };
    }
  }
  if (!scope?.authority || !scope.hostId || !scope.conversationId || !scope.isResourceCurrent())
    return { kind: "blocked" };
  // A chat on its Space's host names files there; its pictures are read from the host as the
  // Member's own, and this computer never reads such a path as one of its own.
  if (isHostedChat()) return { kind: "blocked" };
  try {
    if (/^file:/iu.test(source)) {
      const url = new URL(source);
      if (url.hostname && url.hostname !== "localhost") return { kind: "blocked" };
    }
    const authored = classifyImageSource(source);
    const path =
      authored.kind === "relative"
        ? resolveRelativeImagePath(authored.path, scope.cwd)
        : interpretConversationFilePath(source);
    if (
      !path ||
      !isAbsoluteAppFilesystemPath(path) ||
      path.includes("\0") ||
      path.startsWith("/@fs")
    )
      return { kind: "blocked" };
    // The authored locator decides what it plays as, so the target and the player always agree.
    if (classifyConversationMedia(source) !== "image" && scope.hostId === "local")
      return { kind: "stream", hostId: "local", path, url: buildAppFilesystemUrl(path) };
    return { kind: "file", hostId: scope.hostId, path };
  } catch {
    return { kind: "blocked" };
  }
}

/** Bytes read from a file as a data URL, typed by what the host reports, else by the file's name. */
export function conversationMediaDataUrl(
  contentsBase64: string,
  mimeType: string | null | undefined,
  path: string,
) {
  const type =
    mimeType && mimeType !== "application/octet-stream"
      ? mimeType
      : (conversationMediaMimeType(path) ?? "application/octet-stream");
  return `data:${type};base64,${contentsBase64}`;
}

export function conversationMediaCachePolicy(kind: ConversationMediaKind) {
  return { staleTime: Number.POSITIVE_INFINITY, gcTime: kind === "image" ? 15_000 : 0 };
}

// Audio types whose registry entry lists a rarer extension first, or that the registry names twice.
const AUDIO_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/webm": "webm",
  "audio/x-flac": "flac",
  "audio/x-m4a": "m4a",
  "audio/x-wav": "wav",
};

/** The extension media of this type is named and saved with. */
export function conversationMediaExtension(mimeType: string | null | undefined): string | null {
  const type = mimeType?.split(";")[0]?.trim().toLowerCase();
  if (!type) return null;
  return AUDIO_EXTENSIONS[type] ?? type.split("/").at(-1)?.replace("svg+xml", "svg") ?? null;
}

export function conversationMediaFilename(source: string): string {
  const path = interpretConversationFilePath(source);
  if (path) return path.split(/[\\/]/u).at(-1) || "media";
  try {
    const url = new URL(source);
    if (url.protocol === "data:")
      return `media.${conversationMediaExtension(conversationMediaMimeType(source)) ?? "bin"}`;
    return decodeURIComponent(url.pathname.split("/").at(-1) || "image");
  } catch {
    // A path relative to the content's folder is named by its last segment.
    const name = source.split(/[?#]/u, 1)[0]?.split(/[\\/]/u).at(-1);
    if (!name) return "media";
    try {
      return decodeURIComponent(name);
    } catch {
      return name;
    }
  }
}

export function conversationMediaBadge(source: string): string | null {
  try {
    const url = new URL(source);
    return url.protocol === "https:" && url.hostname === "img.shields.io"
      ? (/^\/badge\/(P[0-9]+)(?:-|$)/u.exec(url.pathname)?.[1] ?? null)
      : null;
  } catch {
    return null;
  }
}
