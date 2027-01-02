import type { AgentProfileDefinition } from "./profile-definition.ts";

/** Histories Nodex reads through one of the Agent's profiles; Codex keeps one shared home. */
export const PROFILE_NATIVE_HISTORIES = ["claude", "antigravity"] as const;
export type ProfileNativeHistory = (typeof PROFILE_NATIVE_HISTORIES)[number];

export interface AgentUtilityModels {
  /** A model or native alias the Runtime can name before discovery finishes. */
  readonly beforeCatalog: string;
  /** Family patterns in preference order, each capturing the numbered version. */
  readonly writing?: readonly RegExp[];
  readonly suggestion?: readonly RegExp[];
}

/** Product integrations offered by an Agent. Missing capabilities are off. */
export interface AgentCapabilities {
  readonly utilityModels?: AgentUtilityModels;
  readonly automation?: { readonly modelSource: "appServer" | "native" | "discovery" | "account" };
  readonly inbox?: { readonly suggestionEffort: "medium" | "high" };
  /** Whose conversation history a person can copy into Nodex. */
  readonly nativeHistory?: "codex" | ProfileNativeHistory;
  readonly cliBootstrap?: true;
  readonly usageLedger?: "codex" | "claude";
  readonly nativeSkillPrompts?: true;
  readonly skills?: "codex" | "claude";
  readonly nativeApplicationTools?: true;
  readonly predictions?: "native" | "fork";
  readonly desktopCatalogs?: true;
  readonly subscriptionUsage?: true;
  readonly modelsOptIn?: true;
  /** It summarizes a full context by itself, so a long chat goes on without the person. */
  readonly compactsFullContext?: true;
  /**
   * How a person steers the Agent's native `/goal`. `pause` lets an active goal pause at once and
   * a stopped one resume with `/goal resume`. `clear` is `control` when the Runtime clears the
   * goal at once, even mid-run, or `command` when only running `/goal clear` as a Turn can.
   */
  readonly goals?: { readonly pause?: true; readonly clear: "control" | "command" };
}

export type AgentAnalyticsFamily = "codex" | "claude" | "opencode" | "antigravity" | "acp";

/**
 * Where a person signs in. `account` is the Agent's own account controls, which any surface can
 * show in place, such as beneath a setup row, instead of sending the person to Settings.
 */
export type AgentSignIn =
  | { readonly via: "settings" | "dialog" | "account" }
  | { readonly via: "browser" | "terminal"; readonly owner: string };

/** How a person finishes setup for an Agent instance. */
export interface AgentSetup {
  readonly signIn?: AgentSignIn;
  readonly models?: "choose" | "discover";
  readonly installation?: {
    readonly kind: "component" | "managed";
    readonly id: string;
  };
  /** People install it themselves, so Nodex offers its newer releases. */
  readonly updates?: true;
  readonly firstRun?: {
    readonly order: number;
    readonly showWhenOff?: true;
    readonly terminalInstall?: true;
    readonly requireKnownAccount?: true;
  };
}

export interface AgentUsageMeter {
  readonly preference: string;
  readonly label: string;
  readonly accountWindows?: readonly string[];
  /**
   * The account has several quotas that each limit only their own models. A window's id names its
   * quota before its length: `gemini-5h` and `gemini-weekly` measure one quota.
   */
  readonly separateQuotas?: true;
  readonly keepWindowLabels?: true;
  readonly accountTypes?: readonly string[];
  /** The profile setting that holds a saved profile's account type, when only some report usage. */
  readonly accountTypeSetting?: string;
  readonly showPlaceholder?: true;
  readonly signOut?: true;
  readonly keepProfileLabel?: true;
  readonly trackedBySettings?: true;
  /**
   * A saved profile can find its account only after its check, so the meter is asked again each
   * interval until it reports.
   */
  readonly accountLoadsLater?: true;
}

/** One instruction file an Agent reads, relative to the folder it reads from. */
export interface AgentInstructionFile {
  readonly path: string;
  /** Listed while it is missing too, so the person can create it where the Agent looks. */
  readonly listed?: true;
  /** Shared with the instance's shared home, such as a CLI home both an app and its CLI read. */
  readonly shared?: true;
  /** A file the Agent reads in this one's place while that file has content. */
  readonly overriddenBy?: string;
  /**
   * Another Agent's file read in this one's place while this one is missing, when the instance
   * reads that Agent's files: beside it, or relative to the home its process sees (`~`).
   */
  readonly fallback?: { readonly path: string; readonly base?: "user" };
}

/** What an Agent reads from one folder: its files in order, then every file in its rule folders. */
export interface AgentInstructionFileLayout {
  readonly files: readonly AgentInstructionFile[];
  /**
   * Files read in place of all of `files` while none of them exists, as Claude Code reads a
   * Project's `AGENTS.md` when it has no `CLAUDE.md`.
   */
  readonly fallback?: readonly string[];
  readonly rules?: readonly { readonly folder: string; readonly recursive?: true }[];
}

/** One folder an Agent reads skills from. */
export interface AgentSkillFolder {
  /** Relative to its base. */
  readonly path: string;
  /**
   * `home` is the instance's own home, such as `CODEX_HOME` or Claude's configuration folder;
   * `user` is the home folder its process sees as `~`; `project` is each Project folder.
   */
  readonly base: "home" | "user" | "project";
  /** Skills may sit in nested folders. */
  readonly recursive?: true;
  /** Read only while the instance reads another Agent's skills, as OpenCode does Claude's. */
  readonly compatibility?: true;
  /**
   * Offered as a place for a new skill while it holds none. Other folders appear once they hold
   * skills, so an Agent with many folders still offers one place per kind.
   */
  readonly destination?: true;
}

/**
 * Where an Agent reads skills, highest precedence first: a skill named like one in an earlier
 * folder is shadowed for that Agent, unless its same-name skills coexist.
 */
export interface AgentSkillFolders {
  readonly folders: readonly AgentSkillFolder[];
  readonly sameNameSkillsCoexist?: true;
}

/** Where an Agent reads instruction files: in its own home and in each Project folder. */
export interface AgentInstructionFiles {
  readonly home: AgentInstructionFileLayout;
  readonly project: AgentInstructionFileLayout;
  /** The Agent cannot start without its home files, even in a chat that leaves files out. */
  readonly homeAlwaysRead?: true;
}

export interface AgentDefinition {
  readonly driver: string;
  readonly aliases?: readonly string[];
  readonly label: string;
  readonly conversationLabel?: string | null;
  readonly attributionLabel?: string;
  readonly analyticsFamily?: AgentAnalyticsFamily;
  readonly icon?: "openai" | "claude" | "opencode" | "antigravity" | "workbuddy";
  /** Accent for connections to this Agent in a delegation map. */
  readonly accent?: string;
  readonly modelFamilies?: readonly string[];
  readonly redundantModelQualifiers?: readonly string[];
  /** Calls its lowest effort level Light, where every other Agent says Low. */
  readonly lightLowEffort?: true;
  readonly settingsAnchor?: string;
  readonly profileAnchorPrefix?: string;
  readonly profileBased: boolean;
  readonly profile?: AgentProfileDefinition;
  readonly registryAgentIds?: readonly string[];
  readonly setup?: AgentSetup;
  readonly usageMeter?: AgentUsageMeter;
  readonly usageFromAccountControl?: true;
  readonly capabilities: AgentCapabilities;
  /** The instruction files the Agent reads, which Customize lists and edits. */
  readonly instructionFiles?: AgentInstructionFiles;
  /** The folders the Agent reads skills from, which Customize lists. */
  readonly skillFolders?: AgentSkillFolders;
}
