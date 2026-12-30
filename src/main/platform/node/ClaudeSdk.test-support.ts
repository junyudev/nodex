import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bundleWorkerEntry } from "../../../../scripts/testing/bundle-worker-entry";
import { live } from "./ClaudeSdk";

/** The boundary to Claude's own files, with the worker that the app would start. */
export const claudeSdkWithWorker = Layer.unwrap(
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-claude-native-worker-"))),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  ).pipe(
    Effect.flatMap((directory) =>
      Effect.promise(() => bundleWorkerEntry("src/main/claude-native-worker/entry.ts", directory)),
    ),
    Effect.map((workerPath) => live({ workerPath })),
  ),
);
