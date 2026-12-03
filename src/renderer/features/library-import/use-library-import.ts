import { useSyncExternalStore } from "react";
import { readableIpcError } from "@/lib/ipc-error-message";
import { libraryImportRuntime } from "@/lib/library-import-runtime";
import {
  createLibraryImportOwner,
  type LibraryImportOwner,
  type LibraryImportSnapshot,
} from "./library-import-owner";

/** This window's view of imports; Core owns them, so every window sees the same list. */
export const libraryImportOwner: LibraryImportOwner = createLibraryImportOwner({
  runtime: libraryImportRuntime,
  describeError: (error) => readableIpcError(error),
});

export function useLibraryImports(
  owner: LibraryImportOwner = libraryImportOwner,
): LibraryImportSnapshot {
  return useSyncExternalStore(owner.subscribe, owner.getSnapshot);
}
