import { useState } from "react";
import { PagePicker } from "@/components/library/page-picker";
import { ChevronDownIcon, PageIcon, SettingsImportIcon } from "@/components/shared/icons";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { useIntl } from "@/lib/i18n";
import { presentSpaceTopLevel } from "@/lib/resource-location-presentation";
import type { LibraryImportDestination } from "../../../shared/library-import";

/** Where an import's root Page goes, with the title of a chosen Page for its label. */
export interface LibraryImportDestinationChoice {
  readonly destination: LibraryImportDestination;
  readonly title: string | null;
}

export const LIBRARY_ROOT_DESTINATION: LibraryImportDestinationChoice = {
  destination: { kind: "library" },
  title: null,
};

/** The footer control that says, and changes, where an import lands. */
export function LibraryImportDestinationButton({
  value,
  onChange,
  disabled = false,
}: {
  readonly value: LibraryImportDestinationChoice;
  readonly onChange: (value: LibraryImportDestinationChoice) => void;
  readonly disabled?: boolean;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const select = (choice: LibraryImportDestinationChoice) => {
    onChange(choice);
    setOpen(false);
  };
  const label =
    value.destination.kind === "library"
      ? presentSpaceTopLevel(intl)
      : value.title?.trim() ||
        intl.formatMessage({
          id: "libraryImport.destination.untitled",
          defaultMessage: "Untitled",
        });
  return (
    <NodexPopover open={open} onOpenChange={setOpen}>
      <NodexPopoverTrigger disabled={disabled}>
        <button
          type="button"
          aria-label={intl.formatMessage(
            { id: "libraryImport.destination.trigger", defaultMessage: "Import into {label}" },
            { label },
          )}
          className="-ml-2 flex h-7 min-w-0 max-w-56 cursor-interaction items-center gap-1.5 rounded-lg px-2 text-sm text-token-text-secondary hover:bg-token-list-hover-background hover:text-token-text-primary disabled:opacity-40"
        >
          <span className="shrink-0 text-token-description-foreground">
            {intl.formatMessage({ id: "libraryImport.destination.into", defaultMessage: "Into" })}
          </span>
          {value.destination.kind === "page" ? <PageIcon className="icon-2xs shrink-0" /> : null}
          <span className="min-w-0 truncate text-token-text-primary">{label}</span>
          <ChevronDownIcon className="icon-2xs shrink-0 text-token-description-foreground" />
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent side="top" align="start" className="p-0">
        <PagePicker
          ariaLabel={intl.formatMessage({
            id: "libraryImport.destination.label",
            defaultMessage: "Import into",
          })}
          alternative={{
            section: intl.formatMessage({
              id: "libraryImport.destination.space",
              defaultMessage: "Space",
            }),
            label: presentSpaceTopLevel(intl),
            detail: intl.formatMessage({
              id: "libraryImport.destination.topLevel",
              defaultMessage: "Top level",
            }),
            icon: <SettingsImportIcon className="icon-xs" />,
            onSelect: () => select(LIBRARY_ROOT_DESTINATION),
          }}
          onSelect={({ pageId, title }) => select({ destination: { kind: "page", pageId }, title })}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}
