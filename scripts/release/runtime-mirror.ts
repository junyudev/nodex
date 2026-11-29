import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeMirrorUrl } from "../../src/shared/release-download";
import {
  readBrowserRuntimeReleaseLock,
  resolveBrowserRuntimeReleaseLockPath,
} from "../browser-runtime-release-lock";
import { ensureImmutableArtifact } from "../immutable-artifact-cache";
import { readWorkspaceRuntimeLock } from "../workspace-runtime-release-lock";
import { sha256File } from "./model";
import { type ReleaseBucket, verifyPublicReleaseObject } from "./r2";

interface LockedRuntimeArchive {
  readonly assetName: string;
  readonly url: string | null;
  readonly archiveSize: number;
  readonly archiveSha256: string;
}

export function planRuntimeMirrors(assets: readonly (LockedRuntimeArchive | null)[]) {
  return assets.flatMap((asset) => {
    if (!asset?.url) return [];
    const publicUrl = runtimeMirrorUrl(asset.url);
    if (!publicUrl) throw new Error(`Invalid Nodex runtime download URL for ${asset.assetName}.`);
    const key = new URL(publicUrl).pathname.slice(1);
    if (key.split("/").at(-1) !== asset.assetName) {
      throw new Error(`Runtime download URL does not name ${asset.assetName}.`);
    }
    return [
      {
        assetName: asset.assetName,
        githubUrl: asset.url,
        publicUrl,
        key,
        identity: {
          bytes: asset.archiveSize,
          sha256: asset.archiveSha256,
          contentType: "application/gzip",
        },
      },
    ];
  });
}

type RuntimeMirror = ReturnType<typeof planRuntimeMirrors>[number];
type RuntimeMirrorBucket = Pick<ReleaseBucket, "putImmutableFile">;
type RuntimeBackfillBucket = Pick<ReleaseBucket, "hasImmutableObject" | "putImmutableFile">;

export function planLockedRuntimeMirrors(projectRoot: string) {
  const browser = readBrowserRuntimeReleaseLock(resolveBrowserRuntimeReleaseLockPath(projectRoot));
  const workspace = readWorkspaceRuntimeLock(
    join(projectRoot, "resources/workspace-runtime/workspace-runtime.lock.json"),
  );
  return planRuntimeMirrors([
    ...Object.values(browser.assets),
    ...Object.values(workspace.release.assets),
  ]);
}

export async function publishRuntimeMirror(
  asset: RuntimeMirror,
  file: string,
  bucket: RuntimeMirrorBucket,
  fetchRequest?: typeof fetch,
) {
  const status = await bucket.putImmutableFile(asset.key, file, asset.identity);
  await verifyPublicReleaseObject(asset.publicUrl, asset.identity.bytes, fetchRequest);
  return { key: asset.key, status };
}

export async function backfillRuntimeMirrors(
  assets: readonly RuntimeMirror[],
  bucket: RuntimeBackfillBucket,
  fetchRequest: typeof fetch = fetch,
) {
  const results: Awaited<ReturnType<typeof publishRuntimeMirror>>[] = [];
  for (const asset of assets) {
    // A mirrored archive is already proven by its size and recorded digest; skip the download.
    if (await bucket.hasImmutableObject(asset.key, asset.identity)) {
      await verifyPublicReleaseObject(asset.publicUrl, asset.identity.bytes, fetchRequest);
      results.push({ key: asset.key, status: "skipped" as const });
      continue;
    }
    const root = await mkdtemp(join(tmpdir(), "nodex-runtime-mirror-"));
    try {
      const file = join(root, asset.assetName);
      await ensureImmutableArtifact({
        destinationPath: file,
        expectedSize: asset.identity.bytes,
        url: asset.githubUrl,
        label: asset.assetName,
        fetch: (url, init) =>
          fetchRequest(url, { ...init, headers: { "Accept-Encoding": "identity" } }),
        validate: (archive) => {
          if (sha256File(archive) !== asset.identity.sha256) {
            throw new Error(`Runtime archive checksum mismatch: ${asset.assetName}.`);
          }
        },
      });
      results.push(await publishRuntimeMirror(asset, file, bucket, fetchRequest));
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }
  return results;
}
