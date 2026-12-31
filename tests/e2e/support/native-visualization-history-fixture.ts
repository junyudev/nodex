import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { parseBundledAgentRuntimeMetadata } from "../../../src/shared/codex-runtime-metadata";

export async function resolveNativeVisualizationFixtureRuntime(repositoryRoot: string) {
  const root = path.join(
    repositoryRoot,
    process.arch === "x64"
      ? ".generated/codex-runtime-x64/agent-runtime"
      : ".generated/codex-runtime/agent-runtime",
  );
  const metadata = parseBundledAgentRuntimeMetadata(
    JSON.parse(await readFile(path.join(root, "agent-runtime.json"), "utf8")),
  );
  if (!metadata) throw new Error("Native visualization runtime metadata is invalid");
  const lock = z
    .object({ appServerRuntimeVersion: z.string(), upstream: z.object({ commit: z.string() }) })
    .parse(
      JSON.parse(
        await readFile(
          path.join(repositoryRoot, "resources/agent-runtime/codex-app-server.lock.json"),
          "utf8",
        ),
      ),
    );
  if (
    metadata.appServerRuntimeVersion !== lock.appServerRuntimeVersion ||
    metadata.sourceRevision.commit !== lock.upstream.commit
  )
    throw new Error("Native visualization runtime does not match the repository pin");
  const executable = path.join(root, metadata.entrypoint);
  const digest = createHash("sha256")
    .update(await readFile(executable))
    .digest("hex");
  if (digest !== metadata.releaseAsset.entrypointSha256)
    throw new Error("Native visualization runtime bytes do not match the verified entrypoint");
  return { executable, version: metadata.appServerRuntimeVersion, sha256: digest };
}
