import { defineMessage, getIntl, type MessageDescriptor, useIntl } from "@/lib/i18n";
import { NodexLogoMarkIcon } from "@/components/shared/icons/app-icons";
import type { ComponentType } from "react";
import {
  BranchIcon,
  BuildingIcon,
  FolderIcon,
  LaptopIcon,
  LaptopSmallIcon,
  PersonCircleIcon,
  type IconGlyphProps,
} from "@/components/shared/icons/customize-action-icons";
import {
  BranchIcon20,
  BuildingIcon20,
  FolderIcon20,
  PersonCircleIcon20,
} from "@/components/shared/icons/plugin-detail-icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { PluginRow } from "../plugin-management";
import { modGitSourceLabel } from "../model/mod-git-source";

type PluginOrigin =
  | "workspace"
  | "user-cloud"
  | "local"
  | "git-marketplace"
  | "folder-marketplace"
  | "mod-folder"
  | "mod-git"
  | "mod-develop"
  | "mod-bundled";

/** The Nodex mark drawn as a line icon, so it sits with the other origin badges. */
function NodexOriginIcon({ className }: IconGlyphProps) {
  return <NodexLogoMarkIcon className={className} monochrome ariaHidden />;
}

/** Where a plugin comes from, when that is worth a badge: official plugins have none. */
export function pluginOrigin(row: PluginRow): PluginOrigin | null {
  const { marketplace, summary } = row;
  if (row.origin) return `mod-${row.origin.kind}`;
  if (marketplace.name.startsWith("workspace-")) return "workspace";
  if (marketplace.name === "created-by-me-remote") return "user-cloud";
  if (summary.source.type === "remote") return row.isPersonal ? "user-cloud" : null;
  if (row.isPersonal) return "local";
  if (row.isOfficial || marketplace.path === null) return null;
  return summary.source.type === "git" ? "git-marketplace" : "folder-marketplace";
}

const ORIGIN_PRESENTATION: Record<
  PluginOrigin,
  {
    readonly label: MessageDescriptor | string;
    readonly icons: Record<"default" | "large", ComponentType<IconGlyphProps>>;
    readonly tooltip: (marketplaceName: string) => string;
    readonly showsPath: boolean;
  }
> = {
  workspace: {
    label: defineMessage({
      id: "plugins.pluginOriginBadge.workspace",
      defaultMessage: "Workspace plugin",
    }),
    icons: { default: BuildingIcon, large: BuildingIcon20 },
    tooltip: () =>
      getIntl().formatMessage({
        id: "plugins.pluginOriginBadge.workspaceDescription",
        defaultMessage: "From your workspace",
      }),
    showsPath: false,
  },
  "user-cloud": {
    label: defineMessage({
      id: "plugins.pluginOriginBadge.cloud",
      defaultMessage: "Your cloud plugin",
    }),
    icons: { default: PersonCircleIcon, large: PersonCircleIcon20 },
    tooltip: () =>
      getIntl().formatMessage({
        id: "plugins.pluginOriginBadge.cloudDescription",
        defaultMessage: "Created by you in the cloud",
      }),
    showsPath: false,
  },
  local: {
    label: defineMessage({ id: "plugins.pluginOriginBadge.local", defaultMessage: "Local plugin" }),
    icons: { default: LaptopSmallIcon, large: LaptopIcon },
    tooltip: () =>
      getIntl().formatMessage({
        id: "plugins.pluginOriginBadge.localDescription",
        defaultMessage: "From your personal marketplace on this machine",
      }),
    showsPath: true,
  },
  "git-marketplace": {
    label: defineMessage({
      id: "plugins.pluginOriginBadge.git",
      defaultMessage: "Git marketplace plugin",
    }),
    icons: { default: BranchIcon, large: BranchIcon20 },
    tooltip: (name) =>
      getIntl().formatMessage(
        {
          id: "plugins.pluginOriginBadge.gitDescription",
          defaultMessage: "From the {name} Git marketplace",
        },
        { name },
      ),
    showsPath: false,
  },
  "folder-marketplace": {
    label: defineMessage({
      id: "plugins.pluginOriginBadge.folder",
      defaultMessage: "Folder marketplace Mod",
    }),
    icons: { default: FolderIcon, large: FolderIcon20 },
    tooltip: (name) =>
      getIntl().formatMessage(
        { id: "plugins.pluginOriginBadge.folderDescription", defaultMessage: "From {name}" },
        { name },
      ),
    showsPath: true,
  },
  "mod-folder": {
    label: defineMessage({ id: "mods.origin.folder", defaultMessage: "Mod from a folder" }),
    icons: { default: FolderIcon, large: FolderIcon20 },
    tooltip: () =>
      getIntl().formatMessage({
        id: "mods.origin.folderDescription",
        defaultMessage: "Installed from a folder",
      }),
    showsPath: true,
  },
  "mod-git": {
    label: defineMessage({ id: "mods.origin.git", defaultMessage: "Mod from a repository" }),
    icons: { default: BranchIcon, large: BranchIcon20 },
    tooltip: () =>
      getIntl().formatMessage({
        id: "mods.origin.gitDescription",
        defaultMessage: "Installed from a repository",
      }),
    showsPath: true,
  },
  "mod-bundled": {
    label: defineMessage({ id: "mods.origin.bundled", defaultMessage: "Ships with Nodex" }),
    icons: { default: NodexOriginIcon, large: NodexOriginIcon },
    tooltip: () =>
      getIntl().formatMessage({
        id: "mods.origin.bundledDescription",
        defaultMessage: "Part of Nodex and updated with it",
      }),
    showsPath: false,
  },
  "mod-develop": {
    label: defineMessage({ id: "mods.origin.develop", defaultMessage: "Developing Mod" }),
    icons: { default: LaptopSmallIcon, large: LaptopIcon },
    tooltip: () =>
      getIntl().formatMessage({
        id: "mods.origin.developDescription",
        defaultMessage: "Developing: read in place from its folder",
      }),
    showsPath: true,
  },
};

/** The path or repository an origin tooltip shows beneath its description. */
function originPath(row: PluginRow): string | null {
  if (row.origin?.kind === "git") return modGitSourceLabel(row.origin);
  if (row.origin?.kind === "bundled") return null;
  if (row.origin) return row.origin.path;
  return row.marketplace.path;
}

/** The small origin icon after a plugin's name, explained by its tooltip. */
export function PluginOriginBadge({
  row,
  size = "default",
}: {
  readonly row: PluginRow;
  readonly size?: "default" | "large";
}) {
  const intl = useIntl();
  const origin = pluginOrigin(row);
  if (origin == null) return null;
  const presentation = ORIGIN_PRESENTATION[origin];
  const { label } = presentation;
  const Icon = presentation.icons[size];
  const tooltip = presentation.tooltip(row.marketplace.displayName ?? row.marketplace.name);
  return (
    <NodexTooltip
      side="top"
      tooltipContent={
        presentation.showsPath && originPath(row) != null ? (
          <div className="flex flex-col gap-1">
            {tooltip}
            <span className="opacity-70">{originPath(row)}</span>
          </div>
        ) : (
          tooltip
        )
      }
    >
      <button type="button" onClick={(event) => event.stopPropagation()}>
        <span role="img" aria-label={typeof label === "string" ? label : intl.formatMessage(label)}>
          <Icon className="text-(--color-text-secondary)" />
        </span>
      </button>
    </NodexTooltip>
  );
}
