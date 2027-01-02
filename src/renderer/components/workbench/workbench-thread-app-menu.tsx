import { useIntl } from "@/lib/i18n";
import {
  NodexDropdownItem,
  NodexDropdownSectionLabel,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import { localizePluginApp } from "../../../shared/mods/localize";
import { usePluginAppEntries } from "@/lib/plugin-app-adapter";
import { selectPluginAppEntries } from "../../../shared/agent-plugins/app-entrypoints";
import type { PluginAppBinding } from "../../../shared/agent-plugins/app-binding";

type PanelAppAnchor =
  | Pick<Extract<PluginAppBinding, { kind: "thread" }>, "kind" | "projectId" | "sessionId">
  | Pick<Extract<PluginAppBinding, { kind: "page" }>, "kind" | "projectId" | "pageId">;
type PanelAppBinding<Anchor extends PanelAppAnchor> = Anchor &
  Pick<PluginAppBinding, "pluginId" | "entryId" | "presentation">;

export function WorkbenchPanelAppMenu<Anchor extends PanelAppAnchor>({
  anchor,
  onOpen,
}: {
  readonly anchor: Anchor;
  readonly onOpen: (binding: PanelAppBinding<Anchor>) => void;
}) {
  const intl = useIntl();
  const entries = selectPluginAppEntries(usePluginAppEntries(anchor.projectId), {
    kind: anchor.kind,
  });
  if (!entries.length) return null;
  return (
    <>
      <NodexDropdownSeparator />
      <NodexDropdownSectionLabel>
        {intl.formatMessage({
          id: "workbench.workbenchThreadAppMenu.apps",
          defaultMessage: "Apps",
        })}
      </NodexDropdownSectionLabel>
      {entries.map(({ pluginId, entry, ...presentation }) => (
        <NodexDropdownItem
          key={JSON.stringify([pluginId, entry.id])}
          leftSlot={<PluginAppLogo presentation={presentation} className="icon-xs" />}
          onSelect={() =>
            onOpen({
              ...anchor,
              pluginId,
              entryId: entry.id,
              presentation,
            })
          }
        >
          {localizePluginApp(presentation, intl.locale).entryTitle}
        </NodexDropdownItem>
      ))}
    </>
  );
}

export function WorkbenchThreadAppMenu({
  projectId,
  sessionId,
  onOpen,
}: {
  readonly projectId: string | null;
  readonly sessionId: string;
  readonly onOpen: (binding: Extract<PluginAppBinding, { kind: "thread" }>) => void;
}) {
  return (
    <WorkbenchPanelAppMenu anchor={{ kind: "thread", projectId, sessionId }} onOpen={onOpen} />
  );
}
