import { useIntl } from "@/lib/i18n";
import { SidePanelPlusIcon } from "@/components/shared/icons";
import { CodexSidebarActionButton } from "./codex-sidebar";

const CODEX_PROJECT_ADD_BUTTON_CLASS =
  "outline-hidden cursor-interaction relative isolate h-6 w-6 overflow-visible rounded-md !p-1 text-(--color-text-secondary-ghost) hover:text-(--color-text-secondary-ghost-hover)";

export function SidebarProjectAddButton({ onClick }: { onClick: () => void }) {
  const intl = useIntl();
  return (
    <CodexSidebarActionButton
      label={intl.formatMessage({
        id: "workbench.sidebarProjectAddButton.add",
        defaultMessage: "Add new project",
      })}
      className={CODEX_PROJECT_ADD_BUTTON_CLASS}
      onClick={onClick}
    >
      <SidePanelPlusIcon />
    </CodexSidebarActionButton>
  );
}
