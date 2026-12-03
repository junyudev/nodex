import { useId, useState, type KeyboardEvent } from "react";
import { ChevronDownIcon, PageIcon, SettingsImportIcon } from "@/components/shared/icons";
import {
  NodexDestinationPicker,
  NodexDestinationPickerOption,
  NodexDestinationPickerSection,
  NodexDestinationPickerStatus,
  useDestinationPickerLoading,
} from "@/components/ui/destination-picker";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { useIntl } from "@/lib/i18n";
import { useInteractivePageSearch } from "@/lib/interactive-page-search";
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

interface DestinationRow {
  readonly id: string;
  readonly choice: LibraryImportDestinationChoice;
  readonly label: string;
  readonly detail: string | null;
}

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
        <LibraryImportDestinationPicker
          onSelect={(choice) => {
            onChange(choice);
            setOpen(false);
          }}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

function LibraryImportDestinationPicker({
  onSelect,
}: {
  readonly onSelect: (choice: LibraryImportDestinationChoice) => void;
}) {
  const intl = useIntl();
  const listboxId = useId();
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const searching = query.trim().length > 0;
  const search = useInteractivePageSearch({ query, enabled: searching, limit: 20 });
  const loading = useDestinationPickerLoading(search.initialPending, searching);
  const rootRow: DestinationRow = {
    id: "library",
    choice: LIBRARY_ROOT_DESTINATION,
    label: presentSpaceTopLevel(intl),
    detail: intl.formatMessage({
      id: "libraryImport.destination.topLevel",
      defaultMessage: "Top level",
    }),
  };
  const pageRows: DestinationRow[] = searching
    ? search.rows.map((page) => ({
        id: `page:${page.pageId}`,
        choice: { destination: { kind: "page", pageId: page.pageId }, title: page.title },
        label:
          page.title.trim() ||
          intl.formatMessage({
            id: "libraryImport.destination.untitled",
            defaultMessage: "Untitled",
          }),
        detail: page.locationLabel || null,
      }))
    : [];
  const rows = searching ? pageRows : [rootRow];
  const focused = rows.find((row) => row.id === focusedId) ?? rows[0] ?? null;
  const optionId = (row: DestinationRow) =>
    `${listboxId}-${row.id.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
  const move = (direction: 1 | -1) => {
    if (rows.length === 0) return;
    const index = focused ? rows.indexOf(focused) : -1;
    setFocusedId(rows[(index + direction + rows.length) % rows.length]!.id);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && focused) {
      event.preventDefault();
      onSelect(focused.choice);
    }
  };
  return (
    <NodexDestinationPicker
      autoFocus
      ariaLabel={intl.formatMessage({
        id: "libraryImport.destination.label",
        defaultMessage: "Import into",
      })}
      placeholder={intl.formatMessage({
        id: "libraryImport.destination.placeholder",
        defaultMessage: "Search pages",
      })}
      query={query}
      inputId={inputId}
      listboxId={listboxId}
      activeDescendantId={focused ? optionId(focused) : undefined}
      busy={loading}
      onQueryChange={(next) => {
        setQuery(next);
        setFocusedId(null);
      }}
      onKeyDown={onKeyDown}
    >
      <NodexDestinationPickerSection
        label={
          searching
            ? intl.formatMessage({ id: "libraryImport.destination.pages", defaultMessage: "Pages" })
            : intl.formatMessage({ id: "libraryImport.destination.space", defaultMessage: "Space" })
        }
      >
        {rows.map((row) => (
          <NodexDestinationPickerOption
            key={row.id}
            id={optionId(row)}
            focused={row === focused}
            disabled={false}
            icon={
              row.choice.destination.kind === "library" ? (
                <SettingsImportIcon className="icon-xs" />
              ) : (
                <PageIcon className="icon-xs" />
              )
            }
            onFocus={() => setFocusedId(row.id)}
            onSelect={() => onSelect(row.choice)}
          >
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
            {row.detail ? (
              <span className="min-w-0 max-w-[45%] shrink truncate text-sm text-token-description-foreground">
                {row.detail}
              </span>
            ) : null}
          </NodexDestinationPickerOption>
        ))}
        {searching && !loading && rows.length === 0 ? (
          <NodexDestinationPickerStatus>
            {intl.formatMessage({
              id: "libraryImport.destination.noResults",
              defaultMessage: "No pages found",
            })}
          </NodexDestinationPickerStatus>
        ) : null}
        {loading ? (
          <NodexDestinationPickerStatus role="status">
            {intl.formatMessage({
              id: "libraryImport.destination.searching",
              defaultMessage: "Searching…",
            })}
          </NodexDestinationPickerStatus>
        ) : null}
      </NodexDestinationPickerSection>
    </NodexDestinationPicker>
  );
}
