import fs from "node:fs";
import path from "node:path";

import { load } from "js-yaml";
import { describe, expect, test } from "vite-plus/test";

import { NATIVE_BRIDGES, packagedNativeBridgePath } from "../src/shared/native-bridges.mjs";
import { MAC_LANGUAGES, MAC_PRIVACY_RIGHTS } from "./macos-privacy-rights";

type ElectronBuilderConfig = import("electron-builder").Configuration;

function readBooleanPlist(filePath: string): Readonly<Record<string, boolean>> {
  const source = fs.readFileSync(filePath, "utf8");
  const entries = [...source.matchAll(/<key>\s*([^<]+?)\s*<\/key>\s*<(true|false)\s*\/>/gu)];
  const keyCount = [...source.matchAll(/<key>/gu)].length;
  if (entries.length !== keyCount) {
    throw new Error(`Expected a boolean-only entitlement plist: ${filePath}`);
  }

  const result: Record<string, boolean> = {};
  for (const [, key, value] of entries) {
    if (!key || !value || Object.hasOwn(result, key)) {
      throw new Error(`Invalid or duplicate entitlement key in ${filePath}`);
    }
    result[key] = value === "true";
  }
  return result;
}

function readStringPlistValue(filePath: string, key: string): string {
  const source = fs.readFileSync(filePath, "utf8");
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = source.match(
    new RegExp(`<key>\\s*${escapedKey}\\s*</key>\\s*<string>\\s*([^<]+?)\\s*</string>`, "u"),
  );
  if (!match?.[1]) throw new Error(`Missing string plist key ${key} in ${filePath}`);
  return match[1];
}

function readStringsFile(filePath: string): Readonly<Record<string, string>> {
  const source = fs.readFileSync(filePath, "utf8");
  return Object.fromEntries(
    [...source.matchAll(/^"([^"]+)" = "([^"]+)";$/gmu)].map(([, key, value]) => [key, value]),
  );
}

describe("electron-builder runtime resources", () => {
  test("mounts the exact Agent runtime and Skill artifacts at Resources", () => {
    const configPath = path.resolve("config/electron-builder.yml");
    const config = load(fs.readFileSync(configPath, "utf8")) as ElectronBuilderConfig;

    expect(config.afterPack).toBe("scripts/restore-packaged-runtime-closure.mjs");
    for (const platform of [config.mac, config.win]) {
      expect(platform?.extraResources).toContainEqual({
        from: "resources/third-party/codex",
        to: "third-party/codex",
        filter: ["LICENSE", "NOTICE"],
      });
    }
    expect(config.mac?.extraResources).toContainEqual({
      from: ".generated/node-runtime/darwin-arm64",
      to: "node-runtime",
      filter: ["node", "node-runtime.json", "LICENSE"],
    });
    expect(config.mac?.extraResources).toContainEqual({
      from: ".generated/ripgrep-runtime/darwin-arm64",
      to: "ripgrep-runtime",
      filter: ["rg", "LICENSE"],
    });
    expect(config.win?.extraResources).toContainEqual({
      from: ".generated/ripgrep-runtime/win32-${arch}",
      to: "ripgrep-runtime",
      filter: ["rg.exe", "LICENSE", "vcruntime140*.dll"],
    });
    expect(config.mac?.binaries).toContain("Contents/Resources/ripgrep-runtime/rg");
    expect(config.extraResources).toContainEqual({
      from: ".generated/official-agent-skills",
      to: "agent-skills",
      filter: ["**/*"],
    });
    expect(config.extraResources).toContainEqual({
      from: "packages/insights/dist/mod",
      to: "mods/insights",
      filter: ["**/*"],
    });
    expect(config.mac?.extraResources).toContainEqual({
      from: ".generated/sparkle-runtime/${arch}/nodex-sparkle.node",
      to: "native/nodex-sparkle.node",
    });
    for (const name of NATIVE_BRIDGES) {
      const to = packagedNativeBridgePath(name);
      const from = `.generated/${name}-runtime/\${arch}/nodex-${name}.node`;
      expect(config.mac?.extraResources).toContainEqual({ from, to });
      expect(config.mac?.binaries).toContain(`Contents/Resources/${to}`);
    }
    expect(config.extraResources).toEqual(
      expect.arrayContaining([
        {
          from: ".generated/build-resources/THIRD_PARTY_NOTICES.txt",
          to: "THIRD_PARTY_NOTICES.txt",
        },
      ]),
    );
    expect(config.mac?.extraFiles).toContainEqual({
      from: ".generated/sparkle-runtime/${arch}/Sparkle.framework",
      to: "Frameworks/Sparkle.framework",
      filter: ["**/*"],
    });
    expect(config.mac?.binaries).not.toContain("Contents/Resources/bin/codex");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/bin/codex-code-mode-host");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/bin/codex-exec-server");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/codex-path/rg");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/codex-resources/zsh/bin/zsh");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/bin/interpreter");
    expect(config.mac?.binaries).not.toContain("Contents/Resources/bin/rg");
    expect(
      config.mac?.binaries?.some((entry) => entry.startsWith("Contents/Resources/agent-runtime/")),
    ).toBe(false);
    // Mac releases ship as one Apple silicon disk image.
    expect(config.mac?.target).toEqual([{ target: "dmg", arch: ["arm64"] }]);
    expect(config.mac?.minimumSystemVersion).toBe("15.0.0");
    expect(config.mac?.extendInfo).toMatchObject({
      SUPublicEDKey: "YNySLZ74gjVAOpEdMo9OOEPvuTEMZf8fMnI+oQD7Ifs=",
      SURequireSignedFeed: true,
      SUVerifyUpdateBeforeExtraction: true,
    });
    expect(config.dmg).toMatchObject({
      format: "ULMO",
      sign: true,
      title: "${productName} ${version}",
      writeUpdateInfo: false,
    });
    expect(config.publish).toBeUndefined();
  });

  test("installs Windows per user without adding an elevation runtime", () => {
    const config = load(
      fs.readFileSync(path.resolve("config/electron-builder.yml"), "utf8"),
    ) as ElectronBuilderConfig;
    expect(config.appId).toBe("app.jyu.nodex");
    expect(config.win).toMatchObject({
      icon: "icon.ico",
      requestedExecutionLevel: "asInvoker",
      signExecutable: false,
      target: "nsis",
    });
    expect(config.nsis).toMatchObject({
      differentialPackage: false,
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      packElevateHelper: false,
      buildUniversalInstaller: false,
      runAfterFinish: false,
      deleteAppDataOnUninstall: false,
      artifactName: "${productName}-${version}-win-${arch}-setup.${ext}",
    });
    expect(config.protocols).toContainEqual({ name: "Nodex Deep Link", schemes: ["nodex"] });
  });

  test("lets only the main app ask for a device, and says why in every language", () => {
    const configPath = path.resolve("config/electron-builder.yml");
    const config = load(fs.readFileSync(configPath, "utf8")) as ElectronBuilderConfig;
    const mainEntitlementsPath = config.mac?.entitlements;
    const inheritedEntitlementsPath = config.mac?.entitlementsInherit;

    expect(config.mac).toMatchObject({
      hardenedRuntime: true,
      sign: "scripts/sign-macos-runtime.mjs",
    });
    expect(mainEntitlementsPath).toBe("resources/entitlements.mac.plist");
    expect(inheritedEntitlementsPath).toBe("resources/entitlements.mac.inherit.plist");
    expect(mainEntitlementsPath).not.toBe(inheritedEntitlementsPath);
    if (!mainEntitlementsPath || !inheritedEntitlementsPath) {
      throw new Error("macOS entitlement paths are required");
    }

    const mainEntitlements = readBooleanPlist(path.resolve(mainEntitlementsPath));
    const inheritedEntitlements = readBooleanPlist(path.resolve(inheritedEntitlementsPath));
    expect(mainEntitlements).not.toHaveProperty("com.apple.security.device.microphone");
    expect(inheritedEntitlements).not.toHaveProperty("com.apple.security.device.microphone");

    const rights = Object.values(MAC_PRIVACY_RIGHTS);
    for (const { entitlement, purpose } of rights) {
      expect(mainEntitlements[entitlement]).toBe(true);
      expect(inheritedEntitlements).not.toHaveProperty(entitlement);
      expect(config.mac?.extendInfo?.[purpose]).toContain("Nodex");
    }
    for (const [locale, languages] of Object.entries(MAC_LANGUAGES)) {
      const from = `resources/macos/${locale}.lproj`;
      const purposes = readStringsFile(path.resolve(from, "InfoPlist.strings"));
      for (const { purpose } of rights) expect(purposes[purpose]).toContain("Nodex");
      for (const language of languages) {
        expect(config.mac?.extraResources).toContainEqual({ from, to: `${language}.lproj` });
      }
    }
  });

  test("keeps the nested background service on the product macOS baseline", () => {
    expect(
      readStringPlistValue(
        path.resolve("resources/macos/nodex-service-Info.plist"),
        "LSMinimumSystemVersion",
      ),
    ).toBe("15.0");
  });
});
