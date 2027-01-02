// @effect-diagnostics nodeBuiltinImport:off
import { parentPort, workerData } from "node:worker_threads";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";

import { reconcileSessionSearchAnalyzer } from "../persistence/SessionSearchProjection.ts";
import {
  scanExternalHistory,
  type ExternalHistoryScanInput,
  type ExternalHistoryScanProgress,
} from "./ExternalHistoryScan.ts";

export interface ExternalHistoryWorkerData extends ExternalHistoryScanInput {
  readonly kind: "external-history";
  readonly filename: string;
}
export type ExternalHistoryWorkerReply =
  | ({ readonly kind: "progress" } & ExternalHistoryScanProgress)
  | { readonly kind: "finished"; readonly failed: number };

/** One pass over the homes, then the thread ends and its memory with it. */
export function runExternalHistoryWorker(input: ExternalHistoryWorkerData) {
  const port = parentPort;
  if (!port) throw new Error("Reading external history requires a worker port");
  const reply = (message: ExternalHistoryWorkerReply) => port.postMessage(message);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* reconcileSessionSearchAnalyzer;
      const { failed } = yield* scanExternalHistory(input, (progress) =>
        Effect.sync(() => reply({ kind: "progress", ...progress })),
      );
      reply({ kind: "finished", failed });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: input.filename }))),
  );
}

// From source, the Runtime starts this module directly. The packaged build uses its one entrypoint.
if (import.meta.url.endsWith(".ts") && workerData?.kind === "external-history")
  await runExternalHistoryWorker(workerData);
