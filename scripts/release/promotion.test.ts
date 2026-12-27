import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import * as github from "./github-release";
import { assembleReleaseBundle } from "./bundle";
import * as candidate from "./candidate";
import { publicationIdentity } from "./model";
import {
  assertImmutableNightlyAssets,
  assertPromotedBuildBytes,
  promoteFromLocal,
  promotionMediaBlocker,
  resolvePromotion,
} from "./promotion";
import { makeReleaseFixture } from "./windows-release.fixture";
import {
  githubReleaseDownloadUrl,
  releaseDownloadUrl,
  releaseObjectKey,
} from "../../src/shared/release-download";
import {
  extractNightlyTagsFromAppcasts,
  planNightlyRetention,
  planR2NightlyRetention,
} from "./retention";

test("promotes the exact public binaries and private iOS build while replacing the feeds", () => {
  const root = mkdtempSync(join(tmpdir(), "nodex-promotion-"));
  try {
    const assemble = (channel: "stable" | "nightly") => {
      const directory = join(root, channel);
      const fixture = makeReleaseFixture(directory, channel);
      const outputDirectory = join(directory, "bundle");
      const bundle = assembleReleaseBundle({ ...fixture, outputDirectory });
      const bundlePath = join(outputDirectory, "release-bundle.json");
      const componentManifests = bundle.assets.filter(({ role }) => role === "components-manifest");
      expect(componentManifests.map(({ architecture }) => architecture)).toEqual([
        "arm64",
        "windows-x64",
      ]);
      const paths = github.releaseAssetPaths(bundlePath, fixture.windowsPublicKey);
      const published = github.readPublishedReleaseIndex(bundlePath).assets;
      for (const asset of componentManifests) {
        expect(paths).toContain(join(outputDirectory, asset.name));
        expect(published.get(asset.name)).toEqual({ bytes: asset.bytes, sha256: asset.sha256 });
      }
      return bundle;
    };
    const nightly = assemble("nightly");
    const stable = assemble("stable");
    expect(() => assertPromotedBuildBytes(nightly, stable)).not.toThrow();
    expect(nightly.assets.find(({ role }) => role === "sparkle-appcast")?.sha256).not.toBe(
      stable.assets.find(({ role }) => role === "sparkle-appcast")?.sha256,
    );
    expect(() =>
      assertPromotedBuildBytes(nightly, {
        ...stable,
        assets: stable.assets.map((asset) =>
          asset.role === "components-manifest" && asset.architecture === "windows-x64"
            ? { ...asset, sha256: "f".repeat(64) }
            : asset,
        ),
      }),
    ).toThrow("byte-identical");
    expect(() =>
      assertPromotedBuildBytes(nightly, {
        ...stable,
        mobile: {
          ...stable.mobile,
          ios: {
            ...stable.mobile.ios,
            artifact: { ...stable.mobile.ios.artifact, sha256: "f".repeat(64) },
          },
        },
      }),
    ).toThrow("mobile builds");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retained Nightly assets must match the immutable GitHub SHA-256 digests", () => {
  const sha256 = "b".repeat(64);
  const name = "Nodex-0.2.2-arm64.dmg";
  const expected = new Map([[name, { bytes: 42, sha256 }]]);
  const release = {
    tag_name: "v0.2.2-nightly.19700101.1",
    draft: false,
    immutable: true,
    prerelease: true,
    assets: [{ name, size: 42, digest: `sha256:${sha256}` }],
  };
  expect(() => assertImmutableNightlyAssets(release, expected)).not.toThrow();
  expect(() => assertImmutableNightlyAssets({ ...release, immutable: false }, expected)).toThrow(
    "immutable",
  );
  expect(() =>
    assertImmutableNightlyAssets(
      { ...release, assets: [{ name, size: 42, digest: `sha256:${"c".repeat(64)}` }] },
      expected,
    ),
  ).toThrow("does not match");
  expect(() => assertImmutableNightlyAssets({ ...release, assets: [] }, expected)).toThrow(
    "missing assets",
  );
});

test("blocks promotion only while referenced release media is unpublished", () => {
  const sha = "a".repeat(40);
  const original = `${"b".repeat(64)}.png`;
  expect(promotionMediaBlocker(sha, [])).toBeNull();
  const blocker = promotionMediaBlocker(sha, [original]);
  expect(blocker).toContain(original);
  expect(blocker).toContain(
    `python3 notes.local/secrets/use.py run cloudflare.r2_media -- vp run media:publish -- ${sha} --report`,
  );
});

test("previews source entries, requires an explicit headline to dispatch, and binds resume to it", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "nodex-promotion-headline-"));
  const git = (...args: string[]): string =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  try {
    git("init", "--initial-branch=main");
    git("config", "user.name", "Nodex Test");
    git("config", "user.email", "nodex@example.com");
    git("config", "commit.gpgsign", "false");
    git("remote", "add", "origin", ".");
    git("commit", "--allow-empty", "-m", "Source before change files");

    const repo = "test/nodex";
    const build = candidate.createBuildIdentity({
      sourceSha: git("rev-parse", "HEAD"),
      sourceTree: git("rev-parse", "HEAD^{tree}"),
      version: "0.2.2",
      sourceDate: "2026-10-29",
      mainlineOrdinal: 2,
    });
    const { tag } = publicationIdentity(build, "nightly");
    const stableTag = "v0.2.2";
    const headline = "More reliable sync";
    const nightlyRelease = {
      tag_name: tag,
      draft: false,
      immutable: true,
      prerelease: true,
      published_at: "2026-10-29T00:00:00Z",
      assets: [],
    };
    let sourceSha = build.sourceSha;
    let retained = false;
    let stableExists = false;
    const readRelease = vi.spyOn(github, "readGitHubRelease").mockReturnValue(null);
    vi.spyOn(github, "readTagReference").mockImplementation((_repo, requestedTag) => {
      if (requestedTag !== tag && !(stableExists && requestedTag === stableTag)) return null;
      return { ref: `refs/tags/${requestedTag}`, object: { type: "commit", sha: sourceSha } };
    });
    const gh = vi.spyOn(github, "gh").mockImplementation((args) => {
      const endpoint = args[1];
      const artifact = (kind: string) => ({ name: `nodex-${kind}-${sourceSha}`, expired: false });
      const run = (id: number, workflow: string) => ({
        id,
        path: `.github/workflows/${workflow}.yml`,
        head_branch: "main",
        conclusion: "success",
        event: "workflow_dispatch",
      });
      if (endpoint === `repos/${repo}/releases?per_page=100`)
        return JSON.stringify([[nightlyRelease]]);
      if (endpoint.endsWith("/runs/1/artifacts?per_page=100")) {
        return JSON.stringify({
          artifacts: [
            "macos-arm64",
            "windows-x64",
            "mobile-android",
            "mobile-ios",
            "build-identity",
            "source-certification",
            "release-bundle",
          ].map(artifact),
        });
      }
      if (endpoint.includes("/actions/artifacts?name=")) {
        return JSON.stringify([
          {
            artifacts: (retained ? [2, 1] : [1]).map((id) => ({
              ...artifact("release-bundle"),
              workflow_run: { id },
            })),
          },
        ]);
      }
      // The Nightly was dispatched from a commit that landed after the one it built.
      if (endpoint.endsWith("/runs/1"))
        return JSON.stringify({ ...run(1, "nightly-release"), head_sha: "f".repeat(40) });
      if (endpoint.endsWith("/runs/2")) return JSON.stringify(run(2, "release"));
      if (endpoint.endsWith("/release.yml/dispatches")) {
        return JSON.stringify({ html_url: "https://example.invalid/run" });
      }
      throw new Error(`Unexpected GitHub endpoint ${endpoint}`);
    });

    await expect(resolvePromotion(cwd, repo, headline, tag)).rejects.toThrow(
      "no release entries in changes/",
    );
    mkdirSync(join(cwd, "changes/fixed"), { recursive: true });
    writeFileSync(join(cwd, "changes/fixed/2026-10-29-sync.md"), "Fixed sync.\n");
    git("add", "changes");
    git("commit", "-m", "Fix sync");
    sourceSha = git("rev-parse", "HEAD");
    vi.spyOn(candidate, "resolveBuildIdentity").mockReturnValue({ ...build, sourceSha });

    const output: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
    await promoteFromLocal(cwd, repo, tag);
    expect(output.join("")).toContain(
      `### Fixed\n\n- Fixed sync.\n\nTo promote, run vp run release:promote -- ${tag} --headline`,
    );
    expect(gh.mock.calls.some(([args]) => args[1].endsWith("/dispatches"))).toBe(false);
    await promoteFromLocal(cwd, repo, tag, headline);
    expect(gh.mock.lastCall?.[0]).toContain(`inputs[headline]=${headline}`);

    retained = true;
    await expect(resolvePromotion(cwd, repo, "Another headline", tag)).resolves.toMatchObject({
      resumeRunId: null,
      notes: "Another headline\n\n### Fixed\n\n- Fixed sync.\n",
    });
    stableExists = true;
    await expect(resolvePromotion(cwd, repo, headline, tag)).resolves.toMatchObject({
      resumeRunId: 2,
      notes: `${headline}\n\n### Fixed\n\n- Fixed sync.\n`,
    });
    readRelease.mockReturnValue({
      ...nightlyRelease,
      tag_name: stableTag,
      prerelease: false,
      body: `${headline}\r\n### Fixed\r\n- Fixed sync.`,
    });
    expect((await resolvePromotion(cwd, repo, headline, tag)).resumeRunId).toBe(2);
    await expect(resolvePromotion(cwd, repo, "A different headline", tag)).rejects.toThrow(
      "Resume with its original headline",
    );
    readRelease.mockReturnValue({
      ...nightlyRelease,
      tag_name: stableTag,
      prerelease: false,
      body: `${headline}\n### Fixed\n- A different entry.`,
    });
    await expect(resolvePromotion(cwd, repo, headline, tag)).rejects.toThrow(
      "notes do not match its source change files",
    );
  } finally {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  }
});

const release = (
  id: number,
  tag: string,
  publishedAt: string,
  overrides: Partial<{ draft: boolean; immutable: boolean; prerelease: boolean }> = {},
) => ({
  draft: false,
  id,
  immutable: true,
  prerelease: true,
  published_at: publishedAt,
  tag_name: tag,
  ...overrides,
});

test("nightly retention requires age, verified immutable bytes, and no live feed reference", () => {
  const newest = "v0.2.2-nightly.20260818.5";
  const young = "v0.2.2-nightly.20260810.4";
  const protectedTag = "v0.2.2-nightly.20260720.3";
  const unverified = "v0.2.2-nightly.20260719.2";
  const deletable = "v0.2.2-nightly.20260718.1";
  const plan = planNightlyRetention(
    [
      release(1, newest, "2026-08-18T03:00:00Z"),
      release(2, "v0.2.2", "2026-08-17T03:00:00Z", { prerelease: false }),
      release(3, young, "2026-08-10T03:00:00Z"),
      release(4, protectedTag, "2026-07-20T03:00:00Z"),
      release(5, unverified, "2026-07-19T03:00:00Z", { immutable: false }),
      release(6, deletable, "2026-07-18T03:00:00Z"),
    ],
    {
      keepCount: 1,
      minAgeDays: 14,
      now: new Date("2026-08-18T04:00:00Z"),
      protectedTags: new Set([protectedTag]),
      verifiedTags: new Set([newest, young, protectedTag, deletable]),
    },
  );

  expect(plan.keep).toEqual([newest]);
  expect(plan.tooYoung).toEqual([young]);
  expect(plan.protected).toEqual([protectedTag]);
  expect(plan.skippedUnverified).toEqual([unverified]);
  expect(plan.delete).toEqual([{ id: 6, tag: deletable }]);
});

test("protects Nightly enclosure tags on both download hosts and ignores other URLs", () => {
  const githubTag = "v0.2.2-nightly.20260818.3";
  const r2Tag = "v0.2.2-nightly.20260820.4";
  const asset = "Nodex.tar.xz";
  const urls = [
    githubReleaseDownloadUrl(githubTag, asset),
    releaseDownloadUrl(r2Tag, asset),
    releaseDownloadUrl("v0.2.2", asset),
    "https://github.com/other/nodex/releases/download/v0.2.2-nightly.20260818.1/Nodex.tar.xz",
  ];
  const enclosures = urls.map((url) => `<enclosure url="${url}"/>`).join("");
  const unreferenced = releaseDownloadUrl("v0.2.2-nightly.20260818.2", asset);
  expect([
    ...extractNightlyTagsFromAppcasts([`<rss><link>${unreferenced}</link>${enclosures}</rss>`]),
  ]).toEqual([githubTag, r2Tag]);
  // A parser that recovers would drop the malformed enclosure and leave its tag unprotected.
  const malformed = `<enclosure url="${releaseDownloadUrl(r2Tag, asset)}"/ x>`;
  expect(() => extractNightlyTagsFromAppcasts([`<rss>${enclosures}${malformed}</rss>`])).toThrow(
    "Nightly appcast is invalid XML.",
  );
});

test("R2 retention keeps the three newest Nightly builds and every live feed target", () => {
  const newest = "v0.2.3-nightly.20260820.11";
  const second = "v0.2.2-nightly.20260818.10";
  const third = "v0.2.2-nightly.20260818.9";
  const protectedTag = "v0.2.2-nightly.20260815.8";
  const old = "v0.2.2-nightly.20260812.7";
  const keys = [third, protectedTag, old, second, newest].map((tag) =>
    releaseObjectKey(tag, "Nodex.dmg"),
  );
  const oldArchive = releaseObjectKey(old, "Nodex.tar.xz");
  expect(
    planR2NightlyRetention(
      [...keys, oldArchive, releaseObjectKey("v0.2.2", "Nodex.dmg"), "nightly/unknown/file"],
      new Set([newest, protectedTag]),
    ),
  ).toEqual({
    keep: [newest, second, third],
    keepCount: 3,
    protected: [protectedTag],
    delete: [{ tag: old, keys: [releaseObjectKey(old, "Nodex.dmg"), oldArchive] }],
  });
});
