import { writePackagedStockNodeFixture } from "./testing/packaged-stock-node-fixture";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vite-plus/test";

import {
  assertPackagedMacCodeObjectEntitlements,
  assertPackagedRunStopped,
  readPackagedRunProcesses,
  assertContentAddressedStoreMigrationBackup,
  assertPackagedStockNodeLayout,
  isPackagedAppReady,
  parseMacCodeSigningEntitlements,
  readPackagedAppRuntimeLogs,
  removePrivateTemporaryDirectory,
  resolveNodexNativeCodeObjects,
  selectPackagedSmokeProjectId,
  smokeDictationHelper,
} from "./verify-native-runtime";
import { NATIVE_RUNTIME_BINARY_PATHS, parseNativeRuntimeManifest } from "./native-runtime-manifest";
import { MAC_DICTATION_HELPER_PROTOCOL_VERSION } from "../src/main/dictation/mac-dictation-native-helper-client";
import { isPreservedNodeRuntimeVendorCode } from "./sign-macos-runtime.mjs";
import {
  acquireIsolatedRunLease,
  markIsolatedRunClaimReady,
  publishIsolatedRunClaim,
} from "../src/main/core-client/isolated-run-ownership";

const temporaryDirectories: string[] = [];

/** What the main app must hold, written out so that the check is not measured by its own table. */
const mainAppDevices: Readonly<Record<string, true>> = {
  "com.apple.security.device.audio-input": true,
  "com.apple.security.device.camera": true,
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    if (!fs.existsSync(directory)) continue;
    fs.chmodSync(directory, 0o700);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === "win32")("packaged native runtime verification", () => {
  test("retains component activation evidence when Core fills the diagnostic tail", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-packaged-component-logs-"));
    temporaryDirectories.push(home);
    const logs = path.join(home, "logs");
    const activation = JSON.stringify({ msg: "Component installed", component: "codex" });
    fs.mkdirSync(logs);
    fs.writeFileSync(path.join(logs, "backend-2026-01-01-000.log"), activation + "\n");
    fs.writeFileSync(path.join(logs, "core-2026-01-01-000.log"), "Core output\n".repeat(8_192));

    expect(readPackagedAppRuntimeLogs(home, "backend").split("\n")).toContain(activation);
  });

  const createDictationHelperApp = (protocolVersion: number): string => {
    const appPath = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-dictation-smoke-"));
    temporaryDirectories.push(appPath);
    const bin = path.join(appPath, "Contents/Resources/bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, "nodex-dictation-helper"),
      `#!/usr/bin/env node
const readline = require("node:readline");
let requests = 0;
process.stdout.write(JSON.stringify({ type: "ready", protocolVersion: ${protocolVersion} }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const expected = requests++ === 0 ? "replaceBindings" : "capabilities";
  if (request.type !== expected) process.exit(2);
  if (request.type === "replaceBindings" && request.bindings.length !== 0) process.exit(3);
  const value = request.type === "replaceBindings"
    ? { applied: true, generation: request.generation }
    : { inputMonitoring: false, accessibility: false };
  process.stdout.write(JSON.stringify({ type: "response", id: request.id, ok: true, value }) + "\\n");
}).on("close", () => process.exit(requests === 2 ? 0 : 4));
`,
      { mode: 0o755 },
    );
    return appPath;
  };

  test("smokes the current dictation handshake, empty bindings, capabilities and clean exit", async () => {
    await expect(
      smokeDictationHelper(createDictationHelperApp(MAC_DICTATION_HELPER_PROTOCOL_VERSION)),
    ).resolves.toBeUndefined();
  });

  test("rejects an incompatible dictation handshake with its version instead of timing out", async () => {
    const incompatibleVersion = MAC_DICTATION_HELPER_PROTOCOL_VERSION - 1;
    await expect(
      smokeDictationHelper(createDictationHelperApp(incompatibleVersion)),
    ).rejects.toThrow(
      `protocol is ${incompatibleVersion}, expected ${MAC_DICTATION_HELPER_PROTOCOL_VERSION}`,
    );
  });

  test("keeps Nodex signature and entitlement verification disjoint from preserved vendor code", () => {
    const appPath = "/signed/Nodex.app";
    const manifest = parseNativeRuntimeManifest({
      schemaVersion: 4,
      productVersion: "0.2.3",
      minimumMacOS: "15.0",
      targetArch: "arm64",
      targetPlatform: "darwin",
      rustTarget: "aarch64-apple-darwin",
      binaries: Object.entries(NATIVE_RUNTIME_BINARY_PATHS).map(([name, bundlePath]) => ({
        name,
        bundlePath,
        file: name,
        sourceSize: 1,
        sourceSha256: "a".repeat(64),
      })),
    });
    const codeObjects = resolveNodexNativeCodeObjects(appPath, manifest);
    expect(codeObjects).toHaveLength(manifest.binaries.length + 4);
    expect(codeObjects).toContain(
      path.join(appPath, "Contents/Resources/native/nodex-browser-peer.node"),
    );
    expect(codeObjects).toContain(
      path.join(appPath, "Contents/Resources/native/nodex-clipboard.node"),
    );
    expect(codeObjects).toContain(
      path.join(appPath, "Contents/Resources/native/nodex-devicecheck.node"),
    );
    expect(codeObjects).toContain(
      path.join(appPath, "Contents/Resources/native/nodex-notifications.node"),
    );
    for (const artifactPath of codeObjects) {
      expect(isPreservedNodeRuntimeVendorCode(appPath, artifactPath)).toBe(false);
    }
    const node = path.join(appPath, "Contents/Resources/node-runtime/node");
    expect(isPreservedNodeRuntimeVendorCode(appPath, node)).toBe(true);
    expect(codeObjects).not.toContain(node);
  });

  test("parses boolean capabilities from codesign entitlement output", () => {
    expect(
      parseMacCodeSigningEntitlements(`
        Executable=/Applications/Nodex.app/Contents/MacOS/Nodex
        <plist version="1.0"><dict>
          <key>com.apple.security.device.audio-input</key><true/>
          <key>com.apple.security.cs.allow-jit</key><false/>
          <key>application-identifier</key><string>TEAM.app.jyu.nodex</string>
        </dict></plist>
      `),
    ).toEqual({
      "application-identifier": "present",
      "com.apple.security.cs.allow-jit": false,
      "com.apple.security.device.audio-input": true,
    });
  });

  test("accepts devices only on the main app while preserving Electron helper runtime needs", () => {
    expect(() =>
      assertPackagedMacCodeObjectEntitlements([
        {
          artifactPath: "/Applications/Nodex.app",
          entitlements: mainAppDevices,
          role: "main-app",
        },
        {
          artifactPath: "/Applications/Nodex.app/Contents/Frameworks/Nodex Helper.app",
          entitlements: { "com.apple.security.cs.allow-jit": true },
          role: "electron-helper",
        },
        {
          artifactPath: "/Applications/Nodex.app/Contents/Resources/bin/nodex-core",
          entitlements: {},
          role: "native-helper",
        },
        {
          artifactPath: "/Applications/Nodex.app/Contents/Frameworks/Sparkle.framework",
          entitlements: {},
          role: "sparkle",
        },
      ]),
    ).not.toThrow();
  });

  test.each(Object.keys(mainAppDevices))(
    "rejects a main app without %s and any child role with it",
    (entitlement) => {
      const { [entitlement]: _, ...others } = mainAppDevices;
      expect(() =>
        assertPackagedMacCodeObjectEntitlements([
          { artifactPath: "/Applications/Nodex.app", entitlements: others, role: "main-app" },
        ]),
      ).toThrow(`Packaged main app lacks ${entitlement}`);

      for (const role of ["electron-helper", "native-helper", "sparkle"] as const) {
        expect(() =>
          assertPackagedMacCodeObjectEntitlements([
            {
              artifactPath: "/Applications/Nodex.app",
              entitlements: mainAppDevices,
              role: "main-app",
            },
            {
              artifactPath: `/Applications/Nodex.app/${role}`,
              entitlements: { [entitlement]: true },
              role,
            },
          ]),
        ).toThrow(`${entitlement} leaked outside the main app`);
      }
    },
  );

  test("rejects App Sandbox microphone and Electron runtime capabilities on native code", () => {
    expect(() =>
      assertPackagedMacCodeObjectEntitlements([
        {
          artifactPath: "/Applications/Nodex.app",
          entitlements: { ...mainAppDevices, "com.apple.security.device.microphone": true },
          role: "main-app",
        },
      ]),
    ).toThrow("App Sandbox microphone entitlement");

    for (const role of ["native-helper", "sparkle"] as const) {
      for (const entitlement of [
        "com.apple.security.cs.allow-dyld-environment-variables",
        "com.apple.security.cs.allow-jit",
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.disable-library-validation",
      ]) {
        expect(() =>
          assertPackagedMacCodeObjectEntitlements([
            {
              artifactPath: "/Applications/Nodex.app",
              entitlements: mainAppDevices,
              role: "main-app",
            },
            {
              artifactPath: `/Applications/Nodex.app/${role}`,
              entitlements: { [entitlement]: true },
              role,
            },
          ]),
        ).toThrow("Non-Electron code object carries Electron runtime entitlements");
      }
    }
  });

  test("verifies the migration backup digest encoded in its filename", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-migration-backup-"));
    temporaryDirectories.push(directory);
    const bytes = Buffer.from("content-addressed Store backup");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const backupPath = path.join(directory, `v130-to-v132-${digest}.db`);
    fs.writeFileSync(backupPath, bytes);

    const transition = { sourceRevision: 130, targetRevision: 132 };
    expect(() => assertContentAddressedStoreMigrationBackup(backupPath, transition)).not.toThrow();
    expect(() =>
      assertContentAddressedStoreMigrationBackup(backupPath, {
        sourceRevision: 130,
        targetRevision: 131,
      }),
    ).toThrow("transition does not match the runtime");
    fs.appendFileSync(backupPath, "tampered");
    expect(() => assertContentAddressedStoreMigrationBackup(backupPath, transition)).toThrow(
      "digest does not match its filename",
    );
  });

  test("uses the one Project returned by fresh-Profile bootstrap", () => {
    expect(selectPackagedSmokeProjectId([{ id: "019c-generated-project" }])).toBe(
      "019c-generated-project",
    );
    expect(() => selectPackagedSmokeProjectId([])).toThrow(
      "expected one bootstrapped Project, found 0",
    );
    expect(() =>
      selectPackagedSmokeProjectId([{ id: "project-one" }, { id: "project-two" }]),
    ).toThrow("expected one bootstrapped Project, found 2");
  });

  test("requires one supervised host and Core generation to reach packaged app readiness", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-packaged-app-ready-"));
    temporaryDirectories.push(directory);
    const nodexHome = path.join(directory, "profile");
    fs.mkdirSync(nodexHome, { mode: 0o700 });
    const runId = randomUUID();
    const lease = acquireIsolatedRunLease({
      nodexHome,
      runId,
      supervisorPid: process.pid,
    });
    const descriptorPath = path.join(nodexHome, "run/core/core.json");
    const expectedCoreSha256 = "a".repeat(64);
    const readiness = () =>
      isPackagedAppReady({
        descriptorPath,
        expectedCoreSha256,
        expectedHostPid: process.pid,
        nodexHome,
        runId,
      });

    try {
      expect(readiness()).toBe(false);
      publishIsolatedRunClaim({ nodexHome, runId, hostPid: process.pid });
      expect(readiness()).toBe(false);
      fs.mkdirSync(path.dirname(descriptorPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        descriptorPath,
        `${JSON.stringify({
          artifact: { sha256: expectedCoreSha256 },
          manifest_digest: "b".repeat(64),
          pid: 42,
          start_nonce: "packaged-smoke-core",
        })}\n`,
      );
      markIsolatedRunClaimReady({ nodexHome, runId });

      expect(readiness()).toBe(true);
      expect(() =>
        isPackagedAppReady({
          descriptorPath,
          expectedCoreSha256,
          expectedHostPid: process.pid + 1,
          nodexHome,
          runId,
        }),
      ).toThrow("readiness belongs to another host generation");
    } finally {
      lease.release();
    }
  });
  test("validates detached stock Node resources and rejects obsolete ripgrep", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-native-runtime-layout-"));
    temporaryDirectories.push(directory);
    writePackagedStockNodeFixture(path.join(directory, "Resources"));
    expect(() => assertPackagedStockNodeLayout(directory)).not.toThrow();
    fs.mkdirSync(path.join(directory, "Resources/bin"), { recursive: true });
    fs.writeFileSync(path.join(directory, "Resources/bin/rg"), "obsolete");
    expect(() => assertPackagedStockNodeLayout(directory)).toThrow("obsolete duplicate path");
  });

  test("removes Core search caches with read-only directories", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-native-runtime-cleanup-"));
    temporaryDirectories.push(directory);
    const cacheDirectory = path.join(
      directory,
      "profile/search-snapshots/.reusable/pages/page-hash",
    );
    fs.mkdirSync(cacheDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(cacheDirectory, "body.nested.md"), "body\n", {
      mode: 0o400,
    });
    fs.chmodSync(cacheDirectory, 0o500);
    fs.chmodSync(path.dirname(cacheDirectory), 0o500);

    removePrivateTemporaryDirectory(directory);

    expect(fs.existsSync(directory)).toBe(false);
  });
});

test.skipIf(process.platform !== "darwin")(
  "the shutdown gate finds an owned helper outside the bundle after its Main exits",
  async () => {
    const home = fs.mkdtempSync("/tmp/ndx-gate-");
    temporaryDirectories.push(home);
    const helperSource = "setInterval(() => {}, 1000)";
    const launcher = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
    import { spawn } from 'node:child_process';
    const helper = spawn(process.execPath, ['--eval', ${JSON.stringify(helperSource)}], {
      detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: ${JSON.stringify(home)}, PRIVATE_VALUE: 'must-not-be-logged' },
    });
    console.log(helper.pid);
    helper.unref();
  `,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let output = "";
    launcher.stdout!.on("data", (chunk) => {
      output += String(chunk);
    });
    const pid = await new Promise<number>((resolve, reject) => {
      launcher.once("error", reject);
      launcher.once("close", (code) =>
        code === 0 ? resolve(Number(output.trim())) : reject(new Error(`Launcher exited ${code}`)),
      );
    });
    try {
      expect(pid).toBeGreaterThan(1);
      expect(readPackagedRunProcesses(home).map((p) => p.pid)).toContain(pid);
      const failure = await assertPackagedRunStopped(home, 100).catch((error) => error as Error);
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain(`${pid} `);
      expect(String(failure)).toContain(path.basename(process.execPath));
      expect(String(failure)).not.toContain("must-not-be-logged");
    } finally {
      // Reconfirm marker ownership before signalling this test's reparented helper.
      if (readPackagedRunProcesses(home).some((p) => p.pid === pid)) process.kill(pid, "SIGKILL");
      await assertPackagedRunStopped(home);
    }
  },
);
