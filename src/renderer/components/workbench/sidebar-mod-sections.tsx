import { useContext, useState } from "react";
import { PluginsIcon, ProjectActionsIcon } from "@/components/shared/icons";
import { EyeSlash16Glyph } from "@/components/shared/icons/outline-glyphs";
import { NodexDropdownItem, NodexDropdownMenu } from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { getIntl, useIntl } from "@/lib/i18n";
import type {
  SidebarCollapsibleSectionsState,
  SidebarModSectionId,
} from "@/lib/sidebar-section-prefs";
import { useHiddenSidebarModSections } from "@/lib/use-workbench-profile-preferences";
import { useSidebarModSections } from "@/lib/workbench-mod-rail";
import { CodexSidebarActionButton, CodexSidebarSection } from "./codex-sidebar";
import { CustomizeItemOpenerContext } from "./customize-item-opener-context";
import { PluginAppView } from "./workbench-lazy-surfaces";

type ModSection = ReturnType<typeof useSidebarModSections>[number];

/**
 * The sections Mods add to Home, above the person's own lists in both arrangements. A section runs
 * its Mod's code only while it is open.
 */
export function SidebarModSections({
  collapsedSections,
  onSetCollapsed,
}: {
  readonly collapsedSections: SidebarCollapsibleSectionsState;
  readonly onSetCollapsed: (sectionId: SidebarModSectionId, collapsed: boolean) => void;
}) {
  const sections = useSidebarModSections();
  const { isHidden, setHidden } = useHiddenSidebarModSections();
  const hide = (sectionId: SidebarModSectionId) => {
    setHidden(sectionId, true);
    toast.info(
      getIntl().formatMessage({
        id: "workbench.sidebarModSections.hidden",
        defaultMessage: "Section hidden. You can show it again on the Mod’s page.",
      }),
      {
        action: {
          label: getIntl().formatMessage({
            id: "workbench.sidebarModSections.undo",
            defaultMessage: "Undo",
          }),
          onClick: () => setHidden(sectionId, false),
        },
      },
    );
  };
  return sections
    .filter(({ id }) => !isHidden(id))
    .map((section) => (
      <ModSection
        key={section.id}
        section={section}
        collapsed={collapsedSections[section.id] ?? false}
        onCollapsedChange={(collapsed) => onSetCollapsed(section.id, collapsed)}
        onHide={() => hide(section.id)}
      />
    ));
}

function ModSection({
  section: { label, binding },
  collapsed,
  onCollapsedChange,
  onHide,
}: {
  readonly section: ModSection;
  readonly collapsed: boolean;
  readonly onCollapsedChange: (collapsed: boolean) => void;
  readonly onHide: () => void;
}) {
  const intl = useIntl();
  const openCustomizeItem = useContext(CustomizeItemOpenerContext);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const target = binding.presentation?.target;
  const openMod =
    openCustomizeItem && target
      ? () => openCustomizeItem({ kind: "plugin", target }, { mode: "durable" })
      : undefined;
  return (
    <CodexSidebarSection
      heading={label}
      collapsed={collapsed}
      onToggle={() => onCollapsedChange(!collapsed)}
      actions={
        <>
          <span ref={setActions} className="contents" />
          <NodexDropdownMenu
            align="end"
            contentWidth="xs"
            triggerButton={
              <CodexSidebarActionButton
                label={intl.formatMessage(
                  {
                    id: "workbench.sidebarModSections.actions",
                    defaultMessage: "Section actions for {section}",
                  },
                  { section: label },
                )}
              >
                <ProjectActionsIcon />
              </CodexSidebarActionButton>
            }
          >
            {openMod ? (
              <NodexDropdownItem leftSlot={<PluginsIcon className="icon-xs" />} onSelect={openMod}>
                {intl.formatMessage({
                  id: "workbench.sidebarModSections.openMod",
                  defaultMessage: "Open in Mods",
                })}
              </NodexDropdownItem>
            ) : null}
            <NodexDropdownItem leftSlot={<EyeSlash16Glyph className="icon-xs" />} onSelect={onHide}>
              {intl.formatMessage({
                id: "workbench.sidebarModSections.hide",
                defaultMessage: "Hide section",
              })}
            </NodexDropdownItem>
          </NodexDropdownMenu>
        </>
      }
    >
      <PluginAppView binding={binding} onOpenPlugins={openMod} actionsContainer={actions} />
    </CodexSidebarSection>
  );
}
