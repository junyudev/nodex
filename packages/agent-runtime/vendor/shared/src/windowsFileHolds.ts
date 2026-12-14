import { rename } from "node:fs/promises";
import { renameSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

/**
 * Windows lets a scanner, an indexer or a process that is still exiting hold a file for a moment
 * after it was written or closed. Renaming or removing a path meanwhile fails with EBUSY, EPERM,
 * EACCES or ENOTEMPTY even though nothing is wrong. Every rename that publishes or moves a path
 * outlasts such a hold through this module; on other platforms these errors are real and fail at
 * once.
 */
const HOLD_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
/** Installs and other background moves can wait out a long scan of a large executable. */
const ATTEMPTS = 40;
const SPACING_MS = 250;
/** A synchronous rename blocks its thread, so it waits out only the brief hold of a small file. */
const SYNC_DELAYS_MS = [10, 25, 50, 100, 200, 250, 250, 250, 250, 250, 250];

const codeOf = (error: unknown): unknown => {
  if (typeof error !== "object" || error === null) return undefined;
  if ("code" in error) return error.code;
  // Effect's PlatformError keeps the Node error as its reason's cause.
  if (!("reason" in error) || typeof error.reason !== "object" || error.reason === null)
    return undefined;
  const reason = error.reason as { readonly _tag?: unknown; readonly cause?: unknown };
  const code = codeOf(reason.cause);
  if (code !== undefined) return code;
  return reason._tag === "Busy" ? "EBUSY" : reason._tag === "PermissionDenied" ? "EPERM" : undefined;
};

export const isWindowsFileHold = (
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): boolean => platform === "win32" && HOLD_CODES.has(codeOf(error) as string);

/** Retries an Effect while Windows holds a path it touches. */
export const outlastWindowsFileHolds =
  (platform: NodeJS.Platform = process.platform) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    platform !== "win32"
      ? effect
      : effect.pipe(
          Effect.retry({
            times: ATTEMPTS,
            schedule: Schedule.spaced(`${SPACING_MS} millis`),
            while: (error) => isWindowsFileHold(error, platform),
          }),
        );

/** A FileSystem whose renames outlast Windows file holds on `platform`. */
export const renamesOutlastingHolds = (
  fs: FileSystem.FileSystem,
  platform: NodeJS.Platform = process.platform,
): FileSystem.FileSystem =>
  FileSystem.FileSystem.of({
    ...fs,
    rename: (from, to) => fs.rename(from, to).pipe(outlastWindowsFileHolds(platform)),
  });

/** Decorates the platform FileSystem so every rename through it outlasts Windows file holds. */
export const layer: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem> = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    return renamesOutlastingHolds(yield* FileSystem.FileSystem);
  }),
);

export async function renamePath(
  source: string,
  target: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      await rename(source, target);
      return;
    } catch (error) {
      if (attempt >= ATTEMPTS || !isWindowsFileHold(error)) throw error;
      await sleep(SPACING_MS, undefined, { signal: options.signal });
    }
  }
}

export function renamePathSync(source: string, target: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      const delay = SYNC_DELAYS_MS[attempt];
      if (delay === undefined || !isWindowsFileHold(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}
