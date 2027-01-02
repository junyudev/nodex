// @effect-diagnostics nodeBuiltinImport:off -- A Node platform adapter: it starts worker threads.
import { Worker } from "node:worker_threads";

/**
 * Runs one of the Runtime's background jobs on its own thread. The packaged Runtime is split into
 * chunks beside a single entrypoint that dispatches by `kind`; from source, a worker starts at its
 * own module.
 */
export function spawnRuntimeWorker(
  sourceEntry: URL,
  workerData: { readonly kind: string } & Readonly<Record<string, unknown>>,
): Worker {
  const source = import.meta.url.endsWith(".ts");
  return new Worker(source ? sourceEntry : new URL("../entry.mjs", import.meta.url), {
    workerData,
    execArgv: source ? ["--import", import.meta.resolve("tsx")] : [],
  });
}
