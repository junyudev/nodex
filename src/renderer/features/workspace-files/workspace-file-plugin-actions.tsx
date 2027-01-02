import { useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { NodexButton } from "@/components/ui/button";
import { localizePluginApp } from "../../../shared/mods/localize";
import { pluginAppCatalogOptions } from "@/lib/plugin-app-adapter";
import {
  pluginAppFileName,
  selectPluginAppEntries,
} from "../../../shared/agent-plugins/app-entrypoints";
import type { PluginAppBinding } from "../../../shared/agent-plugins/app-binding";

export function WorkspaceFilePluginActions({
  projectId,
  path,
  hostId,
  onOpen,
}: {
  readonly projectId: string;
  readonly path: string;
  readonly hostId: string;
  readonly onOpen: (binding: Extract<PluginAppBinding, { kind: "file" }>, title: string) => void;
}) {
  const intl = useIntl();
  const catalog = useQuery(pluginAppCatalogOptions(projectId));
  const name = pluginAppFileName(path);
  const choices = selectPluginAppEntries(catalog.data ?? [], { kind: "file", name });
  return choices.map(({ pluginId, entry, ...presentation }) => (
    <NodexButton
      key={pluginId}
      variant="ghostSecondary"
      size="sm"
      onClick={() =>
        onOpen(
          {
            kind: "file",
            projectId,
            pluginId,
            entryId: entry.id,
            file: { hostId, path },
            presentation,
          },
          name,
        )
      }
    >
      {intl.formatMessage({
        id: "workspaceFiles.workspaceFilePluginActions.openWith",
        defaultMessage: "Open with",
      })}{" "}
      {localizePluginApp(presentation, intl.locale).pluginName}
    </NodexButton>
  ));
}
