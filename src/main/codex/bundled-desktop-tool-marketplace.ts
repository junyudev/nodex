import { renamePath } from "@nodex/agent-runtime/windows-file-holds";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { VerifiedBrowserRuntimeBundle } from "./browser-runtime-bundle";
import {
  BROWSER_SKILL_PATH,
  COMPUTER_USE_SKILL_PATH,
  nodexBrowserPluginManifest,
  nodexBrowserSkill,
  nodexComputerUseSkill,
} from "./desktop-tool-agent-guidance";

const SOURCE_MARKETPLACE_NAME = "openai-bundled";
const MATERIALIZATION_SCHEMA_VERSION = 7;
const MATERIALIZATION_KEY_FILENAME = ".materialization-key";

type MarketplaceManifest = {
  name: string;
  plugins: Array<{
    name: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};

export type MaterializedDesktopToolPlugin = {
  rootPath: string;
  version: string;
  revisedSkillPath?: string;
};

export type MaterializedDesktopToolMarketplace = {
  browser: MaterializedDesktopToolPlugin;
  computerUse: MaterializedDesktopToolPlugin | null;
  materializationKey: string;
  marketplaceName: string;
  rootPath: string;
};

/** Profile ownership remains distinct when multiple Nodex Profiles share one native home. */
export const nodexDesktopToolMarketplaceName = (
  runtimeStateHome: string,
  platform: NodeJS.Platform = process.platform,
): string => {
  const canonical =
    platform === "win32"
      ? path.win32.resolve(runtimeStateHome).toLowerCase()
      : path.resolve(runtimeStateHome);
  return `nodex-desktop-${createHash("sha256").update(canonical).digest("hex").slice(0, 12)}`;
};

/** Where this Profile's desktop plugins are materialized; Agents import from here by absolute path. */
export const desktopToolMarketplaceRoot = (
  runtimeStateHome: string,
  platform: NodeJS.Platform = process.platform,
): string => {
  const targetPath = platform === "win32" ? path.win32 : path;
  return targetPath.join(
    targetPath.resolve(runtimeStateHome),
    ".tmp",
    "bundled-marketplaces",
    nodexDesktopToolMarketplaceName(runtimeStateHome, platform),
  );
};

/** Known desktop peers from another host must not load beside this Profile's signed peers. */
export const isForeignDesktopToolPlugin = (pluginId: string, runtimeStateHome: string): boolean => {
  const match = /^(browser|chrome|computer-use)@(openai-bundled|nodex-desktop-[a-f0-9]{12})$/u.exec(
    pluginId,
  );
  return match !== null && match[2] !== nodexDesktopToolMarketplaceName(runtimeStateHome);
};

export const isRetiredDesktopToolPlugin = (pluginId: string): boolean =>
  /^chrome@(openai-bundled|nodex-desktop-[a-f0-9]{12})$/u.test(pluginId);

type MaterializeDesktopToolMarketplaceOptions = {
  bundle: VerifiedBrowserRuntimeBundle;
  includeComputerUse: boolean;
  runtimeStateHome: string;
};

function parseRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function parseMarketplaceManifest(value: unknown): MarketplaceManifest {
  const record = parseRecord(value, "Bundled marketplace manifest");
  if (record.name !== SOURCE_MARKETPLACE_NAME || !Array.isArray(record.plugins)) {
    throw new Error("Bundled marketplace manifest has an unexpected shape");
  }
  const plugins = record.plugins.map((plugin) => {
    const candidate = parseRecord(plugin, "Bundled marketplace plugin");
    if (typeof candidate.name !== "string") {
      throw new Error("Bundled marketplace plugin is missing its name");
    }
    return candidate as MarketplaceManifest["plugins"][number];
  });
  return { ...record, name: SOURCE_MARKETPLACE_NAME, plugins } as MarketplaceManifest;
}

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function claudePluginManifest(pluginRoot: string) {
  const vendor = parseRecord(
    await readJson(path.join(pluginRoot, ".codex-plugin", "plugin.json")),
    "Bundled plugin manifest",
  );
  if (typeof vendor.name !== "string" || typeof vendor.version !== "string") {
    throw new Error("Bundled plugin manifest is missing its name or version");
  }
  return {
    name: vendor.name,
    version: vendor.version,
    ...(typeof vendor.description === "string" ? { description: vendor.description } : {}),
  };
}

async function writeClaudePluginManifest(pluginRoot: string): Promise<void> {
  const manifest = await claudePluginManifest(pluginRoot);
  await fs.mkdir(path.join(pluginRoot, ".claude-plugin"), { recursive: true });
  await writeJson(path.join(pluginRoot, ".claude-plugin", "plugin.json"), manifest);
}

type PluginSkill = {
  /** The skill file in the materialized plugin. */
  relativePath: string;
  /** The vendor's skill file, when Nodex materializes it under another name. */
  sourceRelativePath?: string;
  revision?: { number: number; rewrite: (source: string, pluginRoot: string) => string };
};

type PluginMaterialization = {
  name: string;
  plugin: MaterializedDesktopToolPlugin;
  sourceRoot: string;
  skill?: PluginSkill;
  manifest?: (manifest: Record<string, unknown>) => Record<string, unknown>;
};

function planPlugin(
  rootPath: string,
  name: string,
  sourceRoot: string | null,
  vendorVersion: string,
  skill?: PluginSkill,
): PluginMaterialization {
  if (!sourceRoot) throw new Error(`Verified ${name} plugin path is unavailable`);
  const revisionNumber = skill?.revision?.number;
  // Codex installs by version. Revise each plugin independently to refresh its cache entry.
  const separator = vendorVersion.includes("+") ? "." : "+";
  return {
    name,
    sourceRoot,
    skill,
    plugin: {
      rootPath: path.join(rootPath, "plugins", name),
      version:
        revisionNumber === undefined
          ? vendorVersion
          : `${vendorVersion}${separator}nodex.${revisionNumber}`,
      ...(skill?.revision ? { revisedSkillPath: skill.relativePath } : {}),
    },
  };
}

function materializationKey(
  bundle: VerifiedBrowserRuntimeBundle,
  plugins: Pick<MaterializedDesktopToolMarketplace, "browser" | "computerUse">,
): string {
  return JSON.stringify({
    browserPluginVersion: plugins.browser.version,
    computerUsePluginVersion: plugins.computerUse?.version ?? null,
    desktopBuild: bundle.manifest.desktopBuild,
    desktopBuildNumber: bundle.manifest.desktopBuildNumber,
    schemaVersion: MATERIALIZATION_SCHEMA_VERSION,
    targetArch: bundle.manifest.targetArch,
    targetPlatform: bundle.manifest.targetPlatform,
  });
}

async function isCurrentMaterialization(
  rootPath: string,
  key: string,
  plans: readonly PluginMaterialization[],
): Promise<boolean> {
  try {
    const storedKey = await fs.readFile(path.join(rootPath, MATERIALIZATION_KEY_FILENAME), "utf8");
    if (storedKey.trim() !== key) return false;
    await fs.access(path.join(rootPath, ".agents", "plugins", "marketplace.json"));
    for (const { plugin, skill } of plans) {
      const expected = await claudePluginManifest(plugin.rootPath);
      if (expected.version !== plugin.version) return false;
      const actual = await readJson(path.join(plugin.rootPath, ".claude-plugin", "plugin.json"));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return false;
      if (skill) await fs.access(path.join(plugin.rootPath, skill.relativePath));
    }
    return true;
  } catch {
    return false;
  }
}

async function replaceDirectoryAtomically(stagingPath: string, targetPath: string): Promise<void> {
  const previousPath = `${targetPath}.previous-${randomUUID()}`;
  let movedPrevious = false;
  try {
    await renamePath(targetPath, previousPath);
    movedPrevious = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  try {
    await renamePath(stagingPath, targetPath);
  } catch (error) {
    if (movedPrevious) await renamePath(previousPath, targetPath);
    throw error;
  }
  if (movedPrevious) {
    await fs.rm(previousPath, { force: true, recursive: true });
  }
}

async function materializePlugin(
  { name, sourceRoot, plugin, skill, manifest: reviseManifest }: PluginMaterialization,
  stagingPath: string,
): Promise<void> {
  const target = path.join(stagingPath, "plugins", name);
  await fs.cp(sourceRoot, target, { recursive: true });
  if (skill?.sourceRelativePath && skill.sourceRelativePath !== skill.relativePath) {
    // A skill in its own directory moves with its metadata; a loose file moves alone.
    const ownDirectory = path.dirname(path.dirname(skill.sourceRelativePath)) === "skills";
    const [from, to] = ownDirectory
      ? [path.dirname(skill.sourceRelativePath), path.dirname(skill.relativePath)]
      : [skill.sourceRelativePath, skill.relativePath];
    await fs.mkdir(path.dirname(path.join(target, to)), { recursive: true });
    await renamePath(path.join(target, from), path.join(target, to));
  }
  const manifestPath = path.join(target, ".codex-plugin", "plugin.json");
  const manifest = parseRecord(await readJson(manifestPath), "Bundled plugin manifest");
  const revised = { ...(reviseManifest?.(manifest) ?? manifest), version: plugin.version };
  if (JSON.stringify(revised) !== JSON.stringify(manifest)) await writeJson(manifestPath, revised);
  if (skill?.revision) {
    const skillPath = path.join(target, skill.relativePath);
    const source = await fs.readFile(skillPath, "utf8");
    // Agents read the skill from its final location, not the staging copy.
    await fs.writeFile(skillPath, skill.revision.rewrite(source, plugin.rootPath), "utf8");
  }
  await writeClaudePluginManifest(target);
}

async function materializeFresh(
  bundle: VerifiedBrowserRuntimeBundle,
  marketplace: MaterializedDesktopToolMarketplace,
  plans: readonly PluginMaterialization[],
): Promise<void> {
  const { rootPath, marketplaceName, materializationKey: key } = marketplace;
  const stagingPath = `${rootPath}.staging-${randomUUID()}`;
  await fs.mkdir(path.dirname(rootPath), { recursive: true });
  try {
    await fs.mkdir(path.join(stagingPath, "plugins"), { recursive: true });
    for (const plan of plans) {
      await materializePlugin(plan, stagingPath);
    }

    const sourceManifestPath = path.join(
      bundle.browserPluginMarketplaceRoot,
      ".agents",
      "plugins",
      "marketplace.json",
    );
    const marketplaceManifest = parseMarketplaceManifest(await readJson(sourceManifestPath));
    const selectedPluginNames = new Set(plans.map(({ name }) => name));
    const plugins = marketplaceManifest.plugins.filter((plugin) =>
      selectedPluginNames.has(plugin.name),
    );
    if (plugins.length !== selectedPluginNames.size) {
      throw new Error("Bundled marketplace is missing a required desktop tool plugin");
    }
    await fs.mkdir(path.join(stagingPath, ".agents", "plugins"), {
      recursive: true,
    });
    await writeJson(path.join(stagingPath, ".agents", "plugins", "marketplace.json"), {
      ...marketplaceManifest,
      name: marketplaceName,
      plugins,
    });
    await fs.writeFile(path.join(stagingPath, MATERIALIZATION_KEY_FILENAME), `${key}\n`, "utf8");
    await replaceDirectoryAtomically(stagingPath, rootPath);
  } catch (error) {
    await fs.rm(stagingPath, { force: true, recursive: true });
    throw error;
  }
}

export async function materializeBundledDesktopToolMarketplace(
  options: MaterializeDesktopToolMarketplaceOptions,
): Promise<MaterializedDesktopToolMarketplace> {
  const { bundle } = options;
  const marketplaceName = nodexDesktopToolMarketplaceName(options.runtimeStateHome);
  const rootPath = desktopToolMarketplaceRoot(options.runtimeStateHome);
  const platform = bundle.manifest.targetPlatform;
  const browser = {
    ...planPlugin(
      rootPath,
      "browser",
      bundle.browserPluginRoot,
      bundle.manifest.browserPlugin.version,
      {
        relativePath: BROWSER_SKILL_PATH,
        sourceRelativePath: path.relative(bundle.browserPluginRoot, bundle.paths.browserPluginDocs),
        revision: {
          number: 7,
          rewrite: (source, pluginRoot) => nodexBrowserSkill(source, { platform, pluginRoot }),
        },
      },
    ),
    manifest: (manifest: Record<string, unknown>) => nodexBrowserPluginManifest(manifest, platform),
  };
  const computerUseCapability = bundle.manifest.capabilities.computerUse;
  const computerUse =
    options.includeComputerUse && computerUseCapability.status === "available"
      ? planPlugin(
          rootPath,
          "computer-use",
          bundle.paths.computerUsePluginRoot,
          computerUseCapability.plugin.version,
          {
            relativePath: COMPUTER_USE_SKILL_PATH,
            ...(platform === "darwin"
              ? { revision: { number: 1, rewrite: nodexComputerUseSkill } }
              : {}),
          },
        )
      : null;
  const plugins = {
    browser: browser.plugin,
    computerUse: computerUse?.plugin ?? null,
  };
  const plans = [browser, computerUse].filter((plan) => plan !== null);
  const key = materializationKey(bundle, plugins);
  const marketplace = { ...plugins, materializationKey: key, marketplaceName, rootPath };
  if (!(await isCurrentMaterialization(rootPath, key, plans))) {
    await materializeFresh(bundle, marketplace, plans);
  }
  return marketplace;
}
