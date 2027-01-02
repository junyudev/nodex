import type { ModMessageSender } from "./manifest";

/**
 * Nodex installs Mods into its own registry in the Profile. Codex reads the registry as one more
 * marketplace and installs Agent plugins natively; every other Agent receives Mods from Nodex. A Mod's
 * identity is `name@nodex-mods`, the same id Codex uses for it.
 */
export const MODS_MARKETPLACE = "nodex-mods";
export const MODS_MARKETPLACE_DISPLAY_NAME = "Nodex Mods";

export const modId = (name: string) => `${name}@${MODS_MARKETPLACE}`;
export const modNameFromId = (id: string): string | null => {
  const [name, marketplace, extra] = id.split("@");
  return name && marketplace === MODS_MARKETPLACE && extra === undefined ? name : null;
};

/** Where an installed Mod came from, which also decides how it updates. */
export type ModSource =
  /** A reviewed copy of a folder. Update from folder copies it again. */
  | { readonly kind: "folder"; readonly path: string }
  /** A reviewed checkout of a Git repository at a branch, tag or the default branch. */
  | {
      readonly kind: "git";
      readonly url: string;
      readonly ref: string | null;
      readonly commit: string;
      /** Package directory inside the repository, when it is not the root. */
      readonly subdirectory: string | null;
    }
  /**
   * A folder that is still being written, usually by an Agent. Nodex reads it in place and picks
   * up each change without another review.
   */
  | { readonly kind: "develop"; readonly path: string }
  /** An in-place package distributed with Nodex. */
  | { readonly kind: "bundled" };

export type ModSourceKind = ModSource["kind"];
export type ReviewedModSource = Extract<ModSource, { kind: "folder" | "git" }>;

export interface ModRecord {
  readonly id: string;
  /** Package name; also the directory name under the registry. */
  readonly name: string;
  readonly version: string | null;
  /** Hex SHA-256 of the package content. */
  readonly digest: string;
  readonly source: ModSource;
  readonly enabled: boolean;
  /**
   * Whose messages it checks beside the person's. Kept here, because Nodex has to know that it
   * checks messages even when its package cannot be read.
   */
  readonly guards?: readonly ModMessageSender[];
  readonly installedAt: string;
  readonly updatedAt: string;
}

/** One part of a package that Nodex left out, or something that went wrong while the Mod ran. */
export interface ModDiagnosticMessage {
  /** Package-relative file, with `#` and the JSON path inside it when Nodex knows it. */
  readonly path: string;
  readonly message: string;
  /** Set when this Nodex has no such part, which can be fine in a Mod for a newer version. */
  readonly unknown?: true;
  /** Set when it went wrong while the Mod ran. Nothing was left out. */
  readonly ran?: true;
}

/**
 * What Nodex found reading a developing Mod, so its author can fix it, and what went wrong while a
 * Mod ran. A `loaded` Mod works without the parts its messages name; a `rejected` one adds nothing
 * until it is fixed.
 */
export interface ModDiagnostics {
  readonly id: string;
  readonly checkedAt: string;
  readonly status: "loaded" | "rejected";
  readonly messages: readonly ModDiagnosticMessage[];
}

/** The Git repository and package directory to prepare for review. */
export interface ModGitInput {
  readonly url: string;
  readonly ref?: string;
  readonly subdirectory?: string;
}
