import { join } from "node:path";
import type { PluginInterface } from "@nodex/codex-app-server-protocol/v2/PluginInterface";
import type { PluginSummary } from "@nodex/codex-app-server-protocol/v2/PluginSummary";
import type { PluginMarketplaceEntry } from "@nodex/codex-app-server-protocol/v2/PluginMarketplaceEntry";
import type { AgentPluginPackage } from "../../shared/agent-plugins/types";
import type { PluginProjectScope } from "../../shared/agent-plugins/session-plugins";
import type {
  AvailableNodexMod,
  PluginDetailView,
  PluginRow,
} from "../../shared/codex-plugin-management";
import { MODS_MARKETPLACE, MODS_MARKETPLACE_DISPLAY_NAME, modId } from "../../shared/mods/registry";
import { describeAgentSupport, isNodexOnly } from "../../host/agent-plugins/PluginCatalog";
import type { AvailableBundledMod, RegisteredMod } from "../../host/mods/ModRegistry";

function projectInterface(root: string, pkg: AgentPluginPackage): PluginInterface {
  const ui = pkg.presentation;
  return {
    displayName: ui?.displayName ?? null,
    shortDescription: ui?.shortDescription ?? pkg.identity.description ?? null,
    longDescription: ui?.longDescription ?? null,
    developerName: ui?.developerName ?? pkg.identity.author?.name ?? null,
    category: ui?.category ?? null,
    capabilities: [...(ui?.capabilities ?? [])],
    websiteUrl: ui?.websiteURL ?? pkg.identity.homepage ?? null,
    privacyPolicyUrl: ui?.privacyPolicyURL ?? null,
    termsOfServiceUrl: ui?.termsOfServiceURL ?? null,
    defaultPrompt: ui?.defaultPrompts ? [...ui.defaultPrompts] : null,
    brandColor: ui?.brandColor ?? null,
    composerIcon: ui?.composerIcon ? join(root, ui.composerIcon) : null,
    logo: ui?.logo ? join(root, ui.logo) : null,
    logoDark: ui?.logoDark ? join(root, ui.logoDark) : null,
    composerIconUrl: null,
    logoUrl: null,
    logoUrlDark: null,
    screenshots: (ui?.screenshots ?? []).map((path) => join(root, path)),
    screenshotUrls: [],
  };
}

const modDescription = (pkg: AgentPluginPackage | null, ui: PluginInterface | null) =>
  pkg?.identity.description ?? ui?.longDescription ?? ui?.shortDescription ?? null;

export function availableNodexMod(
  { root, package: pkg, availability }: AvailableBundledMod,
  authorizeAsset: (path: string) => string | null,
): AvailableNodexMod {
  const { name } = pkg.identity;
  const ui = projectInterface(root, pkg);
  return {
    pluginId: modId(name),
    name,
    availability,
    description: modDescription(pkg, ui),
    presentation: {
      ...ui,
      composerIconUrl: ui.composerIcon ? authorizeAsset(ui.composerIcon) : null,
      logoUrl: ui.logo ? authorizeAsset(ui.logo) : null,
      logoUrlDark: ui.logoDark ? authorizeAsset(ui.logoDark) : null,
      screenshotUrls: ui.screenshots.map(authorizeAsset).filter((url) => url !== null),
    },
    glyphUrl: pkg.presentation?.glyph ? authorizeAsset(join(root, pkg.presentation.glyph)) : null,
    package: pkg,
  };
}

export function modRow(
  { record, root, package: pkg }: RegisteredMod,
  catalogPath: string,
  authorizeLogo: (path: string) => string | null,
): PluginRow {
  const ui = pkg ? projectInterface(root, pkg) : null;
  const summary: PluginSummary = {
    id: record.id,
    name: record.name,
    source: { type: "local", path: root },
    installed: true,
    enabled: record.enabled,
    version: record.version,
    localVersion: record.version,
    installedAt: Date.parse(record.installedAt) / 1000,
    installPolicy: "AVAILABLE",
    installPolicySource: null,
    authPolicy: "ON_INSTALL",
    availability: "AVAILABLE",
    interface: ui,
    keywords: [...(pkg?.identity.keywords ?? [])],
    mustShowInstallationInterstitial: null,
    remotePluginId: null,
    shareContext: null,
    disabledReason: null,
    eligiblePlanTypes: null,
  };
  return {
    summary,
    marketplace: {
      name: MODS_MARKETPLACE,
      path: catalogPath,
      displayName: MODS_MARKETPLACE_DISPLAY_NAME,
    },
    selector: { marketplacePath: catalogPath, pluginName: record.name },
    stableIdentity: record.id,
    nativeId: record.id,
    origin: record.source,
    ...(pkg && isNodexOnly(pkg) && { nodexOnly: true }),
    ...(pkg?.mod?.localizations && { localizations: pkg.mod.localizations }),
    localFolder: record.source.kind === "folder" ? record.source.path : null,
    glyphUrl: pkg?.presentation?.glyph ? authorizeLogo(join(root, pkg.presentation.glyph)) : null,
    logoUrl: ui?.logo ? authorizeLogo(ui.logo) : null,
    logoDarkUrl: ui?.logoDark ? authorizeLogo(ui.logoDark) : null,
    composerIconUrl: ui?.composerIcon ? authorizeLogo(ui.composerIcon) : null,
    managed: false,
    canUninstall: true,
    canSetEnabled: true,
    installState: "installed",
    actionState: "installed_menu",
    isPersonal: false,
    isOfficial: false,
  };
}

export const modsMarketplace = (
  path: string,
  rows: readonly PluginRow[],
): PluginMarketplaceEntry => ({
  name: MODS_MARKETPLACE,
  path,
  interface: { displayName: MODS_MARKETPLACE_DISPLAY_NAME },
  plugins: rows.map(({ summary }) => summary),
});

export function modDetail(
  mod: RegisteredMod,
  row: PluginRow,
  projectScope: PluginProjectScope,
): PluginDetailView {
  const { package: pkg, root } = mod;
  const { summary } = row;
  const ui = summary.interface;
  const skills = (pkg?.skills ?? [])
    .filter(({ valid }) => valid)
    .map(({ name, description, directory }) => ({
      name,
      description,
      path: join(root, directory, "SKILL.md"),
      enabled: summary.enabled,
      shortDescription: null,
      interface: null,
      iconUrl: null,
      installedSkill: null,
    }));
  const description = modDescription(pkg, ui);
  const mcpServers = pkg?.mcpServers.map(({ key }) => key) ?? [];
  const apps =
    pkg?.apps.map(({ id, key, category }) => ({
      id,
      name: key,
      category: category ?? null,
      description: null,
      installUrl: null,
    })) ?? [];
  return {
    mod: pkg?.mod ?? null,
    modDiagnostics: mod.diagnostics,
    row,
    summary,
    projectScope,
    skills,
    description,
    mcpServers,
    agentSupport: pkg ? describeAgentSupport(pkg) : { outsideCodex: "none", limitations: [] },
    detail: {
      marketplaceName: MODS_MARKETPLACE,
      marketplacePath: row.marketplace.path,
      summary,
      description,
      skills,
      apps,
      hooks: [],
      mcpServers,
      shareUrl: null,
      onboardingSkill: null,
      appTemplates: [],
      scheduledTasks: null,
    },
    apps: apps.map((app) => ({
      ...app,
      accessible: null,
      enabled: null,
      callable: null,
      connectionState: "unknown",
      canDisconnect: false,
      editable: false,
      editRestriction: null,
      logoUrl: null,
      logoDarkUrl: null,
    })),
    mcpServerStates: mcpServers.map((name) => ({
      name,
      configKey: null,
      installed: true,
      enabled: summary.enabled,
      canSetEnabled: false,
    })),
    mcpServerError: null,
    hooks: [],
    hooksNeedingReviewCount: 0,
    hooksAvailable: false,
    hooksError: null,
    skillsError: null,
    info: {
      capabilities: ui?.capabilities ?? [],
      developer: ui?.developerName ?? null,
      category: ui?.category ?? null,
      version: summary.localVersion,
      websiteUrl: ui?.websiteUrl ?? null,
      privacyPolicyUrl: ui?.privacyPolicyUrl ?? null,
      termsOfServiceUrl: ui?.termsOfServiceUrl ?? null,
      defaultPrompts: ui?.defaultPrompt ?? [],
      brandColor: ui?.brandColor ?? null,
      logoUrl: row.logoUrl,
      logoDarkUrl: row.logoDarkUrl,
    },
  };
}
