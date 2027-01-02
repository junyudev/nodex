import type { AgentDefinition } from "./definition.ts";

/**
 * Named request levels available for an explicit Codex reasoning override. Persistent is the
 * top of the scale on models that offer it: Codex keeps the Turn going until its work is done.
 */
export const CODEX_PERSISTENT_EFFORT = "persistent";

export const CODEX_REQUEST_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  CODEX_PERSISTENT_EFFORT,
] as const;

export type CodexRequestEffort = (typeof CODEX_REQUEST_EFFORTS)[number];

export const isCodexRequestEffort = (value: unknown): value is CodexRequestEffort =>
  CODEX_REQUEST_EFFORTS.some((effort) => effort === value);

export const CODEX_BINDING = { driver: "codex", instanceId: "codex" } as const;

const codexUtilityFamily = (family: "luna" | "sol") =>
  new RegExp(String.raw`^(?:openai\.)?gpt-(\d+(?:\.\d+)*)-${family}$`, "iu");

export const codexAgent = {
  driver: CODEX_BINDING.driver,
  analyticsFamily: "codex",
  label: "Codex",
  icon: "openai",
  accent: "#8e9bff",
  modelFamilies: ["GPT-", "GPT "],
  redundantModelQualifiers: ["codex"],
  lightLowEffort: true,
  settingsAnchor: "codex",
  profileBased: false,
  registryAgentIds: ["codex-acp"],
  usageFromAccountControl: true,
  setup: {
    signIn: { via: "browser", owner: "native-account" },
    installation: { kind: "component", id: "codex" },
    firstRun: { order: 0, showWhenOff: true },
  },
  instructionFiles: {
    home: {
      files: [
        { path: "AGENTS.md", listed: true, shared: true, overriddenBy: "AGENTS.override.md" },
      ],
    },
    project: { files: [{ path: "AGENTS.md", listed: true, overriddenBy: "AGENTS.override.md" }] },
    homeAlwaysRead: true,
  },
  skillFolders: {
    folders: [
      { path: ".agents/skills", base: "project", recursive: true, destination: true },
      { path: ".codex/skills", base: "project", recursive: true },
      { path: "skills", base: "home", recursive: true },
      { path: ".agents/skills", base: "user", recursive: true, destination: true },
    ],
    sameNameSkillsCoexist: true,
  },
  capabilities: {
    automation: { modelSource: "appServer" },
    usageLedger: "codex",
    utilityModels: {
      beforeCatalog: "gpt-6-luna",
      writing: [codexUtilityFamily("luna")],
      suggestion: [codexUtilityFamily("sol")],
    },
    inbox: { suggestionEffort: "high" },
    nativeHistory: "codex",
    skills: "codex",
    predictions: "fork",
    desktopCatalogs: true,
    compactsFullContext: true,
    goals: { pause: true, clear: "control" },
  },
} as const satisfies AgentDefinition;
