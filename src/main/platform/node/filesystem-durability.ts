import { closeSync, fsyncSync, openSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

// Node cannot flush Windows directory handles. Publishers still flush complete files before rename.
export function syncDirectorySync(directory: string): void {
  if (process.platform === "win32") return;
  const handle = openSync(directory, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

export async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

/**
 * Replaces a file with the complete contents, or leaves it as it was, through the caller's
 * FileSystem capability. A file has one writer at a time, so what a crash left of an earlier
 * attempt is written over by the next one.
 */
export const replaceFile = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
  contents: string,
) {
  const directory = dirname(filePath);
  const replacement = join(directory, `.${basename(filePath)}.tmp`);
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(replacement, { flag: "w", mode: 0o600 });
      yield* file.writeAll(new TextEncoder().encode(contents));
      yield* file.sync;
    }),
  ).pipe(
    Effect.andThen(fs.rename(replacement, filePath)),
    Effect.ensuring(Effect.ignore(fs.remove(replacement, { force: true }))),
  );
  if (process.platform === "win32") return;
  yield* Effect.scoped(Effect.flatMap(fs.open(directory, { flag: "r" }), (handle) => handle.sync));
});

/** Preserve the caller's FileSystem capability and its scoped handle lifetime. */
export const syncEffectDirectory = (fs: FileSystem.FileSystem, directory: string) => {
  if (process.platform === "win32") return Effect.void;
  return Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fs.open(directory, { flag: "r" });
      yield* handle.sync;
    }),
  );
};
