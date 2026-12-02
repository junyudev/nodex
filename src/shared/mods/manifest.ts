import { z } from "zod";
import { NODEX_PLUGIN_NAMESPACE } from "../agent-plugins/types";

/**
 * A Mod's Nodex contributions: where it appears in Nodex and what it runs there. The file lives
 * in the package's Nodex extension directory, so a Mod stays an ordinary Agent Plugins, Codex or
 * Claude package that other clients read without it.
 */
export const MOD_MANIFEST_PATH = `${NODEX_PLUGIN_NAMESPACE}/mod.json`;
export const MOD_MANIFEST_VERSION = 1;

const contributionId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/u, "Use lowercase letters, digits and hyphens.");
const title = z.string().trim().min(1).max(80);
const fileExtension = z
  .string()
  .regex(/^\.[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/u, "Use a file extension such as .csv.");
const packagePath = z
  .string()
  .regex(
    /^\.\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\\]+$/u,
    "Use a path inside the package, such as ./icon.svg.",
  );
const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/u, "Use a six-digit hex color such as #3a83f7.");

/** The tool on one of the Mod's own MCP servers that runs a contribution. */
const toolReference = {
  /** The server's key in the package's MCP declaration. */
  server: z.string().min(1).max(128),
  tool: z.string().min(1).max(128),
};

/**
 * Where a view opens:
 * - `rail`: a destination after the built-in ones, filling the Workbench.
 * - `chat`: beside a chat, from the right panel's Apps.
 * - `page`: beside a Page, which it receives as context.
 * - `{ files }`: Open with the Mod for files with these extensions.
 */
export const modViewPlacement = z.union([
  z.literal("rail"),
  z.literal("chat"),
  z.literal("page"),
  z.strictObject({ files: z.array(fileExtension).min(1).max(32) }),
]);

/**
 * An interactive view. Its tool declares the MCP App resource it draws (`_meta.ui.resourceUri`),
 * and Nodex calls it when the view opens.
 */
export const modView = z.strictObject({
  id: contributionId,
  title,
  ...toolReference,
  icon: packagePath.optional(),
  in: z.array(modViewPlacement).min(1).max(4),
});

/** What Nodex hands a command's tool about where the person ran it. */
export const modCommandContext = z.enum(["page", "chat", "project"]);

/**
 * A command the person runs from the command palette. Nodex calls its tool with the context it
 * names; the tool is for Nodex only and stays hidden from Agents.
 */
export const modCommand = z.strictObject({
  id: contributionId,
  title,
  ...toolReference,
  context: z.array(modCommandContext).max(3).default([]),
});

/** A theme sets Nodex's accent color for light and dark appearances. */
export const modTheme = z.strictObject({
  id: contributionId,
  title,
  accent: z.strictObject({ light: hexColor, dark: hexColor.optional() }),
});

export const modManifest = z.strictObject({
  version: z.literal(MOD_MANIFEST_VERSION),
  /** How Nodex names the Mod, when its package manifest has no display name of its own. */
  displayName: title.optional(),
  /** The Mod's icon in the rail and Customize, when its package manifest has no logo. */
  icon: packagePath.optional(),
  views: z.array(modView).max(16).default([]),
  commands: z.array(modCommand).max(32).default([]),
  themes: z.array(modTheme).max(8).default([]),
});

export type ModViewPlacement = z.infer<typeof modViewPlacement>;
export type ModView = z.infer<typeof modView>;
export type ModCommandContext = z.infer<typeof modCommandContext>;
export type ModCommand = z.infer<typeof modCommand>;
export type ModTheme = z.infer<typeof modTheme>;
export type ModManifest = z.infer<typeof modManifest>;

export interface ModManifestIssue {
  /** JSON path inside the manifest, such as `views.0.in`. */
  readonly field: string;
  readonly message: string;
}

export type ModManifestParse =
  | { readonly status: "valid"; readonly manifest: ModManifest }
  | { readonly status: "invalid"; readonly issues: readonly ModManifestIssue[] };

/** Validates a decoded `mod.json`, including that contribution ids are unique per kind. */
export function parseModManifest(value: unknown): ModManifestParse {
  const parsed = modManifest.safeParse(value);
  if (!parsed.success)
    return {
      status: "invalid",
      issues: parsed.error.issues.map(({ path, message }) => ({
        field: path.join("."),
        message,
      })),
    };
  const issues: ModManifestIssue[] = [];
  for (const kind of ["views", "commands", "themes"] as const) {
    const seen = new Set<string>();
    parsed.data[kind].forEach(({ id }, index) => {
      if (seen.has(id))
        issues.push({
          field: `${kind}.${index}.id`,
          message: `Another ${kind.slice(0, -1)} uses "${id}".`,
        });
      seen.add(id);
    });
  }
  return issues.length ? { status: "invalid", issues } : { status: "valid", manifest: parsed.data };
}

/** Tools Nodex calls for itself. Agents never see them. */
export function modHostOnlyTools(manifest: ModManifest): ReadonlySet<string> {
  return new Set(manifest.commands.map(({ server, tool }) => `${server}\u0000${tool}`));
}

export const isModHostOnlyTool = (
  manifest: ModManifest | null | undefined,
  server: string,
  tool: string,
) =>
  manifest !== null &&
  manifest !== undefined &&
  modHostOnlyTools(manifest).has(`${server}\u0000${tool}`);

/** Whether the Mod changes Nodex itself, as opposed to only giving Agents skills and tools. */
export const modExtendsNodex = (manifest: ModManifest | null | undefined) =>
  !!manifest && manifest.views.length + manifest.commands.length + manifest.themes.length > 0;
