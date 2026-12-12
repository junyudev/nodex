/**
 * Browser peers and the primary app-server are independently supplied.
 * Compatibility is therefore an exact, conformance-tested artifact relation,
 * not a version-ordering guess between two unrelated Codex executables.
 */
export const TESTED_BROWSER_APP_SERVER_PAIRS = Object.freeze([
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "93964f27dbf1e66e88abb933a8dc31e8e8985228ed3a12d001edff8753d082c2",
      protocolSchemaFingerprint: "5d0376ba2d974b6af0c2655314f29e8d70352f83c20376e780c80998f79107aa",
      runtimeVersion: "0.177.3",
      sourceCommit: "58a34cdec07973026e933ce8ee6d436df11d22b9",
      targetArch: "x64",
      targetPlatform: "win32",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1209.21633",
      manifestSha256: "8818d30ae88655b82f52256feb359af42014a38db1360639521463da366e1ed8",
      peerCliVersion: "0.177.0-alpha.2.1",
      targetArch: "x64",
      targetPlatform: "win32",
    }),
  }),
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "6c349112a1c3e95cabaea1114cb4ef64b9d300a140cf57ccbbc332ebc3a9bd2b",
      protocolSchemaFingerprint: "5d0376ba2d974b6af0c2655314f29e8d70352f83c20376e780c80998f79107aa",
      runtimeVersion: "0.177.3",
      sourceCommit: "58a34cdec07973026e933ce8ee6d436df11d22b9",
      targetArch: "arm64",
      targetPlatform: "win32",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1209.21633",
      manifestSha256: "33af1f8015373e2916b6a5da2578387ade290d8440891ea8cb47fc2c524a09c7",
      peerCliVersion: "0.177.0-alpha.2.1",
      targetArch: "arm64",
      targetPlatform: "win32",
    }),
  }),
  Object.freeze({
    appServer: Object.freeze({
      entrypointSha256: "cc8389183181e651fcab5c92413918be51dfaf8fda5b03fb610dd52546fff377",
      protocolSchemaFingerprint: "5d0376ba2d974b6af0c2655314f29e8d70352f83c20376e780c80998f79107aa",
      runtimeVersion: "0.177.3",
      sourceCommit: "58a34cdec07973026e933ce8ee6d436df11d22b9",
      targetArch: "arm64",
      targetPlatform: "darwin",
    }),
    browser: Object.freeze({
      browserPluginVersion: "26.1209.21633",
      manifestSha256: "2715c143e04b654c5b672d7473b9d18ea3c8e06a3d53372f42d1b4ee0fa6e897",
      peerCliVersion: "0.177.0-alpha.2.1",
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
