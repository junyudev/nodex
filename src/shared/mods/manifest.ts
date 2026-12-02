import { z } from "zod";
import {
  modContributionId,
  modLocalizations,
  modTitle,
  type ModLocalization,
  type ModLocalizations,
} from "./mod-localizations";
import { NODEX_PLUGIN_NAMESPACE } from "../agent-plugins/types";
import { MOD_NODEX_TOOLS } from "./nodex-tools";

/**
 * A Mod's Nodex contributions: where it appears in Nodex and what it runs there. The file lives
 * in the package's Nodex extension directory, so a Mod stays an ordinary Agent Plugins, Codex or
 * Claude package that other clients read without it.
 */
export const MOD_MANIFEST_PATH = `${NODEX_PLUGIN_NAMESPACE}/mod.json`;
export const MOD_MANIFEST_VERSION = 1;

const contributionId = modContributionId;
const title = modTitle;
const fileExtension = z
  .string()
  .regex(/^\.[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/u, "Use a file extension such as .csv.");
const packagePath = z
  .string()
  .regex(
    /^\.(?![^\\]*\/\.\.(?:\/|$))\/[^\\\p{Cc}]+$/u,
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
 * An interactive view, drawn from a package HTML file or an MCP App resource on a server.
 */
export const modView = z
  .strictObject({
    id: contributionId,
    title,
    server: toolReference.server.optional(),
    tool: toolReference.tool.optional(),
    resource: packagePath.regex(/\.html?$/i, "Use an HTML file.").optional(),
    icon: packagePath.optional(),
    in: z.array(modViewPlacement).min(1).max(4),
  })
  .transform(({ resource, server, tool, ...view }, ctx) => {
    if (resource !== undefined && server === undefined && tool === undefined)
      return { ...view, resource };
    if (resource === undefined && server !== undefined && tool !== undefined)
      return { ...view, server, tool };
    if (resource !== undefined || (server === undefined && tool === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["resource"],
        message:
          resource === undefined
            ? "Declare a resource or both server and tool for a view."
            : "Use either resource or server and tool for a view.",
      });
      return z.NEVER;
    }
    ctx.addIssue({
      code: "custom",
      path: server === undefined ? ["server"] : ["tool"],
      message:
        server === undefined
          ? "Declare the tool’s MCP server."
          : "Declare the server’s launch tool.",
    });
    return z.NEVER;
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
  /** The Mod's colored logo, when its package manifest has no logo. */
  icon: packagePath.optional(),
  /** A single-color SVG Nodex can tint to match its controls. */
  glyph: packagePath.regex(/\.svg$/i, "Use an SVG file.").optional(),
  nodex: z
    .array(
      z.enum(MOD_NODEX_TOOLS, {
        error: `Allowed Nodex tools: ${MOD_NODEX_TOOLS.join(", ")}.`,
      }),
    )
    .superRefine((names, ctx) => {
      names.forEach((name, index) => {
        if (names.indexOf(name) !== index)
          ctx.addIssue({
            code: "custom",
            path: [index],
            message: `"${name}" is already declared.`,
          });
      });
    })
    .optional(),
  views: z.array(modView).max(16).default([]),
  commands: z.array(modCommand).max(32).default([]),
  themes: z.array(modTheme).max(8).default([]),
  localizations: modLocalizations.optional(),
});

export type ModViewPlacement = z.infer<typeof modViewPlacement>;
export type ModView = z.infer<typeof modView>;
export type ModCommandContext = z.infer<typeof modCommandContext>;
export type ModCommand = z.infer<typeof modCommand>;
export type ModTheme = z.infer<typeof modTheme>;
export type { ModLocalization, ModLocalizations };
export type ModManifest = z.infer<typeof modManifest>;

export interface ModManifestIssue {
  /** JSON path inside the manifest, such as `views.0.in`. */
  readonly field: string;
  readonly message: string;
}

export type ModManifestParse =
  | { readonly status: "valid"; readonly manifest: ModManifest }
  | { readonly status: "invalid"; readonly issues: readonly ModManifestIssue[] };

/** Validates a decoded `mod.json`, including unique contribution ids and valid localization references. */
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
  const localizations = Object.entries(parsed.data.localizations ?? {});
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
    localizations.forEach(([tag, localization]) => {
      Object.keys(localization[kind] ?? {}).forEach((id) => {
        if (seen.has(id)) return;
        issues.push({
          field: `localizations.${tag}.${kind}.${id}`,
          message: `No declared ${kind.slice(0, -1)} uses "${id}".`,
        });
      });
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
