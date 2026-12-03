import { workBuddyAgent } from "../../shared/agents/workbuddy";
import { join, parse } from "node:path";
import type { AgentRuntimeConfiguration } from "@nodex/agent-runtime/contracts";
import { workBuddySiteFor } from "@nodex/agent-runtime/workbuddy-sites";
import type { AcpAgentInstanceConfig } from "../../shared/acp-agent-settings";

const baseNames = new Set([
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SHELL",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
]);
const profileNames = new Set([
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
]);
const proxyName = /^(?:all|http|https|no)_proxy$/iu;

/** The host selects the environment once; the Runtime never implicitly inherits its process. */
export function acpProviderConfiguration(input: {
  readonly instance: AcpAgentInstanceConfig;
  readonly inheritedEnvironment: Readonly<Record<string, string | undefined>>;
  readonly environment: Readonly<Record<string, string>>;
  readonly homeDirectory: string;
  readonly profileDirectory: string;
}) {
  const { instance } = input;
  const workBuddy = instance.preset === workBuddyAgent.driver;
  const site = workBuddy ? workBuddySiteFor(instance.id) : undefined;
  if (workBuddy && !site) throw new Error("Unknown WorkBuddy connection");
  const managedHome = site
    ? join(input.profileDirectory, "agent-runtime", "profiles", site.homeName)
    : undefined;
  const isolatedHome =
    instance.credentials.kind === "isolated-home" ? instance.credentials.home : managedHome;
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.inheritedEnvironment)) {
    if (value === undefined) continue;
    const key = name.toUpperCase();
    if (
      baseNames.has(key) ||
      (instance.proxy === "inherit-host" && proxyName.test(name)) ||
      (instance.credentials.kind === "inherit-host-profile" && profileNames.has(key))
    )
      environment[name] = value;
  }
  if (isolatedHome !== undefined) {
    const home = isolatedHome;
    Object.assign(environment, {
      HOME: home,
      USERPROFILE: home,
      HOMEDRIVE: parse(home).root.replace(/[\\/]$/u, ""),
      HOMEPATH: home.slice(parse(home).root.length - 1),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      XDG_CACHE_HOME: join(home, ".cache"),
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
    });
  } else {
    environment.HOME ??= input.homeDirectory;
  }
  // A disabled instance still names the same native profile, without resolving its secrets.
  for (const variable of instance.environment) {
    if (!variable.sensitive && typeof variable.value === "string")
      environment[variable.name] = variable.value;
  }
  if (instance.enabled) Object.assign(environment, input.environment);
  if (managedHome && site)
    Object.assign(environment, {
      CODEBUDDY_CONFIG_DIR: join(managedHome, ".codebuddy"),
      ...(site.id === "china"
        ? { CODEBUDDY_INTERNET_ENVIRONMENT: "internal" }
        : {
            ACC_PRODUCT_CONFIG_V3: JSON.stringify({
              endpoint: site.origin,
              networkEnvironment: "public",
            }),
          }),
      DISABLE_AUTOUPDATER: "1",
    });
  const source = instance.source;
  return {
    driver: workBuddy ? workBuddyAgent.driver : "acpRegistry",
    displayName: instance.displayName,
    enabled: instance.enabled,
    environment: Object.entries(environment).map(([name, value]) => ({
      name,
      value,
      sensitive: instance.environment.some((entry) => entry.name === name && entry.sensitive),
    })),
    config: {
      ...(source.kind === "local"
        ? { source: "local", commandPath: source.executable, commandArgs: source.args }
        : {
            source: "registry",
            agentId: source.agentId,
            distribution: source.distribution,
            ...(source.installationId ? { installationId: source.installationId } : {}),
            ...(source.executableOverride ? { commandPath: source.executableOverride } : {}),
          }),
      inheritEnvironment: false,
      agentIdentity: instance.agentDefinitionId,
      discovery: "explicit",
      customModels: instance.customModels,
      ...(site
        ? { preset: workBuddyAgent.driver, authMethodId: site.authMethod }
        : instance.authMethodId
          ? { authMethodId: instance.authMethodId }
          : {}),
    },
  } satisfies AgentRuntimeConfiguration["providers"][string];
}
