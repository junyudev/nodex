import { createHash, randomUUID } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import type { BrowserRuntimeArtifact } from "../../shared/browser-runtime-metadata";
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
/** Bumped when Nodex adds files the vendor Chrome plugin's skill imports. */
const CHROME_PLUGIN_CONTENT_REVISION = 1;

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
  chrome: MaterializedDesktopToolPlugin | null;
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

type MaterializeDesktopToolMarketplaceOptions = {
  bundle: VerifiedBrowserRuntimeBundle;
  includeComputerUse: boolean;
  runtimeStateHome: string;
};

type MaterializedChromeArtifact = Pick<
  BrowserRuntimeArtifact,
  "executable" | "kind" | "sha256" | "size"
> & {
  relativePath: string;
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
  /** Files another bundled plugin's skill imports from this plugin's root. */
  sharedEntrypoints?: ReadonlyArray<{
    readonly relativePath: string;
    readonly sourcePath: string;
  }>;
};

function planPlugin(
  rootPath: string,
  name: string,
  sourceRoot: string | null,
  vendorVersion: string,
  skill?: PluginSkill,
  contentRevision?: number,
): PluginMaterialization {
  if (!sourceRoot) throw new Error(`Verified ${name} plugin path is unavailable`);
  const revisionNumber = skill?.revision?.number ?? contentRevision;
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
  plugins: Pick<MaterializedDesktopToolMarketplace, "browser" | "chrome" | "computerUse">,
  chromeClosure: readonly MaterializedChromeArtifact[],
): string {
  return JSON.stringify({
    browserPluginVersion: plugins.browser.version,
    chromePluginClosure: chromeClosure,
    chromePluginVersion: plugins.chrome?.version ?? null,
    computerUsePluginVersion: plugins.computerUse?.version ?? null,
    desktopBuild: bundle.manifest.desktopBuild,
    desktopBuildNumber: bundle.manifest.desktopBuildNumber,
    schemaVersion: MATERIALIZATION_SCHEMA_VERSION,
    targetArch: bundle.manifest.targetArch,
    targetPlatform: bundle.manifest.targetPlatform,
  });
}

/** Entry points the Chrome plugin's own skill imports from its plugin root. */
function sharedBrowserEntrypoints(
  bundle: VerifiedBrowserRuntimeBundle,
): Array<{ readonly relativePath: string; readonly sourcePath: string }> {
  const pluginRoot = bundle.browserPluginRoot;
  return [bundle.paths.browserPluginClient, bundle.paths.browserPluginService].map((sourcePath) => {
    const relativePath = path.relative(pluginRoot, sourcePath);
    if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new Error("Browser plugin entrypoint escaped its plugin root");
    }
    return { relativePath, sourcePath };
  });
}

async function chromePluginClosure(
  bundle: VerifiedBrowserRuntimeBundle,
  materializedVersion: string,
): Promise<MaterializedChromeArtifact[]> {
  const chrome = bundle.manifest.capabilities.browserUse.backends.chrome;
  if (chrome.status === "unavailable") return [];
  const rootPrefix = `${chrome.plugin.root}/`;
  const artifacts = await Promise.all(
    bundle.manifest.artifacts
      .filter((artifact) => artifact.path.startsWith(rootPrefix))
      .map(async (artifact) => {
        const relativePath = artifact.path.slice(rootPrefix.length);
        const chromePluginRoot = bundle.paths.chromePluginRoot;
        if (
          relativePath !== path.join(".codex-plugin", "plugin.json") ||
          chromePluginRoot === null
        ) {
          return {
            executable: artifact.executable,
            kind: artifact.kind,
            relativePath,
            sha256: artifact.sha256,
            size: artifact.size,
          };
        }
        // Materialization rewrites the manifest version, so the closure anchor
        // has to describe the bytes Nodex writes rather than the vendor bytes.
        const manifest = parseRecord(
          await readJson(path.join(chromePluginRoot, relativePath)),
          "Bundled plugin manifest",
        );
        const bytes = `${JSON.stringify({ ...manifest, version: materializedVersion }, null, 2)}\n`;
        return {
          executable: false,
          kind: "data" as const,
          relativePath,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          size: Buffer.byteLength(bytes),
        };
      }),
  );
  const present = new Set(artifacts.map((artifact) => artifact.relativePath));
  for (const entrypoint of sharedBrowserEntrypoints(bundle)) {
    if (present.has(entrypoint.relativePath)) continue;
    const stats = await fs.stat(entrypoint.sourcePath);
    artifacts.push({
      executable: false,
      kind: "data",
      relativePath: entrypoint.relativePath,
      sha256: await sha256(entrypoint.sourcePath),
      size: stats.size,
    });
  }
  return artifacts.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

async function sha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function isCurrentChromeClosure(
  rootPath: string,
  closure: readonly MaterializedChromeArtifact[],
): Promise<boolean> {
  for (const artifact of closure) {
    const artifactPath = path.join(rootPath, "plugins", "chrome", artifact.relativePath);
    let stats;
    try {
      stats = await fs.lstat(artifactPath);
    } catch {
      return false;
    }
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.size !== artifact.size ||
      (process.platform !== "win32" && artifact.executable && (stats.mode & 0o111) === 0)
    ) {
      return false;
    }
    if ((await sha256(artifactPath)) !== artifact.sha256) return false;
  }
  return true;
}

async function isCurrentMaterialization(
  rootPath: string,
  key: string,
  chromeClosure: readonly MaterializedChromeArtifact[],
  plans: readonly PluginMaterialization[],
): Promise<boolean> {
  try {
    const storedKey = await fs.readFile(path.join(rootPath, MATERIALIZATION_KEY_FILENAME), "utf8");
    if (storedKey.trim() !== key) return false;
    await fs.access(path.join(rootPath, ".agents", "plugins", "marketplace.json"));
    if (chromeClosure.length > 0 && !(await isCurrentChromeClosure(rootPath, chromeClosure))) {
      return false;
    }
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
    await fs.rename(targetPath, previousPath);
    movedPrevious = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  try {
    await fs.rename(stagingPath, targetPath);
  } catch (error) {
    if (movedPrevious) await fs.rename(previousPath, targetPath);
    throw error;
  }
  if (movedPrevious) {
    await fs.rm(previousPath, { force: true, recursive: true });
  }
}

async function materializePlugin(
  {
    name,
    sourceRoot,
    plugin,
    skill,
    manifest: reviseManifest,
    sharedEntrypoints,
  }: PluginMaterialization,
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
    await fs.rename(path.join(target, from), path.join(target, to));
  }
  for (const entrypoint of sharedEntrypoints ?? []) {
    const destination = path.join(target, entrypoint.relativePath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(entrypoint.sourcePath, destination);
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
  const chromeCapability = bundle.manifest.capabilities.browserUse.backends.chrome;
  const chrome =
    chromeCapability.status === "available"
      ? {
          ...planPlugin(
            rootPath,
            "chrome",
            bundle.paths.chromePluginRoot,
            chromeCapability.plugin.version,
            undefined,
            CHROME_PLUGIN_CONTENT_REVISION,
          ),
          sharedEntrypoints: sharedBrowserEntrypoints(bundle),
        }
      : null;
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
    chrome: chrome?.plugin ?? null,
    computerUse: computerUse?.plugin ?? null,
  };
  const plans = [browser, chrome, computerUse].filter((plan) => plan !== null);
  const chromeClosure = chrome ? await chromePluginClosure(bundle, chrome.plugin.version) : [];
  const key = materializationKey(bundle, plugins, chromeClosure);
  const marketplace = { ...plugins, materializationKey: key, marketplaceName, rootPath };
  if (!(await isCurrentMaterialization(rootPath, key, chromeClosure, plans))) {
    await materializeFresh(bundle, marketplace, plans);
  }
  return marketplace;
}
