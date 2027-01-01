import type { PluginRouteTarget } from "./codex-plugin-management";

export const PLUGINS_ROOT_PATH = "/plugins";
export const SKILLS_ROOT_PATH = "/skills";
export const INSTRUCTIONS_ROOT_PATH = "/instructions";
const INSTRUCTION_FILES_PATH = `${INSTRUCTIONS_ROOT_PATH}/files`;
const SYSTEM_PROMPTS_PATH = `${INSTRUCTIONS_ROOT_PATH}/system-prompts`;
const INSTRUCTIONS_PREVIEW_PATH = `${INSTRUCTIONS_ROOT_PATH}/preview`;

/** The plugin directory's tabs. `openai` is the public directory. */
export type PluginDirectoryTab = "openai" | "personal";

export type PluginMarketplaceLocator = PluginRouteTarget["marketplace"];

/** Where in the directory a page was opened from. */
export interface PluginDirectoryBrowse {
  readonly tab: PluginDirectoryTab;
  /** A category's complete listing, or the tab's sectioned overview when null. */
  readonly category: string | null;
  /** A search across the directory; it replaces the tab's sections while set. */
  readonly search: string;
}

export type PluginsRouteState =
  | ({ readonly page: "directory" } & PluginDirectoryBrowse)
  | {
      readonly page: "plugin";
      readonly target: PluginRouteTarget;
      /** The directory view the plugin was opened from, which its breadcrumb returns to. */
      readonly browse: PluginDirectoryBrowse;
    }
  | { readonly page: "instructions" }
  | { readonly page: "instruction"; readonly instructionId: string }
  | { readonly page: "system-prompt"; readonly systemPromptId: string }
  | { readonly page: "instruction-file"; readonly fileId: string }
  /** What one Agent receives, or the first Agent that can run when none is named. */
  | { readonly page: "instructions-preview"; readonly agentId: string | null }
  | { readonly page: "skills" }
  | {
      readonly page: "skill";
      readonly skillId: string;
      /** The skill was just created here, so its page opens with the name ready to type. */
      readonly created: boolean;
    };

function normalize(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

function normalizeDirectoryTab(value: string | null): PluginDirectoryTab {
  return value === "personal" ? "personal" : "openai";
}

function withQuery(pathname: string, searchParams: URLSearchParams): string {
  const query = searchParams.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function setBrowseParams(
  searchParams: URLSearchParams,
  input: Partial<PluginDirectoryBrowse>,
): URLSearchParams {
  const tab = input.tab ?? "openai";
  if (tab !== "openai") searchParams.set("directoryTab", tab);
  const category = normalize(input.category);
  if (category) {
    searchParams.set("directoryTab", tab);
    searchParams.set("category", category);
  }
  if (input.search) searchParams.set("search", input.search);
  return searchParams;
}

function readBrowseParams(searchParams: URLSearchParams): PluginDirectoryBrowse {
  return {
    tab: normalizeDirectoryTab(searchParams.get("directoryTab")),
    category: normalize(searchParams.get("category")),
    search: searchParams.get("search") ?? "",
  };
}

export function buildPluginDirectoryPath(input: Partial<PluginDirectoryBrowse> = {}): string {
  return withQuery(PLUGINS_ROOT_PATH, setBrowseParams(new URLSearchParams(), input));
}

/** A plugin's page, remembering the directory view it was opened from. */
export function buildPluginDetailPath(
  target: PluginRouteTarget,
  browse: Partial<PluginDirectoryBrowse> = {},
): string {
  const searchParams = setBrowseParams(new URLSearchParams(), browse);
  setTargetParams(searchParams, target);
  return withQuery(`${PLUGINS_ROOT_PATH}/${encodeURIComponent(target.pluginId)}`, searchParams);
}

/** Settings › Plugins, or one installed plugin's settings within it. */
export const PLUGINS_SETTINGS_PATH = "/settings/plugins-settings";

function readTarget(pathname: string, searchParams: URLSearchParams, prefix: string) {
  if (!pathname.startsWith(prefix)) return null;
  const pluginId = normalize(safeDecode(pathname.slice(prefix.length)));
  const pluginName = normalize(searchParams.get("pluginName"));
  const marketplacePath = normalize(searchParams.get("marketplacePath"));
  const remoteMarketplaceName = normalize(searchParams.get("remoteMarketplaceName"));
  const marketplace: PluginMarketplaceLocator | null = marketplacePath
    ? { kind: "local", marketplacePath }
    : remoteMarketplaceName
      ? { kind: "remote", remoteMarketplaceName }
      : null;
  return pluginId && pluginName && marketplace ? { pluginId, pluginName, marketplace } : null;
}

function splitPath(path: string): { pathname: string; searchParams: URLSearchParams } {
  const queryStart = path.indexOf("?");
  return {
    pathname: queryStart >= 0 ? path.slice(0, queryStart) : path,
    searchParams: new URLSearchParams(queryStart >= 0 ? path.slice(queryStart + 1) : ""),
  };
}

function setTargetParams(searchParams: URLSearchParams, target: PluginRouteTarget) {
  if (target.marketplace.kind === "local") {
    searchParams.set("marketplacePath", target.marketplace.marketplacePath);
  } else {
    searchParams.set("remoteMarketplaceName", target.marketplace.remoteMarketplaceName);
  }
  searchParams.set("pluginName", target.pluginName);
}

/** An installed plugin's page in Settings › Plugins. */
export function buildPluginSettingsPath(target: PluginRouteTarget): string {
  const searchParams = new URLSearchParams();
  setTargetParams(searchParams, target);
  return withQuery(
    `${PLUGINS_SETTINGS_PATH}/plugins/${encodeURIComponent(target.pluginId)}`,
    searchParams,
  );
}

/** The plugin a Settings › Plugins path shows, or null for the plugin list. */
export function resolvePluginSettingsTarget(path: string): PluginRouteTarget | null {
  const { pathname, searchParams } = splitPath(path);
  return readTarget(pathname, searchParams, `${PLUGINS_SETTINGS_PATH}/plugins/`);
}

export function buildInstructionsPath(): string {
  return INSTRUCTIONS_ROOT_PATH;
}

function resolveInstructionsRoute(
  pathname: string,
  searchParams: URLSearchParams,
): PluginsRouteState | null {
  if (pathname === INSTRUCTIONS_ROOT_PATH) return { page: "instructions" };
  if (pathname === INSTRUCTIONS_PREVIEW_PATH)
    return { page: "instructions-preview", agentId: normalize(searchParams.get("agent")) };
  if (pathname.startsWith(`${INSTRUCTION_FILES_PATH}/`)) {
    const fileId = normalize(safeDecode(pathname.slice(INSTRUCTION_FILES_PATH.length + 1)));
    return fileId ? { page: "instruction-file", fileId } : { page: "instructions" };
  }
  if (pathname.startsWith(`${SYSTEM_PROMPTS_PATH}/`)) {
    const systemPromptId = normalize(safeDecode(pathname.slice(SYSTEM_PROMPTS_PATH.length + 1)));
    return systemPromptId ? { page: "system-prompt", systemPromptId } : { page: "instructions" };
  }
  if (!pathname.startsWith(`${INSTRUCTIONS_ROOT_PATH}/`)) return null;
  const instructionId = normalize(safeDecode(pathname.slice(INSTRUCTIONS_ROOT_PATH.length + 1)));
  return instructionId ? { page: "instruction", instructionId } : { page: "instructions" };
}

export function buildSkillsPath(): string {
  return SKILLS_ROOT_PATH;
}

/** One skill's page, addressed by the id its inventory gives it. */
export function buildSkillPath(
  skillId: string,
  options: { readonly created?: boolean } = {},
): string {
  const searchParams = new URLSearchParams();
  if (options.created) searchParams.set("created", "1");
  return withQuery(`${SKILLS_ROOT_PATH}/${encodeURIComponent(skillId)}`, searchParams);
}

/** Resolves any Customize path; unknown paths open the public directory. */
export function resolvePluginsRouteState(path: string): PluginsRouteState {
  const { pathname, searchParams } = splitPath(path);

  const instructions = resolveInstructionsRoute(pathname, searchParams);
  if (instructions) return instructions;
  if (pathname === SKILLS_ROOT_PATH) return { page: "skills" };
  if (pathname.startsWith(`${SKILLS_ROOT_PATH}/`)) {
    const skillId = normalize(safeDecode(pathname.slice(SKILLS_ROOT_PATH.length + 1)));
    return skillId
      ? { page: "skill", skillId, created: searchParams.get("created") === "1" }
      : { page: "skills" };
  }

  const target = readTarget(pathname, searchParams, `${PLUGINS_ROOT_PATH}/`);
  if (target != null) {
    return { page: "plugin", target, browse: readBrowseParams(searchParams) };
  }

  return { page: "directory", ...readBrowseParams(searchParams) };
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** The Customize pages a Home shows; every other address names an item beside it. */
export type CustomizeHomePage = Extract<
  PluginsRouteState,
  { readonly page: "instructions" | "skills" | "directory" }
>;

/**
 * Splits a Customize address into the page the Home shows and the item, if any, to open beside
 * it. Item addresses come from links, deep links and earlier saves; Customize itself opens items
 * as surfaces and keeps only Home pages in its location.
 */
export function resolveCustomizeAddress(path: string) {
  const state = resolvePluginsRouteState(path);
  switch (state.page) {
    case "instructions":
      return { home: INSTRUCTIONS_ROOT_PATH, item: null };
    case "skills":
      return { home: SKILLS_ROOT_PATH, item: null };
    case "directory":
      return { home: buildPluginDirectoryPath(state), item: null };
    case "instruction":
      return {
        home: INSTRUCTIONS_ROOT_PATH,
        item: { kind: "instruction" as const, instructionId: state.instructionId },
      };
    case "system-prompt":
      return {
        home: INSTRUCTIONS_ROOT_PATH,
        item: { kind: "system_prompt" as const, systemPromptId: state.systemPromptId },
      };
    case "instruction-file":
      return {
        home: INSTRUCTIONS_ROOT_PATH,
        item: { kind: "instruction_file" as const, fileId: state.fileId, path: null },
      };
    case "instructions-preview":
      return {
        home: INSTRUCTIONS_ROOT_PATH,
        item: { kind: "agent_instructions" as const, agentId: state.agentId },
      };
    case "skill":
      return {
        home: SKILLS_ROOT_PATH,
        item: { kind: "skill" as const, skillId: state.skillId, manifestPath: null },
      };
    case "plugin":
      return {
        home: buildPluginDirectoryPath(state.browse),
        item: { kind: "plugin" as const, target: state.target },
      };
  }
}

/** The Home page an address shows. */
export function resolveCustomizeHomePage(path: string): CustomizeHomePage {
  const state = resolvePluginsRouteState(resolveCustomizeAddress(path).home);
  return state.page === "instructions" || state.page === "skills" || state.page === "directory"
    ? state
    : { page: "instructions" };
}
