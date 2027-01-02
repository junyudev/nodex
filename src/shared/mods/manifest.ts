import { z } from "zod";
import { NODEX_PLUGIN_NAMESPACE } from "../agent-plugins/types";
import {
  MOD_LOCALIZED_KINDS,
  modContributionId as contributionId,
  modDescription,
  modLanguageTag,
  modTitle as title,
  type ModContributionKind,
  type ModLocalization,
  type ModLocalizations,
} from "./mod-localizations";
import { isModNodexTool, type ModNodexToolName } from "./nodex-tools";

/**
 * A Mod's Nodex contributions: where it appears in Nodex and what it runs there. The file lives
 * in the package's Nodex extension directory, so a Mod stays an ordinary Agent Plugins, Codex or
 * Claude package that other clients read without it.
 */
export const MOD_MANIFEST_PATH = `${NODEX_PLUGIN_NAMESPACE}/mod.json`;
export const MOD_MANIFEST_VERSION = 1;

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
 * - `sidebar`: a section in Home's sidebar, for a native view only.
 * - `{ files }`: Open with the Mod for files with these extensions.
 */
const modViewSurface = z.enum(["rail", "chat", "page", "sidebar"]);
const modViewFiles = z.strictObject({ files: z.array(fileExtension).min(1).max(32) });

/**
 * An interactive view with one source:
 * - `ui`: a component in the package, drawn with Nodex's own elements. Its `server` is the one
 *   whose tools it can call.
 * - `resource`: an HTML file in the package.
 * - `server` and `tool`: the MCP App resource that the tool declares (`_meta.ui.resourceUri`).
 *   Nodex calls the tool when the view opens.
 */
const modView = z
  .strictObject({
    id: contributionId,
    title,
    server: toolReference.server.optional(),
    tool: toolReference.tool.optional(),
    resource: packagePath.regex(/\.html?$/i, "Use an HTML file.").optional(),
    ui: packagePath.regex(/\.[jt]sx?$/i, "Use a .tsx, .jsx, .ts or .js file.").optional(),
    icon: packagePath.optional(),
    /** Read one by one, so a view keeps the placements this Nodex has. */
    in: z.array(z.unknown()).min(1).max(32),
  })
  .transform(({ ui, resource, server, tool, ...view }, ctx) => {
    const wrong = (field: string, message: string) => {
      ctx.addIssue({ code: "custom", path: [field], message });
      return z.NEVER;
    };
    if (ui !== undefined) {
      if (resource !== undefined || tool !== undefined)
        return wrong(
          resource === undefined ? "tool" : "resource",
          "A ui view has no other source. Call tools from its code.",
        );
      return { ...view, ui, ...(server !== undefined && { server }) };
    }
    if (resource !== undefined)
      return server === undefined && tool === undefined
        ? { ...view, resource }
        : wrong("resource", "Use either resource or server and tool for a view.");
    if (server !== undefined && tool !== undefined) return { ...view, server, tool };
    if (server === undefined && tool === undefined)
      return wrong("ui", "Declare a ui, a resource, or both server and tool for a view.");
    return server === undefined
      ? wrong("server", "Declare the tool’s MCP server.")
      : wrong("tool", "Declare the server’s launch tool.");
  });

/** What Nodex hands a command about where the person ran it. */
const modCommandContext = z.enum(["page", "chat", "project"]);

/**
 * A command the person runs from the command palette. Nodex runs the function of that id in the
 * Mod's `main`, or calls a tool on one of its servers, with the context it names. Such a tool is
 * for Nodex only and stays hidden from Agents.
 */
const modCommand = z
  .strictObject({
    id: contributionId,
    title,
    server: toolReference.server.optional(),
    tool: toolReference.tool.optional(),
    context: z.array(modCommandContext).max(3).default([]),
  })
  .transform(({ server, tool, ...command }, ctx): ModCommand => {
    if (server !== undefined && tool !== undefined) return { ...command, server, tool };
    if (server === undefined && tool === undefined) return command;
    ctx.addIssue({
      code: "custom",
      path: [server === undefined ? "server" : "tool"],
      message: "Name both the server and its tool, or neither to run a function of main.",
    });
    return z.NEVER;
  });

/** What a guard calls the parts it hides. The Agent reads `[<label> hidden]` in their place. */
const modHiddenLabel = z
  .string()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u, "Use up to 40 letters, digits and spaces.");

/** Who else can send a message that a Mod takes part in, beside the person. */
export const modMessageSenders = z.array(z.enum(["automations", "agents"])).max(2);
export type ModMessageSender = z.output<typeof modMessageSenders>[number];

/**
 * How a Mod takes part in messages on their way to Agents. Without `from`, only in the ones the
 * person sends.
 */
const modMessagePart = z
  .strictObject({
    guard: z.array(modHiddenLabel).min(1).max(16).optional(),
    rewrite: z.literal(true).optional(),
    from: modMessageSenders.default([]),
  })
  .refine(({ guard, rewrite }) => guard !== undefined || rewrite, {
    message: "Declare guard with the labels it hides, rewrite, or both.",
  });

/** What a Mod is told about after it happened. */
export const MOD_WATCHES = ["chats", "pages"] as const;
const modWatch = z.array(z.enum(MOD_WATCHES)).min(1).max(MOD_WATCHES.length);

/** A theme sets Nodex's accent color for light and dark appearances. */
const modTheme = z.strictObject({
  id: contributionId,
  title,
  accent: z.strictObject({ light: hexColor, dark: hexColor.optional() }),
});

/**
 * A system prompt the person can start a chat with. Its words are a file in the package, so the
 * whole of it can be read before the Mod is installed. Each switch leaves something out.
 */
const modSystemPrompt = z
  .strictObject({
    id: contributionId,
    title,
    /** Replaces the Agent's own main prompt. Without it, the chat keeps the Agent's. */
    file: packagePath.regex(/\.md$/i, "Use a Markdown file.").optional(),
    /** Whether the chat has Nodex's tools and the guidance for using them. */
    nodex: z.boolean().default(true),
    /** Whether the chat has other Mods' skills and tools. It always has this Mod's. */
    mods: z.boolean().default(true),
    /** Whether the chat reads the person's instructions and files such as AGENTS.md. */
    instructions: z.boolean().default(true),
  })
  .refine(
    ({ file, nodex, mods, instructions }) => file !== undefined || !(nodex && mods && instructions),
    { path: ["file"], message: "Name a Markdown file, or this is the standard system prompt." },
  );

export type ModViewPlacement = z.infer<typeof modViewSurface> | z.infer<typeof modViewFiles>;
type Placed<View> = View extends unknown
  ? Omit<View, "in"> & { readonly in: readonly ModViewPlacement[] }
  : never;
export type ModView = Placed<z.infer<typeof modView>>;
export type ModCommandContext = z.infer<typeof modCommandContext>;
export type ModCommand = {
  readonly id: string;
  readonly title: string;
  readonly context: readonly ModCommandContext[];
} & (
  | { readonly server: string; readonly tool: string }
  /** Runs the function of this id in the Mod's `main`. */
  | { readonly server?: undefined; readonly tool?: undefined }
);
export type ModMessagePart = z.infer<typeof modMessagePart>;
export type ModWatch = (typeof MOD_WATCHES)[number];
export type ModTheme = z.infer<typeof modTheme>;
export type DeclaredModSystemPrompt = z.infer<typeof modSystemPrompt>;
/** A system prompt with the words its file holds, or null where it keeps the Agent's own. */
export type ModSystemPrompt = Omit<DeclaredModSystemPrompt, "file"> & {
  readonly text: string | null;
};
export type { ModLocalization, ModLocalizations };

/** What Nodex uses of a `mod.json`. Parts it could not read are left out. */
export interface ModManifest {
  readonly version: typeof MOD_MANIFEST_VERSION;
  /** How Nodex names the Mod, when its package manifest has no display name of its own. */
  readonly displayName?: string;
  /** The Mod's colored logo, when its package manifest has no logo. */
  readonly icon?: string;
  /** A single-color SVG Nodex can tint to match its controls. */
  readonly glyph?: string;
  /** The Nodex tools its code may call. */
  readonly nodex?: readonly ModNodexToolName[];
  /** The module Nodex runs without a window. Commands, messages and watching need it. */
  readonly main?: string;
  readonly message?: ModMessagePart;
  readonly watch?: readonly ModWatch[];
  readonly views: readonly ModView[];
  readonly commands: readonly ModCommand[];
  readonly themes: readonly ModTheme[];
  readonly systemPrompts: readonly ModSystemPrompt[];
  readonly localizations?: ModLocalizations;
  /** Tools of commands Nodex skipped. They stay hidden from Agents like every command's tool. */
  readonly skippedCommandTools?: readonly { readonly server: string; readonly tool: string }[];
}

/** The `mod.json` alone. Its system prompts still name the files that hold their words. */
export interface DeclaredModManifest extends Omit<ModManifest, "systemPrompts"> {
  readonly systemPrompts: readonly DeclaredModSystemPrompt[];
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
      readonly manifest: DeclaredModManifest;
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
const MAIN_MISSING = 'This needs a "main" file with its function.';

/** What one entry of each list is called in a message to the Mod's author. */
const ENTRY_NAMES: Readonly<Record<ModContributionKind, string>> = {
  views: "view",
  commands: "command",
  themes: "theme",
  systemPrompts: "system prompt",
};

/** Reads a contribution list entry by entry. Of several entries with one id, the first counts. */
function readEntries<T extends { readonly id: string }>(
  manifest: Readonly<Record<string, unknown>>,
  kind: ModContributionKind,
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
  if (value.length > limit)
    report("skipped", kind, `Nodex reads the first ${limit} ${ENTRY_NAMES[kind]}s.`);
  const entries = new Map<string, T>();
  value.slice(0, limit).forEach((item: unknown, index) => {
    const field = `${kind}.${index}`;
    const entry = read(item, field);
    if (!entry) return;
    if (entries.has(entry.id))
      report("skipped", `${field}.id`, `Another ${ENTRY_NAMES[kind]} uses "${entry.id}".`);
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
    if (read === "sidebar" && !("ui" in view)) {
      report("skipped", `${field}.in.${index}`, "Only a ui view can open in the sidebar.");
      return [];
    }
    return read === undefined ? [] : [read];
  });
  if (placements.length > 0) return { ...view, in: placements };
  report("skipped", `${field}.in`, "Name at least one place where this Nodex can open the view.");
  return undefined;
}

function readNodexTools(value: unknown, report: Report): readonly ModNodexToolName[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    report("skipped", "nodex", "Expected a list.");
    return undefined;
  }
  const tools = new Set<ModNodexToolName>();
  value.forEach((name: unknown, index) => {
    const field = `nodex.${index}`;
    if (typeof name !== "string") report("skipped", field, "Name a Nodex tool.");
    else if (!isModNodexTool(name)) report("unknown", field, UNKNOWN_PART);
    else if (tools.has(name)) report("skipped", field, `"${name}" is already declared.`);
    else tools.add(name);
  });
  return tools.size > 0 ? [...tools] : undefined;
}

/** Every id a list declares, including entries Nodex left out. Those are reported once, there. */
const declaredIds = (value: unknown): ReadonlySet<unknown> =>
  new Set(Array.isArray(value) ? value.map((item) => (isRecord(item) ? item.id : undefined)) : []);

/** Reads each language, and each string in it, on its own. */
function readLocalizations(
  manifest: Readonly<Record<string, unknown>>,
  report: Report,
): ModLocalizations | undefined {
  const value = manifest.localizations;
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    report("skipped", "localizations", "Expected an object with a language tag for each key.");
    return undefined;
  }
  const localizations: Record<string, ModLocalization> = {};
  for (const [tag, strings] of Object.entries(value)) {
    const field = `localizations.${tag}`;
    if (readPart(modLanguageTag, tag, field, report) === undefined) continue;
    if (!isRecord(strings)) {
      report("skipped", field, "Expected an object.");
      continue;
    }
    const { displayName, description, ...rest } = strings;
    const localization: ModLocalization = {};
    if (displayName !== undefined)
      localization.displayName = readPart(title, displayName, `${field}.displayName`, report);
    if (description !== undefined)
      localization.description = readPart(
        modDescription,
        description,
        `${field}.description`,
        report,
      );
    for (const [key, titles] of Object.entries(rest)) {
      const kind = MOD_LOCALIZED_KINDS.find((candidate) => candidate === key);
      if (!kind) report("unknown", `${field}.${key}`, UNKNOWN_PART);
      else if (!isRecord(titles)) report("skipped", `${field}.${kind}`, "Expected an object.");
      else {
        const declared = declaredIds(manifest[kind]);
        const read: Record<string, string> = {};
        for (const [id, translated] of Object.entries(titles)) {
          const item = `${field}.${kind}.${id}`;
          if (!declared.has(id)) report("skipped", item, `No ${ENTRY_NAMES[kind]} uses "${id}".`);
          else {
            const text = readPart(title, translated, item, report);
            if (text !== undefined) read[id] = text;
          }
        }
        localization[kind] = read;
      }
    }
    localizations[tag] = localization;
  }
  return localizations;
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
  const glyph = readField(packagePath.regex(/\.svg$/i, "Use an SVG file."), "glyph");
  const nodex = readNodexTools(value.nodex, report);
  const main = readField(
    packagePath.regex(/\.[jt]s$/i, "Use a .ts or .js file without JSX."),
    "main",
  );
  /** A part whose functions live in `main` does nothing without it. */
  const readMainPart = <T>(schema: z.ZodType<T>, field: string) => {
    const part = readField(schema, field);
    if (part === undefined || main !== undefined) return part;
    report("skipped", field, MAIN_MISSING);
    return undefined;
  };
  const message = readMainPart(modMessagePart, "message");
  const watch = readMainPart(modWatch, "watch");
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
    (item, field) => {
      const command = readPart(modCommand, item, field, report);
      if (!command || command.server !== undefined || main !== undefined) return command;
      report("skipped", field, MAIN_MISSING);
      return undefined;
    },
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
  const systemPrompts = readEntries(
    value,
    "systemPrompts",
    16,
    (item, field) => readPart(modSystemPrompt, item, field, report),
    report,
  );
  const localizations = readLocalizations(value, report);
  for (const key of Object.keys(value))
    if (!MANIFEST_PARTS.has(key)) report("unknown", key, UNKNOWN_PART);
  return {
    status: "read",
    manifest: {
      version: MOD_MANIFEST_VERSION,
      ...(displayName === undefined ? {} : { displayName }),
      ...(icon === undefined ? {} : { icon }),
      ...(glyph === undefined ? {} : { glyph }),
      ...(nodex === undefined ? {} : { nodex }),
      ...(main === undefined ? {} : { main }),
      ...(message === undefined ? {} : { message }),
      ...(watch === undefined ? {} : { watch }),
      views,
      commands,
      themes,
      systemPrompts,
      ...(localizations === undefined ? {} : { localizations }),
      ...(skippedCommandTools.length ? { skippedCommandTools } : {}),
    },
    issues,
  };
}

const MANIFEST_PARTS: ReadonlySet<string> = new Set([
  "version",
  "displayName",
  "icon",
  "glyph",
  "nodex",
  "main",
  "message",
  "watch",
  "views",
  "commands",
  "themes",
  "systemPrompts",
  "localizations",
] satisfies readonly (keyof ModManifest)[]);

/** Tools Nodex calls for itself. Agents never see them. */
export function modHostOnlyTools(
  manifest: Pick<ModManifest, "commands" | "skippedCommandTools">,
): ReadonlySet<string> {
  return new Set(
    [...manifest.commands, ...(manifest.skippedCommandTools ?? [])].flatMap((command) =>
      command.server !== undefined ? [`${command.server}\u0000${command.tool}`] : [],
    ),
  );
}

export const isModHostOnlyTool = (
  manifest: Parameters<typeof modHostOnlyTools>[0] | null | undefined,
  server: string,
  tool: string,
) =>
  manifest !== null &&
  manifest !== undefined &&
  modHostOnlyTools(manifest).has(`${server}\u0000${tool}`);

/** Whether the Mod changes Nodex itself, as opposed to only giving Agents skills and tools. */
export const modExtendsNodex = (manifest: ModManifest | null | undefined) =>
  !!manifest &&
  (!!manifest.message ||
    !!manifest.watch ||
    MOD_LOCALIZED_KINDS.some((kind) => manifest[kind].length > 0));
