import type { PluginRouteTarget } from "../codex-plugin-management";
import type { ModLocalizations } from "../mods/mod-localizations";
import type { WorkspaceFileRequest } from "../types";

// Where an open Mod or plugin view is bound. The Workbench Scene restores these before Main opens
// its first window, so this module stays free of the entry point derivation in app-entrypoints.

export interface PluginAppPresentation {
  readonly pluginName: string;
  readonly entryTitle: string;
  readonly modViewId?: string;
  readonly localizations?: ModLocalizations;
  readonly glyphUrl?: string | null;
  readonly logoUrl?: string | null;
  readonly logoDarkUrl?: string | null;
  readonly composerIconUrl?: string | null;
  readonly target?: PluginRouteTarget;
}

export type PluginAppBinding = {
  readonly pluginId: string;
  readonly entryId: string;
  readonly presentation?: PluginAppPresentation;
} & (
  | { readonly kind: "global"; readonly projectId: string | null }
  | { readonly kind: "page"; readonly projectId: string | null; readonly pageId: string }
  | { readonly kind: "thread"; readonly projectId: string | null; readonly sessionId: string }
  | {
      readonly kind: "file";
      readonly projectId: string;
      readonly file: WorkspaceFileRequest & { readonly hostId: string };
    }
);

export const pluginAppBindingKey = (binding: PluginAppBinding) =>
  JSON.stringify([
    binding.kind,
    binding.projectId,
    binding.pluginId,
    binding.entryId,
    binding.kind === "thread" ? binding.sessionId : binding.kind === "page" ? binding.pageId : null,
    binding.kind === "file" ? [binding.file.hostId, binding.file.path] : null,
  ]);
