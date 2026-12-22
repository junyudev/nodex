/**
 * Browser peers and the primary app-server are independently supplied.
 * Compatibility is therefore an exact, conformance-tested artifact relation,
 * not a version-ordering guess between two unrelated Codex executables.
 */
export const TESTED_BROWSER_APP_SERVER_PAIRS = Object.freeze([
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "a6820f2e507da17ca63f7d27b0ab1dae8481895f99f8f3192924c6c0fddd2213",
      protocolSchemaFingerprint: "718c532fea5b63b823bd29f315e20fa2349c8687877f30b41abde64983237e45",
      runtimeVersion: "0.179.0",
      sourceCommit: "def35dcf1e9d26e96d542cbe87d9db15d088cb6b",
      targetArch: "x64",
      targetPlatform: "win32",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1215.22330",
      manifestSha256: "589817a34a432f5fd1e83600358c01b5868d8b873fcfd417c2679b19d4cc0117",
      peerCliVersion: "0.179.0-alpha.5.1",
      targetArch: "x64",
      targetPlatform: "win32",
    }),
  }),
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "324271badd93dfeec8e27adf65f393e9d8a9b8def4bc6ffacfae9635f81dc10c",
      protocolSchemaFingerprint: "718c532fea5b63b823bd29f315e20fa2349c8687877f30b41abde64983237e45",
      runtimeVersion: "0.179.0",
      sourceCommit: "def35dcf1e9d26e96d542cbe87d9db15d088cb6b",
      targetArch: "arm64",
      targetPlatform: "win32",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1215.22330",
      manifestSha256: "56cf23402799441b2fda615ed7e166980744c8eceaa6d45c9b1ea86e30b04268",
      peerCliVersion: "0.179.0-alpha.5.1",
      targetArch: "arm64",
      targetPlatform: "win32",
    }),
  }),
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "dff4bebb18d09865a49a8175b4872cbeebeef752e60cdce0d061fa94ad5ab7bf",
      protocolSchemaFingerprint: "718c532fea5b63b823bd29f315e20fa2349c8687877f30b41abde64983237e45",
      runtimeVersion: "0.179.0",
      sourceCommit: "def35dcf1e9d26e96d542cbe87d9db15d088cb6b",
      targetArch: "arm64",
      targetPlatform: "darwin",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1215.22330",
      manifestSha256: "aa1e12f0a6d5644e9ebc7d23d3bf86ccbe8fb3f444933bc625f1a39d94413e94",
      peerCliVersion: "0.179.0-alpha.5.1",
      targetArch: "arm64",
      targetPlatform: "darwin",
    }),
  }),
]);

const identitiesEqual = (left, right) => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && left[key] === right[key])
  );
};

export function isTestedBrowserAppServerPair(
  appServer,
  browser,
  testedPairs = TESTED_BROWSER_APP_SERVER_PAIRS,
) {
  return testedPairs.some(
    (pair) => identitiesEqual(pair.appServer, appServer) && identitiesEqual(pair.browser, browser),
  );
}

export function projectBundledAppServerRuntimeIdentity(metadata) {
  return {
    entrypointSha256: metadata.releaseAsset.entrypointSha256,
    protocolSchemaFingerprint: metadata.protocolSchemaFingerprint,
    runtimeVersion: metadata.appServerRuntimeVersion,
    sourceCommit: metadata.sourceRevision.commit,
    targetArch: metadata.targetArch,
    targetPlatform: metadata.targetPlatform,
  };
}

export function projectBrowserPeerRuntimeIdentity(metadata, manifestSha256) {
  return {
    browserPluginVersion: metadata.browserPlugin.version,
    manifestSha256,
    peerCliVersion: metadata.runtimeVersions.codexCli,
    targetArch: metadata.targetArch,
    targetPlatform: metadata.targetPlatform,
  };
}
