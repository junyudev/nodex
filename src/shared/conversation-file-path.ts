import { parseFileReferenceLocation, type FileLinkTarget } from "./file-link-openers";

const windowsDrive = /^[A-Za-z]:[\\/]/u;
const slashWindowsDrive = /^\/[A-Za-z]:[\\/]/u;
const nativeUnc = /^(?:\\\\[^\\]+\\[^\\]+|\/\/[^/]+\/[^/]+)/u;

export function isConversationNativePath(path: string): boolean {
  return (
    (path.startsWith("/") && !path.startsWith("//")) ||
    windowsDrive.test(path) ||
    nativeUnc.test(path)
  );
}

export function stripDriveSlash(path: string): string {
  return slashWindowsDrive.test(path) ? path.slice(1) : path;
}
/** Locations are authored syntax. Already resolved Files paths never enter this decoder. */
export function readConversationNativeReference(source: string): Readonly<FileLinkTarget> {
  const value = source.replaceAll("`", "").trim();
  return parseFileReferenceLocation(value);
}

/** Interpret one authored file/native path stage, retaining malformed native percent spellings. */
export function interpretConversationFilePath(source: string): string | null {
  const reference = readConversationNativeReference(source);
  const path = reference.path.startsWith("sandbox:") ? reference.path.slice(8) : reference.path;
  if (isConversationNativePath(path)) {
    try {
      return stripDriveSlash(decodeURI(path)).replaceAll(/%23/giu, "#").replaceAll(/%3F/giu, "?");
    } catch {
      return path;
    }
  }
  try {
    const url = new URL(path);
    if (url.protocol !== "file:") return null;
    const pathname = stripDriveSlash(decodeURIComponent(url.pathname));
    return !url.host || url.host === "localhost" ? pathname : `//${url.host}${pathname}`;
  } catch {
    return null;
  }
}
