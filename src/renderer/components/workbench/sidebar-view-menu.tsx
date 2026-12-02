import { useState } from "react";
import { FilterIcon, SidebarViewOptionsIcon } from "@/components/shared/icons";
import { NodexCoachmark } from "@/components/ui/coachmark";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownRadioGroup,
  NodexDropdownRadioItem,
  NodexDropdownSectionLabel,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexDropdownSummarySubmenuItem,
} from "@/components/ui/dropdown";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { AttentionViewTip } from "@/features/tips/attention-view-tip";
import { defineMessages, useIntl, type MessageDescriptor } from "@/lib/i18n";
import {
  normalizeSidebarChatPreviewLines,
  normalizeSidebarProjectsPerRow,
  SIDEBAR_CHAT_PREVIEW_LINE_OPTIONS,
  SIDEBAR_PROJECTS_PER_ROW_OPTIONS,
  SIDEBAR_OPTIONAL_SHELVES,
  type SidebarChatPreviewLines,
  type SidebarOptionalShelf,
  type SidebarProjectsPerRow,
  type SidebarOrganize,
} from "@/lib/sidebar-chat-lifecycle";
import { cn } from "@/lib/utils";
import { CodexSidebarActionButton } from "./codex-sidebar";
import { SIDEBAR_HEADER_TOOL_BUTTON_CLASS } from "./sidebar-new-chat-controls";

/**
 * Turns Attention view on and off; off, chats sit under their Projects. The button stays lit while
 * the view is on. Until the person has met the view, its tip points at the button when the view
 * would help, in place of the button's tooltip.
 */
export function SidebarAttentionViewToggle({
  organize,
  shortcutLabel,
  tip,
  onOrganizeChange,
}: {
  organize: SidebarOrganize;
  shortcutLabel?: string;
  tip: AttentionViewTip | null;
  onOrganizeChange: (organize: SidebarOrganize) => void;
}) {
  const intl = useIntl();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const on = organize === "attention";
  const label = intl.formatMessage({
    id: "workbench.sidebarViewMenu.attentionView",
    defaultMessage: "Attention view",
  });
  return (
    <>
      <NodexTooltip
        delayOpen
        disabled={tip !== null}
        tooltipContent={label}
        shortcutLabel={shortcutLabel}
        side="bottom"
      >
        <button
          ref={setButton}
          type="button"
          className={cn(
            SIDEBAR_HEADER_TOOL_BUTTON_CLASS,
            on &&
              "bg-token-charts-blue/10 text-token-charts-blue hover:bg-token-charts-blue/15 hover:text-token-charts-blue",
          )}
          aria-label={label}
          aria-pressed={on}
          data-app-action-sidebar-organize={organize}
          onClick={() => onOrganizeChange(on ? "project" : "attention")}
        >
          <FilterIcon className="icon-xs" />
        </button>
      </NodexTooltip>
      <NodexCoachmark
        anchor={button}
        open={tip !== null}
        title={label}
        shortcutLabel={shortcutLabel}
        description={intl.formatMessage({
          id: "tips.attentionView",
          defaultMessage: "Gathers the chats waiting on you from every project into one list.",
        })}
        dismissLabel={intl.formatMessage({ id: "tips.dismiss", defaultMessage: "Dismiss tip" })}
        onDismiss={() => tip?.dismiss()}
        // It reaches out over the window rather than across the rows it is about.
        placement="bottom-start"
      />
    </>
  );
}

const OPTIONAL_SHELF_LABELS: Readonly<Record<SidebarOptionalShelf, MessageDescriptor>> =
  defineMessages({
    pinned: { id: "workbench.sidebarViewMenu.pinned", defaultMessage: "Pinned" },
    working: { id: "workbench.sidebarViewMenu.working", defaultMessage: "Working" },
    snoozed: { id: "workbench.sidebarViewMenu.snoozed", defaultMessage: "Snoozed" },
    projects: { id: "workbench.sidebarViewMenu.projects", defaultMessage: "Projects" },
    settled: { id: "workbench.sidebarViewMenu.settled", defaultMessage: "Settled" },
  });

const PREVIEW_LINE_LABELS: Readonly<Record<SidebarChatPreviewLines, MessageDescriptor>> =
  defineMessages({
    2: { id: "workbench.sidebarViewMenu.previewTwoLines", defaultMessage: "Two lines" },
    1: { id: "workbench.sidebarViewMenu.previewOneLine", defaultMessage: "One line" },
    0: { id: "workbench.sidebarViewMenu.previewOff", defaultMessage: "Off" },
  });

const PROJECTS_PER_ROW_LABELS: Readonly<Record<SidebarProjectsPerRow, MessageDescriptor>> =
  defineMessages({
    1: { id: "workbench.sidebarViewMenu.projectsPerRowOne", defaultMessage: "One" },
    2: { id: "workbench.sidebarViewMenu.projectsPerRowTwo", defaultMessage: "Two" },
    3: { id: "workbench.sidebarViewMenu.projectsPerRowThree", defaultMessage: "Three" },
  });

const SUBMENU_CLASS = "min-w-[180px]";

/**
 * Adjusts what Attention view shows: which lists beside `Active` and how much each row says. It
 * stays beside the arrangement's first heading, in reach without pointing at it. Which places the
 * lists cover belongs to the Projects list.
 */
export function SidebarLaneViewMenu({
  hiddenShelves,
  onHiddenShelvesChange,
  previewLines,
  onPreviewLinesChange,
  projectsPerRow,
  onProjectsPerRowChange,
}: {
  hiddenShelves: readonly SidebarOptionalShelf[];
  onHiddenShelvesChange: (shelves: readonly SidebarOptionalShelf[]) => void;
  previewLines: SidebarChatPreviewLines;
  onPreviewLinesChange: (lines: SidebarChatPreviewLines) => void;
  projectsPerRow: SidebarProjectsPerRow;
  onProjectsPerRowChange: (projectsPerRow: SidebarProjectsPerRow) => void;
}) {
  const intl = useIntl();
  const toggleShelf = (shelf: SidebarOptionalShelf) =>
    onHiddenShelvesChange(
      hiddenShelves.includes(shelf)
        ? hiddenShelves.filter((hidden) => hidden !== shelf)
        : [...hiddenShelves, shelf],
    );
  return (
    <NodexDropdownMenu
      align="end"
      contentWidth="menuBounded"
      triggerButton={
        <CodexSidebarActionButton
          label={intl.formatMessage({
            id: "workbench.sidebarViewMenu.label",
            defaultMessage: "View options",
          })}
          data-app-action-sidebar-view-options=""
        >
          <SidebarViewOptionsIcon />
        </CodexSidebarActionButton>
      }
    >
      <NodexDropdownSectionLabel>
        {intl.formatMessage({ id: "workbench.sidebarViewMenu.show", defaultMessage: "Show" })}
      </NodexDropdownSectionLabel>
      {SIDEBAR_OPTIONAL_SHELVES.map((shelf) => {
        const shown = !hiddenShelves.includes(shelf);
        return (
          <NodexDropdownItem
            key={shelf}
            role="menuitemcheckbox"
            aria-checked={shown}
            closeOnClick={false}
            rightSlot={shown ? <NodexDropdownSelectedIcon /> : null}
            data-app-action-sidebar-show-shelf={shelf}
            onSelect={() => toggleShelf(shelf)}
          >
            {intl.formatMessage(OPTIONAL_SHELF_LABELS[shelf])}
          </NodexDropdownItem>
        );
      })}
      <NodexDropdownSeparator />
      <NodexDropdownSummarySubmenuItem
        label={intl.formatMessage({
          id: "workbench.sidebarViewMenu.previews",
          defaultMessage: "Previews",
        })}
        value={intl.formatMessage(PREVIEW_LINE_LABELS[previewLines])}
        contentClassName={SUBMENU_CLASS}
      >
        <NodexDropdownRadioGroup
          value={String(previewLines)}
          onValueChange={(value) =>
            onPreviewLinesChange(normalizeSidebarChatPreviewLines(Number(value)))
          }
        >
          {SIDEBAR_CHAT_PREVIEW_LINE_OPTIONS.map((lines) => (
            <NodexDropdownRadioItem
              key={lines}
              value={String(lines)}
              data-app-action-sidebar-preview-lines={lines}
            >
              {intl.formatMessage(PREVIEW_LINE_LABELS[lines])}
            </NodexDropdownRadioItem>
          ))}
        </NodexDropdownRadioGroup>
      </NodexDropdownSummarySubmenuItem>
      <NodexDropdownSummarySubmenuItem
        label={intl.formatMessage({
          id: "workbench.sidebarViewMenu.projectsPerRow",
          defaultMessage: "Projects per row",
        })}
        value={intl.formatMessage(PROJECTS_PER_ROW_LABELS[projectsPerRow])}
        contentClassName={SUBMENU_CLASS}
      >
        <NodexDropdownRadioGroup
          value={String(projectsPerRow)}
          onValueChange={(value) =>
            onProjectsPerRowChange(normalizeSidebarProjectsPerRow(Number(value)))
          }
        >
          {SIDEBAR_PROJECTS_PER_ROW_OPTIONS.map((count) => (
            <NodexDropdownRadioItem
              key={count}
              value={String(count)}
              data-app-action-sidebar-projects-per-row={count}
            >
              {intl.formatMessage(PROJECTS_PER_ROW_LABELS[count])}
            </NodexDropdownRadioItem>
          ))}
        </NodexDropdownRadioGroup>
      </NodexDropdownSummarySubmenuItem>
      {hiddenShelves.length > 0 ? (
        <NodexDropdownItem
          data-app-action-sidebar-view-reset=""
          onSelect={() => onHiddenShelvesChange([])}
        >
          {intl.formatMessage({
            id: "workbench.sidebarViewMenu.reset",
            defaultMessage: "Show everything",
          })}
        </NodexDropdownItem>
      ) : null}
    </NodexDropdownMenu>
  );
}
