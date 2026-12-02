import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ModView } from "../mods/manifest";
import type { PluginAppBinding, PluginAppPresentation } from "./app-binding";

export type PluginAppEntrypoint = {
  readonly id: string;
  readonly modViewIndex?: number;
  readonly modViewId?: string;
  readonly title: string;
  readonly resourceUri: string;
} & (
  | { readonly serverKey: string; readonly toolName: string }
  | { readonly serverKey: null; readonly toolName: null; readonly resourcePath: string }
) &
  (
    | { readonly kind: "global" | "thread" | "page" }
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
      serverKey,
      toolName: tool.name,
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

export const modViewEntryId = (view: ModView, kind: PluginAppBinding["kind"]) =>
  JSON.stringify(["resource" in view ? null : view.server, "mod", view.id, kind]);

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
    ...(extensions.length ? [{ kind: "file" as const, extensions }] : []),
  ];
}

/** Mod view ids are durable across a launch tool or resource path rename. */
export function deriveModAppEntrypoints(
  serverKey: string | null,
  tools: readonly Tool[],
  views: readonly ModView[],
  diagnose: (message: string) => void,
): PluginAppEntrypoint[] {
  return views.flatMap((view, modViewIndex): PluginAppEntrypoint[] => {
    const placements = modViewPlacements(view);
    const base = { title: view.title, modViewIndex, modViewId: view.id };
    if ("resource" in view) {
      if (serverKey !== null) return [];
      const resourcePath = view.resource;
      return placements.map((placement) => ({
        ...placement,
        ...base,
        id: modViewEntryId(view, placement.kind),
        serverKey: null,
        toolName: null,
        resourcePath,
        resourceUri: `ui://mod/${view.id}`,
      }));
    }
    if (serverKey === null || view.server !== serverKey) return [];
    const toolName = view.tool;
    const tool = tools.find(({ name }) => name === toolName);
    const resourceUri = tool && pluginAppResourceUri(tool);
    if (!resourceUri) {
      diagnose(`View "${view.id}" requires an MCP App resource on ${serverKey}/${toolName}.`);
      return [];
    }
    return placements.map((placement) => ({
      ...placement,
      ...base,
      id: modViewEntryId(view, placement.kind),
      serverKey,
      toolName,
      resourceUri,
    }));
  });
}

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
      compare(a.entry.serverKey ?? "", b.entry.serverKey ?? "") ||
      compare(a.entry.toolName ?? "", b.entry.toolName ?? ""),
  );
}

/** Each navigation entry stays selectable. File actions choose one matching viewer per plugin. */
export function selectPluginAppEntries(
  catalog: readonly PluginAppCatalogEntry[],
  target: { kind: "global" | "thread" | "page" } | { kind: "file"; name: string },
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

export interface ModPageContext {
  readonly id: string;
  readonly title: string;
  readonly markdown: string;
}

export type PluginAppLaunchInput = {
  readonly page?: ModPageContext;
  readonly file?: { readonly name: string; readonly resourceUri: string };
};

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
