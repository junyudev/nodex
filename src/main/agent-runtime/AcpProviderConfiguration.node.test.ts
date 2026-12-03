import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import type { AcpAgentInstanceConfig } from "../../shared/acp-agent-settings";
import { acpProviderConfiguration } from "./AcpProviderConfiguration";
const instance: AcpAgentInstanceConfig = {
  id: "agent",
  agentDefinitionId: "unknown-agent",
  displayName: "Agent",
  enabled: true,
  source: {
    kind: "local",
    executable: "agent-command",
    args: ["--acp", "quoted argument", "$(literal)"],
  },
  environment: [{ name: "API_KEY", sensitive: true, value: null }],
  credentials: { kind: "isolated-home", home: "/isolated" },
  proxy: "isolated",
  customModels: ["custom"],
};
it("projects arbitrary local commands with explicit secrets and isolated profile paths", () => {
  const result = acpProviderConfiguration({
    instance,
    inheritedEnvironment: {
      PATH: "/bin",
      HOME: "/host",
      APPDATA: "/host/app",
      XDG_CONFIG_HOME: "/host/config",
      HTTPS_PROXY: "host-proxy",
      NODE_OPTIONS: "--require unsafe",
      HOST_SECRET: "private",
    },
    environment: { API_KEY: "key" },
    homeDirectory: "/host",
    profileDirectory: "/nodex-profile",
  });
  expect(result.enabled).toBe(true);
  expect(result.config).toMatchObject({
    source: "local",
    commandPath: "agent-command",
    commandArgs: ["--acp", "quoted argument", "$(literal)"],
    inheritEnvironment: false,
    customModels: ["custom"],
  });
  const env = Object.fromEntries(result.environment!.map(({ name, value }) => [name, value]));
  expect(env).toMatchObject({
    HOME: "/isolated",
    PATH: "/bin",
    XDG_CONFIG_HOME: join("/isolated", ".config"),
    APPDATA: join("/isolated", "AppData", "Roaming"),
    API_KEY: "key",
  });
  for (const key of ["HOST_SECRET", "NODE_OPTIONS", "HTTPS_PROXY"])
    expect(env[key]).toBeUndefined();
  expect(result.environment).toContainEqual({ name: "API_KEY", value: "key", sensitive: true });
});
it("pins registry identity while independently preserving inherited host profile and proxy", () => {
  const result = acpProviderConfiguration({
    instance: {
      ...instance,
      source: {
        kind: "registry",
        agentId: "qoder",
        distribution: "npx",
        installationId: "receipt-v1",
      },
      credentials: { kind: "inherit-host-profile" },
      proxy: "inherit-host",
    },
    inheritedEnvironment: { HOME: "/host", XDG_DATA_HOME: "/data", HTTPS_PROXY: "proxy" },
    environment: {},
    homeDirectory: "/fallback",
    profileDirectory: "/nodex-profile",
  });
  expect(result.config).toMatchObject({
    source: "registry",
    agentId: "qoder",
    distribution: "npx",
    installationId: "receipt-v1",
    inheritEnvironment: false,
  });
  expect(Object.fromEntries(result.environment!.map(({ name, value }) => [name, value]))).toEqual({
    HOME: "/host",
    XDG_DATA_HOME: "/data",
    HTTPS_PROXY: "proxy",
  });
});

it.each([
  ["acp-workbuddy", "external", "workbuddy"],
  ["acp-workbuddy-cn", "internal", "workbuddy-cn"],
])("isolates %s and selects its own site", (id, authMethodId, directory) => {
  const result = acpProviderConfiguration({
    instance: {
      id,
      preset: "workbuddy",
      agentDefinitionId: "codebuddy-code",
      displayName: "WorkBuddy",
      source: { kind: "registry", agentId: "codebuddy-code", distribution: "auto" },
      credentials: { kind: "managed-home" },
      enabled: true,
      proxy: "inherit-host",
      environment: [],
      customModels: [],
    },
    inheritedEnvironment: {
      HOME: "/host",
      CODEBUDDY_CONFIG_DIR: "/host/account",
      CODEBUDDY_API_KEY: "host secret",
      ACC_PRODUCT_CONFIG_V3: "host endpoint",
      HTTPS_PROXY: "proxy",
    },
    environment: {},
    homeDirectory: "/host",
    profileDirectory: "/nodex-profile",
  });
  expect(result.config).toMatchObject({
    preset: "workbuddy",
    agentId: "codebuddy-code",
    authMethodId,
  });
  const home = join("/nodex-profile", "agent-runtime", "profiles", directory);
  const env = Object.fromEntries(result.environment.map(({ name, value }) => [name, value]));
  expect(env).toMatchObject({
    HOME: home,
    CODEBUDDY_CONFIG_DIR: join(home, ".codebuddy"),
    HTTPS_PROXY: "proxy",
    DISABLE_AUTOUPDATER: "1",
  });
  if (authMethodId === "internal") {
    expect(env.CODEBUDDY_INTERNET_ENVIRONMENT).toBe("internal");
    expect(env).not.toHaveProperty("ACC_PRODUCT_CONFIG_V3");
  } else
    expect(JSON.parse(env.ACC_PRODUCT_CONFIG_V3!)).toEqual({
      endpoint: "https://www.workbuddy.ai",
      networkEnvironment: "public",
    });
  expect(env).not.toHaveProperty("CODEBUDDY_API_KEY");
});
