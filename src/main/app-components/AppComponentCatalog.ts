import { join } from "node:path";
import type { AppComponentId } from "../../shared/app-components";
import { codexDefinition } from "./definitions/codex";
import { claudeCodeDefinition } from "./definitions/claude-code";
import { documentToolsDefinition } from "./definitions/document-tools";
import { desktopToolsDefinition } from "./definitions/desktop-tools";

/** One sealed archive, pinned by the release lock this build was made from. */
export interface AppComponentArchive {
  readonly assetName: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
}

/** How an unpacked archive is checked and laid out before it is published. */
export type AppComponentPayload =
  /** The Desktop Tools closure under `browser-runtime/`, bound to its manifest digest. */
  | { readonly kind: "desktop-tools"; readonly manifestSha256: string }
  | { readonly kind: "codex"; readonly metadataSha256: string; readonly entrypointSha256: string }
  /** One executable at `executable.path` inside the published root. */
  | {
      readonly kind: "claude-code";
      readonly executable: {
        readonly path: string;
        readonly size: number;
        readonly sha256: string;
      };
    }
  /** The managed Python closure, bound to its manifest digest. */
  | { readonly kind: "document-tools"; readonly manifestSha256: string };

export interface AppComponentDefinition {
  readonly id: AppComponentId;
  readonly archive: AppComponentArchive;
  readonly unpackedBytes: number;
  /**
   * `at-startup` installs in the background whenever it is turned on and missing. `on-first-use`
   * waits until a feature asks for it, then stays installed, including across updates.
   */
  readonly install: "at-startup" | "on-first-use";
  readonly payload: AppComponentPayload;
}

export interface AppComponentTarget {
  readonly platform: string;
  readonly arch: string;
  readonly isPackaged: boolean;
  readonly headless?: "space" | "personal";
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

export type AppComponentTargetKey = "darwin-arm64" | "win32-arm64" | "win32-x64";

// Catalog order is the display order. Install rank is local policy for the running build.
const catalogEntries = {
  "desktop-tools": { definition: desktopToolsDefinition, installRank: 1 },
  codex: { definition: codexDefinition, installRank: 0 },
  "claude-code": { definition: claudeCodeDefinition, installRank: 0 },
  "document-tools": { definition: documentToolsDefinition, installRank: 1 },
} satisfies Record<
  AppComponentId,
  {
    readonly definition: (target: AppComponentTargetKey) => AppComponentDefinition | null;
    readonly installRank: number;
  }
>;

export const appComponentInstallRank = (id: AppComponentId): number =>
  catalogEntries[id].installRank;

export function appComponentTargetKey(target: AppComponentTarget): AppComponentTargetKey | null {
  const key = `${target.platform}-${target.arch}`;
  return key === "darwin-arm64" || key === "win32-arm64" || key === "win32-x64" ? key : null;
}

/** Components this build offers for installation after the app. */
export function appComponentCatalog(target: AppComponentTarget): readonly AppComponentDefinition[] {
  const key = appComponentTargetKey(target);
  if (!key) return [];
  const optIn =
    target.environment?.NODE_ENV === "test"
      ? "NODEX_TEST_APP_COMPONENTS"
      : "NODEX_DEV_APP_COMPONENTS";
  if (!target.isPackaged && target.environment?.[optIn] !== "1") return [];
  return Object.entries(catalogEntries).flatMap(([id, entry]) => {
    if (target.headless && id === "desktop-tools") return [];
    const definition = entry.definition(key);
    return definition ? [definition] : [];
  });
}

export const appComponentDefinition = (
  target: AppComponentTarget,
  id: AppComponentId,
): AppComponentDefinition | null =>
  appComponentCatalog(target).find((component) => component.id === id) ?? null;

/**
 * A team Space's Host and a Desktop own separate stores even when given the same execution
 * directory. A personal background Host runs the Profile's own Components.
 */
export function appComponentHome(config: {
  readonly nodexHome: string;
  readonly headless?: "space" | "personal";
}) {
  return config.headless === "space" ? join(config.nodexHome, "runtime", "host") : config.nodexHome;
}
