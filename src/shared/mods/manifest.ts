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
const modViewSurface = z.enum(["rail", "chat", "page"]);
const modViewFiles = z.strictObject({ files: z.array(fileExtension).min(1).max(32) });

/**
 * An interactive view. Its tool declares the MCP App resource it draws (`_meta.ui.resourceUri`),
 * and Nodex calls it when the view opens.
 */
const modView = z.strictObject({
  id: contributionId,
  title,
  ...toolReference,
  icon: packagePath.optional(),
  /** Read one by one, so a view keeps the placements this Nodex has. */
  in: z.array(z.unknown()).min(1).max(32),
});

/** What Nodex hands a command's tool about where the person ran it. */
const modCommandContext = z.enum(["page", "chat", "project"]);

/**
 * A command the person runs from the command palette. Nodex calls its tool with the context it
 * names; the tool is for Nodex only and stays hidden from Agents.
 */
const modCommand = z.strictObject({
  id: contributionId,
  title,
  ...toolReference,
  context: z.array(modCommandContext).max(3).default([]),
});

/** A theme sets Nodex's accent color for light and dark appearances. */
const modTheme = z.strictObject({
  id: contributionId,
  title,
  accent: z.strictObject({ light: hexColor, dark: hexColor.optional() }),
});

export type ModViewPlacement = z.infer<typeof modViewSurface> | z.infer<typeof modViewFiles>;
export type ModView = Omit<z.infer<typeof modView>, "in"> & {
  readonly in: readonly ModViewPlacement[];
};
export type ModCommandContext = z.infer<typeof modCommandContext>;
export type ModCommand = z.infer<typeof modCommand>;
export type ModTheme = z.infer<typeof modTheme>;

/** What Nodex uses of a `mod.json`. Parts it could not read are left out. */
export interface ModManifest {
  readonly version: typeof MOD_MANIFEST_VERSION;
  /** How Nodex names the Mod, when its package manifest has no display name of its own. */
  readonly displayName?: string;
  /** The Mod's icon in the rail and Customize, when its package manifest has no logo. */
  readonly icon?: string;
  readonly views: readonly ModView[];
  readonly commands: readonly ModCommand[];
  readonly themes: readonly ModTheme[];
  /** Tools of commands Nodex skipped. They stay hidden from Agents like every command's tool. */
  readonly skippedCommandTools?: readonly { readonly server: string; readonly tool: string }[];
}

export interface ModManifestIssue {
  /**
   * - `skipped`: Nodex could not read this part, and the rest of the Mod works without it.
   * - `unknown`: this Nodex has no such part, which is a typo or belongs to a newer version.
   */
  readonly kind: "skipped" | "unknown";
  /** JSON path inside the manifest, such as `views.0.in`. */
  readonly field: string;
  readonly message: string;
}

export type ModManifestParse =
  | {
      readonly status: "read";
      readonly manifest: ModManifest;
      readonly issues: readonly ModManifestIssue[];
    }
  /** The file is no manifest this Nodex can use, so it adds nothing. */
  | { readonly status: "rejected"; readonly message: string };

type Report = (kind: ModManifestIssue["kind"], field: string, message: string) => void;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const at = (field: string, path: readonly PropertyKey[]) => [field, ...path.map(String)].join(".");

/** A copy of a JSON value without the keys its schema does not know. */
function withoutUnknownKeys(
  value: unknown,
  issues: readonly { readonly path: readonly PropertyKey[]; readonly keys: readonly string[] }[],
): unknown {
  const copy: unknown = structuredClone(value);
  for (const { path, keys } of issues) {
    const owner = path.reduce<unknown>(
      (node, key) => (node as Record<PropertyKey, unknown> | undefined)?.[key],
      copy,
    );
    if (isRecord(owner)) for (const key of keys) delete owner[key];
  }
  return copy;
}

/** Reads one part. Unknown keys are named and ignored; any other problem skips the part. */
function readPart<T>(
  schema: z.ZodType<T>,
  value: unknown,
  field: string,
  report: Report,
): T | undefined {
  const strict = schema.safeParse(value);
  if (strict.success) return strict.data;
  const unknown = strict.error.issues.filter((issue) => issue.code === "unrecognized_keys");
  for (const { path, keys } of unknown)
    for (const key of keys) report("unknown", at(field, [...path, key]), UNKNOWN_PART);
  const known = unknown.length ? schema.safeParse(withoutUnknownKeys(value, unknown)) : strict;
  if (known.success) return known.data;
  for (const { path, message } of known.error.issues) report("skipped", at(field, path), message);
  return undefined;
}

const UNKNOWN_PART = "This version of Nodex does not know this part.";

/** Reads a contribution list entry by entry. Of several entries with one id, the first counts. */
function readEntries<T extends { readonly id: string }>(
  manifest: Readonly<Record<string, unknown>>,
  kind: "views" | "commands" | "themes",
  limit: number,
  read: (value: unknown, field: string) => T | undefined,
  report: Report,
): readonly T[] {
  const value = manifest[kind];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    report("skipped", kind, "Expected a list.");
    return [];
  }
  if (value.length > limit) report("skipped", kind, `Nodex reads the first ${limit} ${kind}.`);
  const entries = new Map<string, T>();
  value.slice(0, limit).forEach((item: unknown, index) => {
    const field = `${kind}.${index}`;
    const entry = read(item, field);
    if (!entry) return;
    if (entries.has(entry.id))
      report("skipped", `${field}.id`, `Another ${kind.slice(0, -1)} uses "${entry.id}".`);
    else entries.set(entry.id, entry);
  });
  return [...entries.values()];
}

function readPlacement(value: unknown, field: string, report: Report) {
  if (isRecord(value) && "files" in value) return readPart(modViewFiles, value, field, report);
  const surface = modViewSurface.safeParse(value);
  if (surface.success) return surface.data;
  // Another word or shape can be a place that a newer Nodex has.
  report("unknown", field, UNKNOWN_PART);
  return undefined;
}

function readView(value: unknown, field: string, report: Report): ModView | undefined {
  const view = readPart(modView, value, field, report);
  if (!view) return undefined;
  const placements = view.in.flatMap((placement, index) => {
    const read = readPlacement(placement, `${field}.in.${index}`, report);
    return read === undefined ? [] : [read];
  });
  if (placements.length > 0) return { ...view, in: placements };
  report("skipped", `${field}.in`, "Name at least one place where this Nodex can open the view.");
  return undefined;
}

/**
 * Reads a decoded `mod.json` part by part, so one mistake, or a part from a newer Nodex, costs
 * only itself. A newer manifest version can give known parts another meaning, so it is rejected.
 */
export function parseModManifest(value: unknown): ModManifestParse {
  if (!isRecord(value)) return { status: "rejected", message: "Expected a JSON object." };
  const { version } = value;
  if (version !== MOD_MANIFEST_VERSION)
    return {
      status: "rejected",
      message:
        typeof version === "number" && version > MOD_MANIFEST_VERSION
          ? `This Mod uses version ${version} of mod.json. Update Nodex to use what it adds.`
          : `Set "version" to ${MOD_MANIFEST_VERSION}.`,
    };
  const issues: ModManifestIssue[] = [];
  const report: Report = (kind, field, message) => issues.push({ kind, field, message });
  const readField = <T>(schema: z.ZodType<T>, field: string) =>
    value[field] === undefined ? undefined : readPart(schema, value[field], field, report);

  const displayName = readField(title, "displayName");
  const icon = readField(packagePath, "icon");
  const views = readEntries(
    value,
    "views",
    16,
    (item, field) => readView(item, field, report),
    report,
  );
  const commands = readEntries(
    value,
    "commands",
    32,
    (item, field) => readPart(modCommand, item, field, report),
    report,
  );
  // Checked against every declared command, whatever it was skipped for.
  const skippedCommandTools = [value.commands].flat().flatMap((item) => {
    const declared = z.object(toolReference).safeParse(item);
    if (!declared.success) return [];
    const { server, tool } = declared.data;
    return commands.some((command) => command.server === server && command.tool === tool)
      ? []
      : [{ server, tool }];
  });
  const themes = readEntries(
    value,
    "themes",
    8,
    (item, field) => readPart(modTheme, item, field, report),
    report,
  );
  for (const key of Object.keys(value))
    if (!MANIFEST_PARTS.has(key)) report("unknown", key, UNKNOWN_PART);
  return {
    status: "read",
    manifest: {
      version: MOD_MANIFEST_VERSION,
      ...(displayName === undefined ? {} : { displayName }),
      ...(icon === undefined ? {} : { icon }),
      views,
      commands,
      themes,
      ...(skippedCommandTools.length ? { skippedCommandTools } : {}),
    },
    issues,
  };
}

const MANIFEST_PARTS: ReadonlySet<string> = new Set([
  "version",
  "displayName",
  "icon",
  "views",
  "commands",
  "themes",
] satisfies readonly (keyof ModManifest)[]);

/** Tools Nodex calls for itself. Agents never see them. */
export function modHostOnlyTools(manifest: ModManifest): ReadonlySet<string> {
  return new Set(
    [...manifest.commands, ...(manifest.skippedCommandTools ?? [])].map(
      ({ server, tool }) => `${server}\u0000${tool}`,
    ),
  );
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
