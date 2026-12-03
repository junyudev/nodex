import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { BROWSER_RUNTIME_BUNDLE_DIRECTORY } from "../../shared/browser-runtime-metadata";
import { resolveBrowserRuntimeBundle } from "./browser-runtime-bundle";
import {
  makeTestedBrowserAppServerPair,
  writeBrowserRuntimeFixture,
} from "./browser-runtime-test-fixture";
import {
  materializeBundledDesktopToolMarketplace,
  isForeignDesktopToolPlugin,
  nodexDesktopToolMarketplaceName,
} from "./bundled-desktop-tool-marketplace";

const temporaryRoots: string[] = [];

async function makeRuntime() {
  const targetArch = "arm64";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-desktop-tools-"));
  temporaryRoots.push(root);
  const runtimeRoot = path.join(root, "runtime");
  const bundleRoot = path.join(runtimeRoot, BROWSER_RUNTIME_BUNDLE_DIRECTORY);
  const manifest = writeBrowserRuntimeFixture(bundleRoot, {
    targetArch,
  });
  const testedPair = makeTestedBrowserAppServerPair({ bundleRoot, manifest });
  const runtime = await resolveBrowserRuntimeBundle({
    appServerIdentity: testedPair.appServer,
    runtimeRoot,
    targetArch,
    targetPlatform: "darwin",
    testedPairs: [testedPair],
  });
  if (runtime.status !== "available") throw new Error(runtime.message);
  return { bundle: runtime.bundle, runtimeStateHome: path.join(root, "state") };
}

function relativeFiles(root: string, current = root): string[] {
  return fs
    .readdirSync(current, { withFileTypes: true })
    .flatMap((entry) => {
      const entryPath = path.join(current, entry.name);
      return entry.isDirectory()
        ? relativeFiles(root, entryPath)
        : [path.relative(root, entryPath)];
    })
    .sort();
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

describe("materializeBundledDesktopToolMarketplace", () => {
  test("scopes desktop peers to their owning Profile while preserving unrelated plugins", () => {
    const runtimeStateHome = "/profiles/current/runtime/agent";
    const currentMarketplace = nodexDesktopToolMarketplaceName(runtimeStateHome);
    const otherMarketplace = nodexDesktopToolMarketplaceName("/profiles/other/runtime/agent");

    expect(currentMarketplace).not.toBe(otherMarketplace);
    expect(isForeignDesktopToolPlugin(`browser@${currentMarketplace}`, runtimeStateHome)).toBe(
      false,
    );
    expect(isForeignDesktopToolPlugin(`chrome@${otherMarketplace}`, runtimeStateHome)).toBe(true);
    expect(isForeignDesktopToolPlugin("computer-use@openai-bundled", runtimeStateHome)).toBe(true);
    expect(isForeignDesktopToolPlugin("pdf@openai-bundled", runtimeStateHome)).toBe(false);
    expect(isForeignDesktopToolPlugin("browser@external-tools", runtimeStateHome)).toBe(false);
  });

  test("inserts Computer Use guidance between the vendor screenshot and confirmation sections", async () => {
    const fixture = await makeRuntime();
    const sourceSkill = path.join(
      fixture.bundle.paths.computerUsePluginRoot!,
      "skills",
      "computer-use",
      "SKILL.md",
    );
    const sourceManifest = path.join(
      fixture.bundle.paths.computerUsePluginRoot!,
      ".codex-plugin",
      "plugin.json",
    );
    const originalSkill = fs.readFileSync(sourceSkill, "utf8");
    const originalManifest = fs.readFileSync(sourceManifest, "utf8");

    const result = await materializeBundledDesktopToolMarketplace({
      bundle: fixture.bundle,
      includeComputerUse: true,
      runtimeStateHome: fixture.runtimeStateHome,
    });

    expect(result.rootPath).toBe(
      path.join(
        fixture.runtimeStateHome,
        ".tmp",
        "bundled-marketplaces",
        nodexDesktopToolMarketplaceName(fixture.runtimeStateHome),
      ),
    );
    const skill = fs.readFileSync(
      path.join(result.computerUse!.rootPath, "skills", "computer-use", "SKILL.md"),
      "utf8",
    );
    const [vendorBefore, vendorPolicy] = originalSkill.split("# Computer Use Confirmations Policy");
    const guidanceHeading = "## Web pages and safe actions in Nodex";
    expect(skill).toMatch(
      /## Web pages and safe actions in Nodex\n\nUse the Browser skill, not Computer Use/u,
    );
    expect(skill).toContain("Never enter passwords, tokens or other secrets with Computer Use.");
    expect(skill.startsWith(`${vendorBefore}${guidanceHeading}`)).toBe(true);
    expect(skill.endsWith(`# Computer Use Confirmations Policy${vendorPolicy}`)).toBe(true);
    expect(result.computerUse?.version).toBe("1.0.0-test+nodex.1");
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(result.computerUse!.rootPath, ".codex-plugin", "plugin.json"),
          "utf8",
        ),
      ),
    ).toEqual({ ...JSON.parse(originalManifest), version: result.computerUse?.version });
    const marketplace = JSON.parse(
      fs.readFileSync(path.join(result.rootPath, ".agents", "plugins", "marketplace.json"), "utf8"),
    ) as { name: string; plugins: Array<{ name: string; source: unknown }> };
    expect(marketplace.name).toBe(nodexDesktopToolMarketplaceName(fixture.runtimeStateHome));
    expect(marketplace.plugins.map(({ name }) => name)).toEqual([
      "browser",
      "computer-use",
      "chrome",
    ]);
    expect(marketplace.plugins.find(({ name }) => name === "chrome")?.source).toEqual({
      path: "./plugins/chrome",
      source: "local",
    });
    expect(
      JSON.parse(
        fs.readFileSync(path.join(result.chrome!.rootPath, ".codex-plugin", "plugin.json"), "utf8"),
      ),
    ).toMatchObject({ name: "chrome", version: "1.0.0-test+nodex.1" });
    expect(
      fs.readFileSync(path.join(result.chrome!.rootPath, "scripts", "extension-ids.json"), "utf8"),
    ).toContain("fixture:marketplace/plugins/chrome/scripts/extension-ids.json");
    // The Chrome plugin's own skill imports the shared Browser client from its root.
    expect(fs.existsSync(path.join(result.chrome!.rootPath, "client.js"))).toBe(true);
    expect(fs.existsSync(path.join(result.chrome!.rootPath, "service.js"))).toBe(true);
    expect(fs.existsSync(path.join(result.browser.rootPath, "client.js"))).toBe(true);
    expect(relativeFiles(result.chrome!.rootPath)).toEqual(
      [
        path.join(".claude-plugin", "plugin.json"),
        "client.js",
        "service.js",
        ...relativeFiles(fixture.bundle.paths.chromePluginRoot!),
      ].sort(),
    );
    for (const pluginRoot of [
      result.browser.rootPath,
      result.chrome!.rootPath,
      result.computerUse!.rootPath,
    ]) {
      const vendor = JSON.parse(
        fs.readFileSync(path.join(pluginRoot, ".codex-plugin", "plugin.json"), "utf8"),
      );
      expect(
        JSON.parse(fs.readFileSync(path.join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8")),
      ).toEqual({ name: vendor.name, version: vendor.version, description: vendor.description });
    }
    for (const sourceRoot of [
      fixture.bundle.browserPluginRoot,
      fixture.bundle.paths.chromePluginRoot!,
      fixture.bundle.paths.computerUsePluginRoot!,
    ]) {
      expect(fs.existsSync(path.join(sourceRoot, ".claude-plugin"))).toBe(false);
    }
    expect(JSON.parse(result.materializationKey)).toMatchObject({
      chromePluginClosure: expect.arrayContaining([
        expect.objectContaining({ relativePath: ".codex-plugin/plugin.json" }),
        expect.objectContaining({ relativePath: "client.js" }),
        expect.objectContaining({ relativePath: "scripts/installManifest.mjs" }),
        expect.objectContaining({ relativePath: "service.js" }),
      ]),
      chromePluginVersion: "1.0.0-test+nodex.1",
      computerUsePluginVersion: "1.0.0-test+nodex.1",
      schemaVersion: 7,
    });
    expect(fs.readFileSync(sourceSkill, "utf8")).toBe(originalSkill);
    expect(fs.readFileSync(sourceManifest, "utf8")).toBe(originalManifest);
  });

  test("gives Agents one Browser skill they can follow without inferring paths", async () => {
    const fixture = await makeRuntime();
    const source = fs.readFileSync(fixture.bundle.paths.browserPluginDocs, "utf8");
    const result = await materializeBundledDesktopToolMarketplace({
      ...fixture,
      includeComputerUse: false,
    });
    const skill = fs.readFileSync(
      path.join(result.browser.rootPath, "skills", "control-browsers", "SKILL.md"),
      "utf8",
    );
    expect(result.browser.version).toBe("1.0.0-test+nodex.7");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(result.browser.rootPath, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(manifest.version).toBe(result.browser.version);
    expect(manifest.description).toMatch(/Dia or Arc/u);
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(result.browser.rootPath, ".claude-plugin", "plugin.json"),
          "utf8",
        ),
      ).description,
    ).toBe(manifest.description);

    // The skill names every browser it controls and imports its client from where it lives.
    expect(skill).toMatch(/^---\nname: control-browsers\ndescription: "Control web browsers/u);
    expect(skill).toContain(
      `await import(${JSON.stringify(path.join(result.browser.rootPath, "scripts", "browser-client.mjs"))})`,
    );
    expect(skill).not.toContain("<plugin root>");
    expect(fs.existsSync(path.join(result.browser.rootPath, "docs", "SKILL.md"))).toBe(false);

    // Nodex owns setup through recovery; the vendor keeps the sections around them.
    expect(skill).toContain("Vendor surface policy.");
    expect(skill).not.toContain("chrome-troubleshooting");
    expect(skill).not.toMatch(/Vendor (selection|recovery) guidance|Vendor plugin mention rules/u);
    expect(skill).toMatch(/nodex_browser_connections/u);
    expect(skill).toMatch(
      /“Browser”, “browser use” and “browser-use” name this skill, not a browser/u,
    );
    expect(skill.indexOf("## After setup")).toBeLessThan(skill.indexOf("## Using the Browser"));
    expect(skill.trimEnd().endsWith("Do not request additional lines. -->")).toBe(true);
    expect(skill.match(/BROWSER_SKILL_EOF/gu)).toHaveLength(1);
    expect(fs.readFileSync(fixture.bundle.paths.browserPluginDocs, "utf8")).toBe(source);
  });

  test("reuses a valid materialization without replacing local plugin files", async () => {
    const fixture = await makeRuntime();
    const first = await materializeBundledDesktopToolMarketplace({
      bundle: fixture.bundle,
      includeComputerUse: true,
      runtimeStateHome: fixture.runtimeStateHome,
    });
    const marker = path.join(first.browser.rootPath, "reuse-marker");
    fs.writeFileSync(marker, "preserved");

    const second = await materializeBundledDesktopToolMarketplace({
      bundle: fixture.bundle,
      includeComputerUse: true,
      runtimeStateHome: fixture.runtimeStateHome,
    });

    expect(second).toEqual(first);
    expect(fs.readFileSync(marker, "utf8")).toBe("preserved");
  });

  test.each(["browser", "chrome", "computer-use"])(
    "rebuilds a materialization missing the %s Claude manifest",
    async (pluginName) => {
      const fixture = await makeRuntime();
      const options = { ...fixture, includeComputerUse: true };
      const first = await materializeBundledDesktopToolMarketplace(options);
      const manifestPath = path.join(
        first.rootPath,
        "plugins",
        pluginName,
        ".claude-plugin",
        "plugin.json",
      );
      const expectedManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      fs.rmSync(manifestPath);
      const marker = path.join(first.browser.rootPath, "stale-marker");
      fs.writeFileSync(marker, "stale");
      await materializeBundledDesktopToolMarketplace(options);
      expect(JSON.parse(fs.readFileSync(manifestPath, "utf8"))).toEqual(expectedManifest);
      expect(fs.existsSync(marker)).toBe(false);
    },
  );

  test("rebuilds a materialization from before Nodex Computer Use guidance", async () => {
    const fixture = await makeRuntime();
    const options = { ...fixture, includeComputerUse: true };
    const first = await materializeBundledDesktopToolMarketplace(options);
    fs.writeFileSync(
      path.join(first.rootPath, ".materialization-key"),
      JSON.stringify({
        ...JSON.parse(first.materializationKey),
        computerUsePluginVersion: "1.0.0-test",
      }),
    );
    const marker = path.join(first.browser.rootPath, "stale-marker");
    fs.writeFileSync(marker, "stale");
    const second = await materializeBundledDesktopToolMarketplace(options);
    expect(fs.existsSync(marker)).toBe(false);
    expect(second.materializationKey).toBe(first.materializationKey);
  });

  test("rebuilds when an attested Chrome closure artifact no longer matches", async () => {
    const fixture = await makeRuntime();
    const first = await materializeBundledDesktopToolMarketplace({
      bundle: fixture.bundle,
      includeComputerUse: false,
      runtimeStateHome: fixture.runtimeStateHome,
    });
    const installManifest = path.join(first.chrome!.rootPath, "scripts", "installManifest.mjs");
    const marker = path.join(first.browser.rootPath, "stale-materialization-marker");
    fs.writeFileSync(marker, "remove on rebuild");
    fs.writeFileSync(installManifest, "tampered");

    const second = await materializeBundledDesktopToolMarketplace({
      bundle: fixture.bundle,
      includeComputerUse: false,
      runtimeStateHome: fixture.runtimeStateHome,
    });

    expect(second.materializationKey).toBe(first.materializationKey);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(installManifest, "utf8")).toContain(
      "fixture:marketplace/plugins/chrome/scripts/installManifest.mjs",
    );
  });

  test("omits Computer Use when the runtime capability is unavailable", async () => {
    const fixture = await makeRuntime();
    if (fixture.bundle.manifest.targetPlatform !== "darwin")
      throw new Error("Expected macOS fixture");
    const bundle = {
      ...fixture.bundle,
      manifest: {
        ...fixture.bundle.manifest,
        capabilities: {
          ...fixture.bundle.manifest.capabilities,
          computerUse: { status: "unavailable", reason: "architecture-unsupported" } as const,
        },
      },
    };
    const result = await materializeBundledDesktopToolMarketplace({
      bundle,
      includeComputerUse: true,
      runtimeStateHome: fixture.runtimeStateHome,
    });

    expect(result.computerUse).toBeNull();
    expect(fs.existsSync(path.join(result.rootPath, "plugins", "computer-use"))).toBe(false);
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(result.rootPath, ".agents", "plugins", "marketplace.json"),
          "utf8",
        ),
      ).plugins.map((plugin: { name: string }) => plugin.name),
    ).toEqual(["browser", "chrome"]);
    expect(result.chrome?.rootPath).toBe(path.join(result.rootPath, "plugins", "chrome"));
  });
});
