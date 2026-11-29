import { parseAssetSource } from "./assets";

export function isAbsoluteComposerImagePath(source: string): boolean {
  const normalized = source.trim();
  return (
    normalized.startsWith("/") ||
    /^[a-zA-Z]:[\\/]/u.test(normalized) ||
    /^\\\\[^\\]+\\[^\\]+/u.test(normalized)
  );
}

export function isManagedComposerImageSource(source: string): boolean {
  return parseAssetSource(source.trim()) !== null;
}
