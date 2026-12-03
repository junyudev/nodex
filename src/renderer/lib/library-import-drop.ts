/**
 * Recognizes a folder or file dragged in from the desktop as something to import. A drop names
 * one source: a folder (a vault, a Markdown folder, a folder of notebooks), a `.zip` export, a
 * `.enex` notebook, or one Markdown note.
 */

const IMPORTABLE_EXTENSIONS = new Set(["zip", "enex", "md", "markdown", "html", "htm"]);

export type LibraryImportDrop =
  | { readonly kind: "source"; readonly path: string }
  | { readonly kind: "unsupported" }
  | { readonly kind: "several" };

/** Whether a drag carries desktop files, so a target can show it would accept them. */
export const dragCarriesDesktopFiles = (dataTransfer: DataTransfer | null): boolean =>
  dataTransfer?.types.includes("Files") ?? false;

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** Reads what a desktop drop names; call it synchronously from the drop handler. */
export function libraryImportDrop(dataTransfer: DataTransfer): LibraryImportDrop {
  const items = Array.from(dataTransfer.items).filter((item) => item.kind === "file");
  if (items.length !== 1) return items.length > 1 ? { kind: "several" } : { kind: "unsupported" };
  const item = items[0]!;
  const file = item.getAsFile();
  const path = file ? (window.api?.getPathForFile?.(file).trim() ?? "") : "";
  if (!file || !path) return { kind: "unsupported" };
  const isDirectory = item.webkitGetAsEntry()?.isDirectory ?? false;
  if (!isDirectory && !IMPORTABLE_EXTENSIONS.has(extensionOf(file.name))) {
    return { kind: "unsupported" };
  }
  return { kind: "source", path };
}
