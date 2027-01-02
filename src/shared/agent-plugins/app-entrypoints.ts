import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ModView } from "../mods/manifest";
import type { ModUiSurface } from "../mods/ui/protocol";
import type { PluginAppBinding, PluginAppPresentation } from "./app-binding";
import type { PluginAppLaunchInput } from "./launch-input";

/** What an entry is drawn from: an MCP tool's resource, a page in the package, or a component. */
export type PluginAppSource =
  | { readonly kind: "tool"; readonly serverKey: string; readonly toolName: string }
  | { readonly kind: "resource"; readonly path: string }
  | { readonly kind: "ui"; readonly path: string; readonly serverKey: string | null };

export type PluginAppEntrypoint = {
  readonly id: string;
  readonly modViewIndex?: number;
  readonly modViewId?: string;
  readonly title: string;
  readonly source: PluginAppSource;
  readonly resourceUri: string;
} & (
  | { readonly kind: "global" | "thread" | "page" | "sidebar" }
  | { readonly kind: "file"; readonly extensions: readonly string[] }
);

export interface PluginAppCatalogEntry extends PluginAppPresentation {
  readonly pluginId: string;
  readonly entry: PluginAppEntrypoint;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function pluginAppResourceUri(tool: Tool): string | undefined {
  const uri = record(tool._meta?.ui)?.resourceUri ?? tool._meta?.["ui/resourceUri"];
  return typeof uri === "string" && /^ui:\/\/[^\s]+$/u.test(uri) ? uri : undefined;
}

export function derivePluginAppEntrypoints(
  serverKey: string,
  tools: readonly Tool[],
): PluginAppEntrypoint[] {
  return tools.flatMap((tool): PluginAppEntrypoint[] => {
    const resourceUri = pluginAppResourceUri(tool);
    const entrypoints = record(tool._meta?.["openai/ui"])?.entrypoints;
    if (!resourceUri || !Array.isArray(entrypoints)) return [];
    const base = {
      source: { kind: "tool" as const, serverKey, toolName: tool.name },
      title: tool.title || tool.annotations?.title || tool.name,
      resourceUri,
    };

    const extensions = entrypoints.flatMap((value: unknown): string[] => {
      const entry = record(value);
      if (entry?.type !== "file" || !Array.isArray(entry.extensions) || !entry.extensions.length)
        return [];
      const declared: unknown[] = entry.extensions;
      if (
        !declared.every(
          (ext): ext is string => typeof ext === "string" && /^\.[^\s,/\\*]+$/u.test(ext),
        )
      )
        return [];
      return declared.map((ext) => ext.toLowerCase());
    });
    return [
      ...(["global", "thread"] as const)
        .filter((kind) => entrypoints.some((value: unknown) => record(value)?.type === kind))
        .map((kind) => ({ ...base, id: JSON.stringify([serverKey, tool.name, kind]), kind })),
      ...(extensions.length
        ? [
            {
              ...base,
              id: JSON.stringify([serverKey, tool.name, "file"]),
              kind: "file" as const,
              extensions: [...new Set(extensions)].sort(),
            },
          ]
        : []),
    ];
  });
}

const SURFACE_BY_KIND: Readonly<Record<PluginAppBinding["kind"], ModUiSurface>> = {
  global: "rail",
  thread: "chat",
  page: "page",
  file: "file",
  sidebar: "sidebar",
};
/** What a native view calls the place it is open in. */
export const modUiSurfaceOf = (kind: PluginAppBinding["kind"]) => SURFACE_BY_KIND[kind];

export const modViewEntryId = (view: ModView, kind: PluginAppBinding["kind"]) =>
  JSON.stringify(["tool" in view ? view.server : null, "mod", view.id, kind]);

export function modViewPlacements(view: ModView) {
  const extensions = [
    ...new Set(
      view.in.flatMap((placement) =>
        typeof placement === "string" ? [] : placement.files.map((ext) => ext.toLowerCase()),
      ),
    ),
  ].sort();
  return [
    ...(view.in.includes("rail") ? [{ kind: "global" as const }] : []),
    ...(view.in.includes("chat") ? [{ kind: "thread" as const }] : []),
    ...(view.in.includes("page") ? [{ kind: "page" as const }] : []),
    ...(view.in.includes("sidebar") ? [{ kind: "sidebar" as const }] : []),
    ...(extensions.length ? [{ kind: "file" as const, extensions }] : []),
  ];
}

const modEntries = (
  view: ModView,
  modViewIndex: number,
  source: PluginAppSource,
  resourceUri = `ui://mod/${view.id}`,
): PluginAppEntrypoint[] =>
  modViewPlacements(view).map((placement) => ({
    ...placement,
    title: view.title,
    modViewIndex,
    modViewId: view.id,
    id: modViewEntryId(view, placement.kind),
    source,
    resourceUri,
  }));

/** The views a Mod's package holds in full. Listing them starts no server. */
export const packagedModEntrypoints = (views: readonly ModView[]): PluginAppEntrypoint[] =>
  views.flatMap((view, index) => {
    if ("ui" in view)
      return modEntries(view, index, {
        kind: "ui",
        path: view.ui,
        serverKey: view.server ?? null,
      });
    return "resource" in view
      ? modEntries(view, index, { kind: "resource", path: view.resource })
      : [];
  });

/** The views one server draws. Their ids are durable across a launch tool rename. */
export function serverModEntrypoints(
  serverKey: string,
  tools: readonly Tool[],
  views: readonly ModView[],
  diagnose: (message: string) => void,
): PluginAppEntrypoint[] {
  return views.flatMap((view, index) => {
    if (!("tool" in view) || view.server !== serverKey) return [];
    const toolName = view.tool;
    const tool = tools.find(({ name }) => name === toolName);
    const resourceUri = tool && pluginAppResourceUri(tool);
    if (!resourceUri) {
      diagnose(`View "${view.id}" requires an MCP App resource on ${serverKey}/${toolName}.`);
      return [];
    }
    return modEntries(view, index, { kind: "tool", serverKey, toolName }, resourceUri);
  });
}

const sourceOrder = ({ source }: PluginAppEntrypoint) =>
  source.kind === "tool" ? JSON.stringify([source.serverKey, source.toolName]) : source.path;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortPluginAppEntries(
  catalog: readonly PluginAppCatalogEntry[],
  kind?: PluginAppEntrypoint["kind"],
) {
  return [...catalog].sort(
    (a, b) =>
      a.pluginName.localeCompare(b.pluginName) ||
      compare(a.pluginId, b.pluginId) ||
      (a.entry.modViewIndex ?? Number.MAX_SAFE_INTEGER) -
        (b.entry.modViewIndex ?? Number.MAX_SAFE_INTEGER) ||
      (kind !== "file" ? a.entry.title.localeCompare(b.entry.title) : 0) ||
      compare(sourceOrder(a.entry), sourceOrder(b.entry)),
  );
}

/** Each navigation entry stays selectable. File actions choose one matching viewer per plugin. */
export function selectPluginAppEntries(
  catalog: readonly PluginAppCatalogEntry[],
  target: { kind: "global" | "thread" | "page" | "sidebar" } | { kind: "file"; name: string },
) {
  const matching = catalog.filter(({ entry }) =>
    target.kind === "file" ? pluginAppMatchesFile(entry, target.name) : entry.kind === target.kind,
  );
  const sorted = sortPluginAppEntries(matching, target.kind);
  if (target.kind !== "file") return sorted;
  const seen = new Set<string>();
  return sorted.filter(({ pluginId }) => {
    if (seen.has(pluginId)) return false;
    seen.add(pluginId);
    return true;
  });
}

export function pluginAppMatchesFile(entry: PluginAppEntrypoint, name: string) {
  return entry.kind === "file" && entry.extensions.some((ext) => name.toLowerCase().endsWith(ext));
}

export function pluginAppFileName(path: string) {
  return path.split(/[\\/]/u).at(-1) ?? "";
}

export function pluginAppLaunchInput(
  binding: PluginAppBinding,
  opaqueId: string,
): PluginAppLaunchInput {
  return binding.kind !== "file"
    ? {}
    : {
        file: {
          name: pluginAppFileName(binding.file.path),
          resourceUri: `host-resource://${opaqueId}`,
        },
      };
}
