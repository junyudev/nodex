import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { PageIcon, PlusIcon } from "@/components/shared/icons";
import {
  NodexDestinationPicker,
  NodexDestinationPickerOption,
  NodexDestinationPickerSection,
  NodexDestinationPickerStatus,
  useDestinationPickerLoading,
} from "@/components/ui/destination-picker";
import { useIntl } from "@/lib/i18n";
import { useInteractivePageSearch } from "@/lib/interactive-page-search";

/** A destination that is not a Page, offered until the person searches for one. */
export interface PagePickerAlternative {
  readonly section: string;
  readonly label: string;
  readonly detail: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

/** Lets the person choose a Page that does not exist yet, named by what they typed. */
export interface PagePickerCreation {
  /** The name before the person types one. */
  readonly title: string;
  /** Where the new Page goes. */
  readonly location: string;
  readonly onSelect: (title: string) => void;
}

interface PickerRow {
  readonly id: string;
  readonly label: string;
  readonly detail: string | null;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

/** Finds one Page by name. Without an alternative to offer, it starts from the Pages themselves. */
export function PagePicker({
  ariaLabel,
  alternative,
  creation,
  className,
  onSelect,
}: {
  readonly ariaLabel: string;
  readonly alternative?: PagePickerAlternative;
  readonly creation?: PagePickerCreation;
  readonly className?: string;
  readonly onSelect: (page: { readonly pageId: string; readonly title: string }) => void;
}) {
  const intl = useIntl();
  const listboxId = useId();
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const typed = query.trim();
  const showsPages = !alternative || typed.length > 0;
  const search = useInteractivePageSearch({ query, enabled: showsPages, limit: 20 });
  const loading = useDestinationPickerLoading(search.initialPending, showsPages);
  const pages = search.rows.map((page): PickerRow => ({
    id: `page:${page.pageId}`,
    label:
      page.title.trim() ||
      intl.formatMessage({ id: "components.pagePicker.untitled", defaultMessage: "Untitled" }),
    detail: page.locationLabel || null,
    icon: <PageIcon className="icon-xs" />,
    onSelect: () => onSelect({ pageId: page.pageId, title: page.title }),
  }));
  const newTitle = typed || creation?.title;
  const newPage: readonly PickerRow[] =
    creation && newTitle
      ? [
          {
            id: "create",
            label: intl.formatMessage(
              { id: "components.pagePicker.create", defaultMessage: "New page “{title}”" },
              { title: newTitle },
            ),
            detail: creation.location,
            icon: <PlusIcon className="icon-xs" />,
            onSelect: () => creation.onSelect(newTitle),
          },
        ]
      : [];
  // A search looks for a Page that exists, so its matches come before making a new one.
  const rows: readonly PickerRow[] =
    alternative && !showsPages
      ? [{ id: "alternative", ...alternative }]
      : typed
        ? [...pages, ...newPage]
        : [...newPage, ...pages];
  const focused = rows.find((row) => row.id === focusedId) ?? rows[0] ?? null;
  const optionId = (row: PickerRow) => `${listboxId}-${row.id.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
  const move = (direction: 1 | -1) => {
    if (rows.length === 0) return;
    const index = focused ? rows.indexOf(focused) : -1;
    setFocusedId(rows[(index + direction + rows.length) % rows.length]!.id);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter and the arrows belong to an input method while it composes.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && focused) {
      event.preventDefault();
      focused.onSelect();
    }
  };
  return (
    <NodexDestinationPicker
      autoFocus
      ariaLabel={ariaLabel}
      placeholder={intl.formatMessage({
        id: "components.pagePicker.placeholder",
        defaultMessage: "Search pages",
      })}
      query={query}
      inputId={inputId}
      listboxId={listboxId}
      activeDescendantId={focused ? optionId(focused) : undefined}
      busy={loading}
      className={className}
      onQueryChange={(next) => {
        setQuery(next);
        setFocusedId(null);
      }}
      onKeyDown={onKeyDown}
    >
      <NodexDestinationPickerSection
        label={
          alternative && !showsPages
            ? alternative.section
            : intl.formatMessage({ id: "components.pagePicker.pages", defaultMessage: "Pages" })
        }
      >
        {rows.map((row) => (
          <NodexDestinationPickerOption
            key={row.id}
            id={optionId(row)}
            focused={row === focused}
            disabled={false}
            icon={row.icon}
            onFocus={() => setFocusedId(row.id)}
            onSelect={row.onSelect}
          >
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
            {row.detail ? (
              <span className="min-w-0 max-w-[45%] shrink truncate text-sm text-token-description-foreground">
                {row.detail}
              </span>
            ) : null}
          </NodexDestinationPickerOption>
        ))}
        {showsPages && !loading && rows.length === 0 ? (
          <NodexDestinationPickerStatus>
            {intl.formatMessage({
              id: "components.pagePicker.noResults",
              defaultMessage: "No pages found",
            })}
          </NodexDestinationPickerStatus>
        ) : null}
        {loading ? (
          <NodexDestinationPickerStatus role="status">
            {intl.formatMessage({
              id: "components.pagePicker.searching",
              defaultMessage: "Searching…",
            })}
          </NodexDestinationPickerStatus>
        ) : null}
      </NodexDestinationPickerSection>
    </NodexDestinationPicker>
  );
}
