import path from "node:path";
import { build } from "esbuild";

/** Bundles the entry of a worker for a test that starts it in a real thread. */
export async function bundleWorkerEntry(entry: string, directory: string): Promise<string> {
  const outfile = path.join(directory, `${path.basename(path.dirname(entry))}.mjs`);
  await build({
    entryPoints: [path.resolve(entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    logLevel: "silent",
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  return outfile;
}
