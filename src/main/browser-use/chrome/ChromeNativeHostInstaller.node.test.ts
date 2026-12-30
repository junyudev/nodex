import {
  resolveChromeNativeMessagingManifestPaths,
  withMacChromiumFamilies,
} from "./ChromeBrowserFamilyRegistry";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { TEST_CHROME_AUTHORITY, TEST_CHROME_HOST_NAME } from "./chrome-test-fixture";
import {
  ChromeHostRegistrationInUse,
  createChromeNativeHostManifest,
  installChromeNativeHost,
  readChromeNativeHostIdentity,
  removeWindowsChromeNativeHostResources,
  resolveChromeNativeHostRegistryPaths,
  type ChromeNativeHostInstallerOptions,
} from "./ChromeNativeHostInstaller";

const temporaryRoots: string[] = [];
const peerIdentity = { signingIdentifier: "com.openai.chrome-host", teamId: "TESTTEAM1A" };

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { force: true, recursive: true })),
  );
});

async function makeRuntimeFile(root: string, name: string, executable: boolean): Promise<string> {
  const filePath = path.join(root, name);
  await fs.writeFile(filePath, name, { mode: executable ? 0o700 : 0o600 });
  return filePath;
}

async function makeInstallerOptions(
  root: string,
  runtimeRoot = path.join(root, "packaged", "Resources", "browser-runtime"),
): Promise<ChromeNativeHostInstallerOptions> {
  await fs.mkdir(runtimeRoot, { recursive: true });
  const runtimePaths = {
    browserClientPath: await makeRuntimeFile(runtimeRoot, "browser-client.mjs", false),
    browserServicePath: await makeRuntimeFile(runtimeRoot, "browser-service.mjs", false),
    codexCliPath: await makeRuntimeFile(runtimeRoot, "codex", true),
    nativeHostPath: await makeRuntimeFile(runtimeRoot, "ChatGPT for Chrome", true),
    nodePath: await makeRuntimeFile(runtimeRoot, "node", true),
    nodeModuleDirs: [path.join(runtimeRoot, "node_modules")],
    nodeReplPath: await makeRuntimeFile(runtimeRoot, "node-repl.mjs", false),
    resourcesPath: runtimeRoot,
  };
  await fs.mkdir(runtimePaths.nodeModuleDirs[0]!, { mode: 0o700 });
  const nativeHostBytes = await fs.readFile(runtimePaths.nativeHostPath);
  return {
    authority: TEST_CHROME_AUTHORITY,
    channel: "prod",
    expectedNativeHost: {
      sha256: createHash("sha256").update(nativeHostBytes).digest("hex"),
      signingTeamId: peerIdentity.teamId,
      size: nativeHostBytes.byteLength,
    },
    homeDirectory: path.join(root, "home"),
    runtimePaths,
    runtimeStateHome: path.join(root, "profile", "agent"),
    runtimeVersion: "26.901.20858",
    verifyNativeHost: async () => peerIdentity,
  };
}

async function makeInstallRoot(scenario: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `nodex-chrome-${scenario}-`));
  temporaryRoots.push(root);
  return await fs.realpath(root);
}

async function writeForeignManifest(
  manifestPath: string,
  target: string,
  temporary = false,
): Promise<Buffer> {
  const manifest = createChromeNativeHostManifest(TEST_CHROME_AUTHORITY, target, temporary);
  const bytes = Buffer.from(JSON.stringify(manifest));
  await fs.mkdir(path.dirname(manifestPath), { mode: 0o700, recursive: true });
  await fs.writeFile(manifestPath, bytes, { mode: 0o600 });
  return bytes;
}

// The fixture installs against macOS manifest paths and POSIX permissions.
describe.skipIf(process.platform === "win32")("Chrome native host installer", () => {
  test("installs manifests against a verified Profile-owned native-host closure", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-install-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);
    const authority = withMacChromiumFamilies(options.authority);
    const verifiedPaths: string[] = [];

    const result = await installChromeNativeHost({
      ...options,
      authority,
      verifyNativeHost: async (nativeHostPath) => {
        verifiedPaths.push(nativeHostPath);
        return peerIdentity;
      },
    });

    const expectedClosure = path.join(
      await fs.realpath(options.runtimeStateHome),
      "chrome-control",
      "native-host-v2",
      options.expectedNativeHost.sha256,
    );
    expect(result.nativeHostPath).toBe(path.join(expectedClosure, "native-host"));
    expect(result.nativeHostPath).not.toBe(options.runtimePaths.nativeHostPath);
    expect(result.peerIdentity).toEqual(peerIdentity);
    expect(verifiedPaths).toEqual([
      await fs.realpath(options.runtimePaths.nativeHostPath),
      result.nativeHostPath,
      result.nativeHostPath,
    ]);
    expect(await fs.readdir(path.dirname(options.runtimePaths.nativeHostPath))).toEqual([
      "ChatGPT for Chrome",
      "browser-client.mjs",
      "browser-service.mjs",
      "codex",
      "node",
      "node-repl.mjs",
      "node_modules",
    ]);

    expect(result.registryPaths).toEqual([
      path.join(
        await fs.realpath(options.homeDirectory),
        "Library",
        "Application Support",
        "OpenAI",
        "Codex",
        "chrome-native-hosts-v2.json",
      ),
      path.join(await fs.realpath(options.runtimeStateHome), "chrome-native-hosts-v2.json"),
    ]);
    const registries = await Promise.all(
      result.registryPaths.map(
        async (registryPath) =>
          JSON.parse(await fs.readFile(registryPath, "utf8")) as {
            entries: Array<Record<string, unknown>>;
            schemaVersion: number;
          },
      ),
    );
    expect(registries[1]).toEqual(registries[0]);
    expect(registries[0]?.schemaVersion).toBe(2);
    expect(registries[0]?.entries).toHaveLength(1);
    const entry = registries[0]!.entries[0]!;
    expect(entry).toEqual({
      appServerProtocolVersion: 2,
      appVersion: "26.901.20858",
      channel: "prod",
      cliVersion: "26.901.20858",
      entryId: expect.stringMatching(/^codex-runtime-[a-f0-9]{32}$/u),
      extensionBuildChannels: ["prod"],
      extensionIds: TEST_CHROME_AUTHORITY.extensionIds,
      installId: expect.stringMatching(/^codex-install-[a-f0-9]{32}$/u),
      nativeHostNames: [TEST_CHROME_HOST_NAME],
      nativeHostProtocolVersion: 2,
      nativeHostVersion: "26.901.20858",
      paths: {
        browserClientPath: await fs.realpath(options.runtimePaths.browserClientPath),
        browserServicePath: await fs.realpath(options.runtimePaths.browserServicePath),
        codexCliPath: await fs.realpath(options.runtimePaths.codexCliPath),
        codexHome: await fs.realpath(options.runtimeStateHome),
        extensionHostPath: result.nativeHostPath,
        nodeModuleDirs: await Promise.all(
          options.runtimePaths.nodeModuleDirs.map((directory) => fs.realpath(directory)),
        ),
        nodePath: await fs.realpath(options.runtimePaths.nodePath),
        nodeReplPath: await fs.realpath(options.runtimePaths.nodeReplPath),
        resourcesPath: await fs.realpath(options.runtimePaths.resourcesPath),
      },
      presence: {
        lastSeenAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
        pid: process.pid,
        startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
      },
      proxyHost: "127.0.0.1",
      proxyPort: 0,
      schemaVersion: 2,
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
    });
    expect(result.manifestPaths).toHaveLength(4);
    for (const browser of ["Dia", "Arc"]) {
      const file = path.join(
        await fs.realpath(options.homeDirectory),
        "Library",
        "Application Support",
        browser,
        "User Data",
        "NativeMessagingHosts",
        `${TEST_CHROME_HOST_NAME}.json`,
      );
      expect(result.manifestPaths).toContain(file);
      expect(await fs.readFile(file, "utf8")).toBe(
        await fs.readFile(result.manifestPaths[0]!, "utf8"),
      );
    }
    const manifest = JSON.parse(await fs.readFile(result.manifestPaths[0]!, "utf8")) as Record<
      string,
      unknown
    >;
    expect(manifest).toEqual({
      allowed_origins: TEST_CHROME_AUTHORITY.extensionIds.map(
        (extensionId) => `chrome-extension://${extensionId}/`,
      ),
      description: "ChatGPT browser native messaging host",
      name: TEST_CHROME_HOST_NAME,
      path: result.nativeHostPath,
      type: "stdio",
    });
    expect((await fs.stat(result.nativeHostPath)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(result.registryPaths[0]!)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(result.manifestPaths[0]!)).mode & 0o777).toBe(0o644);

    const firstEntryId = entry.entryId;
    const second = await installChromeNativeHost({ ...options, authority });
    expect(second).toEqual(result);
    const secondRegistry = JSON.parse(await fs.readFile(second.registryPaths[0]!, "utf8")) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(secondRegistry.entries).toHaveLength(1);
    expect(secondRegistry.entries[0]?.entryId).toBe(firstEntryId);
  });

  test("shares trusted registrations in production and claims the free paths", async () => {
    const root = await makeInstallRoot("share");
    const options = await makeInstallerOptions(root);
    const authority = withMacChromiumFamilies(options.authority);
    const manifestPaths = resolveChromeNativeMessagingManifestPaths(
      options.homeDirectory,
      authority,
    );
    const sharedPaths = manifestPaths.slice(0, 2);
    const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
    const original = await Promise.all(
      sharedPaths.map((file) => writeForeignManifest(file, foreignHost)),
    );
    const identityReads: string[] = [];

    const result = await installChromeNativeHost({
      ...options,
      authority,
      readNativeHostIdentity: async (file) => {
        identityReads.push(file);
        return peerIdentity;
      },
    });

    expect(result.manifestPaths).toEqual(manifestPaths);
    expect(result.blockedManifestPaths).toEqual([]);
    expect(identityReads).toEqual([foreignHost]);
    expect(await Promise.all(sharedPaths.map((file) => fs.readFile(file)))).toEqual(original);
    for (const file of manifestPaths.slice(2)) {
      expect(JSON.parse(await fs.readFile(file, "utf8")).path).toBe(result.nativeHostPath);
    }
  });

  test.each(["teamId", "signingIdentifier"] as const)(
    "rejects a foreign owner with a different %s on every path and repairs dangling registrations",
    async (field) => {
      const root = await makeInstallRoot("repair");
      const options = await makeInstallerOptions(root);
      const manifestPaths = resolveChromeNativeMessagingManifestPaths(
        options.homeDirectory,
        options.authority,
      );
      const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
      const original = await Promise.all(
        manifestPaths.map((file) => writeForeignManifest(file, foreignHost)),
      );
      const readNativeHostIdentity = async () => ({ ...peerIdentity, [field]: "different" });

      await expect(
        installChromeNativeHost({ ...options, readNativeHostIdentity }),
      ).rejects.toBeInstanceOf(ChromeHostRegistrationInUse);
      expect(await Promise.all(manifestPaths.map((file) => fs.readFile(file)))).toEqual(original);

      await fs.rm(foreignHost);
      const repaired = await installChromeNativeHost({ ...options, readNativeHostIdentity });
      expect(repaired.manifestPaths).toEqual(manifestPaths);
      for (const file of manifestPaths) {
        expect(JSON.parse(await fs.readFile(file, "utf8")).path).toBe(repaired.nativeHostPath);
      }
    },
  );

  test.each([false, true])(
    "reports an unreadable foreign owner and claims a free path (temporary registration: %s)",
    async (temporaryRegistration) => {
      const root = await makeInstallRoot("partially-blocked");
      const options = await makeInstallerOptions(root);
      const [blocked, free] = resolveChromeNativeMessagingManifestPaths(
        options.homeDirectory,
        options.authority,
      ) as readonly [string, string];
      const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
      const original = await writeForeignManifest(blocked, foreignHost, temporaryRegistration);

      const result = await installChromeNativeHost({
        ...options,
        temporaryRegistration,
        readNativeHostIdentity: async () => {
          throw new Error("code-signing identity unavailable");
        },
      });

      expect(result.manifestPaths).toEqual([free]);
      expect(result.blockedManifestPaths).toEqual([blocked]);
      expect(await fs.readFile(blocked)).toEqual(original);
      expect(JSON.parse(await fs.readFile(free, "utf8")).path).toBe(result.nativeHostPath);
    },
  );

  test("shares a trusted foreign owner for a temporary registration and leaves it on release", async () => {
    const root = await makeInstallRoot("dev-share");
    const options = await makeInstallerOptions(root);
    const manifestPaths = resolveChromeNativeMessagingManifestPaths(
      options.homeDirectory,
      options.authority,
    );
    const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
    const original = await Promise.all(
      manifestPaths.map((file) => writeForeignManifest(file, foreignHost)),
    );

    const development = await installChromeNativeHost({
      ...options,
      temporaryRegistration: true,
      readNativeHostIdentity: async () => peerIdentity,
    });

    expect(development.manifestPaths).toEqual(manifestPaths);
    expect(development.blockedManifestPaths).toEqual([]);
    expect(await Promise.all(manifestPaths.map((file) => fs.readFile(file)))).toEqual(original);
    await development.releaseRegistration!();
    expect(await Promise.all(manifestPaths.map((file) => fs.readFile(file)))).toEqual(original);
  });

  test("temporarily registers a development instance and gives back only its own manifests", async () => {
    const root = await makeInstallRoot("dev-registration");
    const options = await makeInstallerOptions(root);
    const [restored, replaced] = resolveChromeNativeMessagingManifestPaths(
      options.homeDirectory,
      options.authority,
    ) as readonly [string, string];
    const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
    const original = await writeForeignManifest(restored, foreignHost);
    await writeForeignManifest(replaced, foreignHost);
    const development = await installChromeNativeHost({
      ...options,
      temporaryRegistration: true,
      readNativeHostIdentity: async () => ({ ...peerIdentity, signingIdentifier: "different" }),
    });
    expect(JSON.parse(await fs.readFile(restored, "utf8")).path).toBe(development.nativeHostPath);
    const replacement = {
      ...JSON.parse(await fs.readFile(replaced, "utf8")),
      path: path.join(root, "another-install", "native-host"),
    };
    await fs.writeFile(replaced, JSON.stringify(replacement));
    await development.releaseRegistration!();
    expect(await fs.readFile(restored)).toEqual(original);
    expect((await fs.stat(restored)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await fs.readFile(replaced, "utf8"))).toEqual(replacement);
  });

  test("preserves a manifest replaced while its foreign host is being classified", async () => {
    const root = await makeInstallRoot("manifest-race");
    const options = await makeInstallerOptions(root);
    const [manifestPath] = resolveChromeNativeMessagingManifestPaths(
      options.homeDirectory,
      options.authority,
    );
    const foreignHost = await makeRuntimeFile(root, "foreign-native-host", true);
    const replacementHost = await makeRuntimeFile(root, "replacement-native-host", true);
    await writeForeignManifest(manifestPath!, foreignHost);

    await expect(
      installChromeNativeHost({
        ...options,
        temporaryRegistration: true,
        readNativeHostIdentity: async () => {
          await writeForeignManifest(manifestPath!, replacementHost);
          return { ...peerIdentity, signingIdentifier: "different" };
        },
      }),
    ).rejects.toThrow("registration changed during installation");
    expect(JSON.parse(await fs.readFile(manifestPath!, "utf8")).path).toBe(replacementHost);
  });

  test("collects unused old closures after a temporary installation", async () => {
    const root = await makeInstallRoot("closure-cleanup");
    const options = await makeInstallerOptions(root);
    const authority = withMacChromiumFamilies(options.authority);
    const closureRoot = path.join(options.runtimeStateHome, "chrome-control", "native-host-v2");
    const makeOldHost = async (name: string) => {
      const directory = path.join(closureRoot, name);
      await fs.mkdir(directory, { mode: 0o700, recursive: true });
      return await makeRuntimeFile(directory, "native-host", true);
    };
    const removed = await makeOldHost("a".repeat(64));
    const referenced = await makeOldHost("b".repeat(64));
    const running = await makeOldHost("c".repeat(64));
    const unknown = await makeOldHost("d".repeat(64));
    const unrelated = await makeOldHost("F".repeat(64));
    const symlink = path.join(closureRoot, "e".repeat(64));
    const regularFile = await makeRuntimeFile(closureRoot, "9".repeat(64), false);
    await fs.symlink(path.dirname(unrelated), symlink);

    const alias = path.join(root, "older-host-alias");
    await fs.symlink(referenced, alias);
    const manifestPath = resolveChromeNativeMessagingManifestPaths(
      options.homeDirectory,
      authority,
    ).at(-1)!;
    const original = await writeForeignManifest(manifestPath, alias);
    const result = await installChromeNativeHost({
      ...options,
      authority,
      temporaryRegistration: true,
      readNativeHostIdentity: async () => peerIdentity,
      isNativeHostRunning: async (target) => {
        if (target === unknown) throw new Error("process probe unavailable");
        return target === running;
      },
    });

    await expect(fs.lstat(path.dirname(removed))).rejects.toMatchObject({ code: "ENOENT" });
    for (const preserved of [result.nativeHostPath, referenced, running, unknown, unrelated]) {
      expect((await fs.stat(preserved)).isFile()).toBe(true);
    }
    expect((await fs.lstat(symlink)).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(regularFile)).isFile()).toBe(true);
    expect(await fs.readFile(manifestPath)).toEqual(original);
  });

  test("fails closed before writing when the packaged native host is rejected", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-reject-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);

    await expect(
      installChromeNativeHost({
        ...options,
        verifyNativeHost: async () => {
          throw new Error("wrong signing team");
        },
      }),
    ).rejects.toThrow("wrong signing team");
    await expect(fs.stat(options.homeDirectory)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(options.runtimeStateHome)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("preserves unrelated registry entries when the Profile moves to a new runtime root", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-registry-merge-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);
    const first = await installChromeNativeHost(options);
    const registryPath = first.registryPaths[0]!;
    const registry = JSON.parse(await fs.readFile(registryPath, "utf8")) as {
      entries: unknown[];
      schemaVersion: 2;
    };
    const unrelated = { entryId: "official-runtime-owned-by-another-install" };
    await fs.writeFile(
      registryPath,
      `${JSON.stringify({ ...registry, entries: [unrelated, ...registry.entries] }, null, 2)}\n`,
      { mode: 0o600 },
    );

    const componentRoot = path.join(
      root,
      "profile",
      "components",
      "desktop-tools",
      "archive",
      "browser-runtime",
    );
    const updated = await makeInstallerOptions(root, componentRoot);
    await installChromeNativeHost(updated);

    const merged = JSON.parse(await fs.readFile(registryPath, "utf8")) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(merged.entries).toHaveLength(2);
    expect(merged.entries).toContainEqual(unrelated);
    expect(merged.entries.find((entry) => "paths" in entry)).toMatchObject({
      paths: { resourcesPath: await fs.realpath(componentRoot) },
    });
  });

  test.each(["publish", "temporary release", "Windows give-back"])(
    "prunes only definitely missing Nodex hosts on registry %s",
    async (operation) => {
      const root = await makeInstallRoot("registry-cleanup");
      const options = await makeInstallerOptions(root);
      const registration = await installChromeNativeHost({
        ...options,
        temporaryRegistration: true,
      });
      const macHost = (profile: string) =>
        path.join(root, profile, "chrome-control", "native-host-v2", "a".repeat(64), "native-host");
      const windowsHost = (digest: string) =>
        path.win32.join(
          "C:\\deleted-profile",
          "Chrome-Control",
          "WINDOWS",
          digest,
          "Extension-Host.EXE",
        );
      const live = macHost("live-profile");
      await fs.mkdir(path.dirname(live), { recursive: true });
      await fs.writeFile(live, "host");
      await fs.symlink("looping-profile", path.join(root, "looping-profile"));
      await makeRuntimeFile(root, "non-directory-profile", false);
      const entry = (entryId: string, extensionHostPath: string) => ({
        entryId,
        paths: { extensionHostPath },
      });
      const retained = [
        entry("live", live),
        entry("unrelated", path.join(root, "deleted", "native-host")),
        entry("unresolved", macHost("looping-profile")),
        entry("uppercase-digest", windowsHost("A".repeat(64))),
      ];
      const dangling = [
        entry("deleted-mac", macHost("deleted-profile")),
        entry("not-a-directory", macHost("non-directory-profile")),
        entry("deleted-windows", windowsHost("a".repeat(64))),
      ];
      for (const registryPath of registration.registryPaths) {
        const registry = JSON.parse(await fs.readFile(registryPath, "utf8"));
        registry.entries.push(...retained, ...dangling);
        await fs.writeFile(registryPath, JSON.stringify(registry));
      }

      if (operation === "publish") {
        await installChromeNativeHost(options);
      } else if (operation === "temporary release") {
        await registration.releaseRegistration!();
      } else {
        for (const registryPath of registration.registryPaths) {
          await removeWindowsChromeNativeHostResources(
            registryPath,
            options.runtimeStateHome,
            options.authority.hostName,
          );
        }
      }

      for (const registryPath of registration.registryPaths) {
        const { entries } = JSON.parse(await fs.readFile(registryPath, "utf8"));
        expect(entries).toHaveLength(retained.length + (operation === "publish" ? 1 : 0));
        expect(entries).toEqual(expect.arrayContaining(retained));
        if (operation === "publish") {
          expect(entries).toContainEqual(
            expect.objectContaining({
              paths: expect.objectContaining({ extensionHostPath: registration.nativeHostPath }),
            }),
          );
        }
      }
    },
  );

  test("refuses to clobber an invalid existing v2 registry", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-registry-invalid-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);
    await fs.mkdir(options.homeDirectory, { mode: 0o700, recursive: true });
    await fs.mkdir(options.runtimeStateHome, { mode: 0o700, recursive: true });
    const [registryPath] = resolveChromeNativeHostRegistryPaths(
      await fs.realpath(options.homeDirectory),
      await fs.realpath(options.runtimeStateHome),
    );
    await fs.mkdir(path.dirname(registryPath!), { mode: 0o700, recursive: true });
    await fs.writeFile(registryPath!, "not-json\n", { mode: 0o600 });

    await expect(installChromeNativeHost(options)).rejects.toThrow("invalid JSON");
    expect(await fs.readFile(registryPath!, "utf8")).toBe("not-json\n");
    await expect(
      fs.stat(
        path.join(
          options.homeDirectory,
          "Library/Application Support/Google/Chrome/NativeMessagingHosts",
          `${TEST_CHROME_HOST_NAME}.json`,
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("rejects a symlink in the controlled destination chain", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-symlink-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);
    const outside = path.join(root, "outside");
    await fs.mkdir(options.runtimeStateHome, { mode: 0o700, recursive: true });
    await fs.mkdir(outside, { mode: 0o700 });
    await fs.symlink(outside, path.join(options.runtimeStateHome, "chrome-control"));

    await expect(installChromeNativeHost(options)).rejects.toThrow("not a regular directory");
    expect(await fs.readdir(outside)).toEqual([]);
  });

  test("rejects a symlink in the verified runtime parent chain", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-chrome-source-symlink-"));
    temporaryRoots.push(root);
    const options = await makeInstallerOptions(root);
    const outside = path.join(root, "outside-runtime");
    await fs.mkdir(outside, { mode: 0o700 });
    const outsideService = await makeRuntimeFile(outside, "browser-service.mjs", false);
    const linkedDirectory = path.join(options.runtimePaths.resourcesPath, "linked-runtime");
    await fs.symlink(outside, linkedDirectory);

    await expect(
      installChromeNativeHost({
        ...options,
        runtimePaths: {
          ...options.runtimePaths,
          browserServicePath: path.join(linkedDirectory, path.basename(outsideService)),
        },
      }),
    ).rejects.toThrow("non-canonical parent path");
  });
});

test("parses the exact code-signing identity reported by codesign", async () => {
  const identity = await readChromeNativeHostIdentity(
    "/runtime/native-host",
    async (command, args) => {
      expect(command).toBe("/usr/bin/codesign");
      expect(args).toEqual(["-dv", "--verbose=4", "/runtime/native-host"]);
      return [
        "Executable=/runtime/native-host",
        "Identifier=com.openai.chrome-host",
        "TeamIdentifier=TESTTEAM1A",
      ].join("\n");
    },
  );

  expect(identity).toEqual(peerIdentity);
});
