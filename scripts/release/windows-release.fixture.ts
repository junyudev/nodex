import { appComponentManifestName } from "../../src/shared/app-component-manifest";
import { macComponentManifest, windowsComponentManifest } from "./components";
import { windowsComponentPins, windowsProbeFixture } from "./windows-components.fixture";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseDownloadUrl } from "../../src/shared/release-download";
import { PACKAGED_BUILD_PROVENANCE_SCHEMA_VERSION } from "../package-provenance.mjs";
import type { ArchitectureBuildManifest } from "./bundle";
import { buildIdentityOf, sha256File, type ReleaseIdentity } from "./model";
import { makeMobileReleaseFixture } from "./mobile-release.fixture";
import { createWindowsArchitectureUpdate } from "./windows-updates";
import { windowsInstallerName } from "./targets";

export const fixtureIdentity = (channel: "stable" | "nightly" = "stable"): ReleaseIdentity => ({
  schemaVersion: 1,
  channel,
  sourceSha: "1".repeat(40),
  sourceTree: "6".repeat(40),
  version: "0.2.2",
  buildVersion: "1.0.1",
  tag: channel === "stable" ? "v0.2.2" : "v0.2.2-nightly.19700101.1",
  mainlineOrdinal: 1,
  sourceDate: "1970-01-01",
});

export function makeWindowsReleaseFixture(root: string, identity = fixtureIdentity()) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  const signFile = (filePath: string) =>
    sign(null, readFileSync(filePath), privateKey).toString("base64");
  const arch = "x64";
  const architecture = "windows-x64";
  const build = join(root, architecture);
  const update = join(root, `update-${architecture}`);
  mkdirSync(build, { recursive: true });
  const name = windowsInstallerName(identity.version, arch);
  const installerPath = join(build, name);
  writeFileSync(installerPath, `installer:${arch}:${identity.version}`);
  const componentsName = appComponentManifestName(identity.version, "win32-x64");
  const componentsPath = join(build, componentsName);
  writeFileSync(
    componentsPath,
    JSON.stringify(windowsComponentManifest(identity, windowsComponentPins)),
  );
  const provenancePath = join(build, "windows-build-provenance.json");
  writeFileSync(provenancePath, "provenance");
  const manifest: ArchitectureBuildManifest = {
    schemaVersion: 3,
    architecture,
    updates: "enabled",
    buildIdentity: buildIdentityOf(identity),
    sourceSha: identity.sourceSha,
    sourceTree: identity.sourceTree,
    version: identity.version,
    artifacts: [
      {
        name,
        architecture,
        role: "windows-installer",
        bytes: statSync(installerPath).size,
        sha256: sha256File(installerPath),
      },
      {
        name: componentsName,
        architecture,
        role: "components-manifest",
        bytes: statSync(componentsPath).size,
        sha256: sha256File(componentsPath),
      },
    ],
    packageProvenanceSha256: sha256File(provenancePath),
    agentSkills: { manifestSha256: "9".repeat(64), treeSha256: "a".repeat(64) },
    preparedBuild: { generation: "7".repeat(64), manifestSha256: "3".repeat(64), state: "clean" },
    runtimeLocks: {
      agentSha256: "4".repeat(64),
      browserSha256: "5".repeat(64),
      sparkleSha256: "b".repeat(64),
      nodeSha256: "c".repeat(64),
    },
    runner: { image: "test" },
  };
  const probePath = join(build, "installed-app-probe.json");
  writeFileSync(probePath, JSON.stringify(windowsProbeFixture()));
  writeFileSync(
    provenancePath,
    JSON.stringify({
      schemaVersion: 1,
      architecture,
      updates: "enabled",
      buildIdentity: buildIdentityOf(identity),
      artifacts: manifest.artifacts,
      runtimeLocks: manifest.runtimeLocks,
      preparedManifestSha256: manifest.preparedBuild.manifestSha256,
      installedProbeSha256: sha256File(probePath),
    }),
  );
  writeFileSync(
    join(build, "architecture-build.json"),
    JSON.stringify({ ...manifest, packageProvenanceSha256: sha256File(provenancePath) }),
  );
  createWindowsArchitectureUpdate({
    architecture: arch,
    identity,
    installerPath,
    outputDirectory: update,
    publishedAt: "1970-01-01T00:00:00Z",
    releaseNotes: "Release <notes> & details",
    publicKey: rawPublicKey,
    sign: signFile,
    sealAppcast: () => {},
  });
  return {
    windowsX64Directory: build,
    windowsX64UpdateDirectory: update,
    windowsPublicKey: rawPublicKey,
  };
}

export function makeReleaseFixture(root: string, channel: "stable" | "nightly" = "stable") {
  const identity = fixtureIdentity(channel);
  const windows = makeWindowsReleaseFixture(root, identity);
  const arm64Directory = join(root, "macos-arm64");
  const arm64UpdateDirectory = join(root, "update-macos-arm64");
  mkdirSync(arm64Directory);
  mkdirSync(arm64UpdateDirectory);
  const signature = `${"A".repeat(86)}==`;
  const fileIdentity = (directory: string, name: string) => ({
    name,
    bytes: statSync(join(directory, name)).size,
    sha256: sha256File(join(directory, name)),
  });
  const artifacts = (
    [
      [`Nodex-${identity.version}-arm64.dmg`, "dmg"],
      [`Nodex-${identity.version}-arm64.tar.xz`, "sparkle-full"],
      [appComponentManifestName(identity.version, "darwin-arm64"), "components-manifest"],
    ] as const
  ).map(([name, role]) => {
    writeFileSync(
      join(arm64Directory, name),
      role === "components-manifest"
        ? JSON.stringify(macComponentManifest(identity))
        : `macos:${name}`,
    );
    return { ...fileIdentity(arm64Directory, name), architecture: "arm64", role };
  });
  writeFileSync(
    join(arm64Directory, "architecture-build.json"),
    JSON.stringify({
      ...JSON.parse(
        readFileSync(join(windows.windowsX64Directory, "architecture-build.json"), "utf8"),
      ),
      architecture: "arm64",
      artifacts,
    }),
  );
  const full = {
    ...fileIdentity(arm64Directory, `Nodex-${identity.version}-arm64.tar.xz`),
    edSignature: signature,
    url: releaseDownloadUrl(identity.tag, `Nodex-${identity.version}-arm64.tar.xz`),
  };
  const appcastName = `Nodex-${identity.version}-appcast-arm64.xml`;
  writeFileSync(
    join(arm64UpdateDirectory, appcastName),
    `<?xml version="1.0"?><rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:version>${identity.buildVersion}</sparkle:version><sparkle:shortVersionString>${identity.version}</sparkle:shortVersionString><sparkle:minimumSystemVersion>15.0</sparkle:minimumSystemVersion><enclosure url="${full.url}" length="${full.bytes}" sparkle:edSignature="${signature}"/></item></channel></rss>`,
  );
  writeFileSync(
    join(arm64UpdateDirectory, `Nodex-${identity.version}-update-arm64.json`),
    JSON.stringify({
      architecture: "arm64",
      channel: identity.channel,
      schemaVersion: 3,
      sourceSha: identity.sourceSha,
      tag: identity.tag,
      full,
      deltas: [],
      appcast: {
        ...fileIdentity(arm64UpdateDirectory, appcastName),
        feedPath: `updates/${identity.channel}/arm64/appcast.xml`,
      },
      target: {
        version: identity.version,
        buildVersion: identity.buildVersion,
        bundleId: "app.jyu.nodex",
        packageProvenanceSchema: PACKAGED_BUILD_PROVENANCE_SCHEMA_VERSION,
        teamIdentifier: "8HGUT3HC4Z",
      },
    }),
  );
  return {
    ...windows,
    ...makeMobileReleaseFixture(root, identity),
    arm64Directory,
    arm64UpdateDirectory,
    identity,
  };
}
