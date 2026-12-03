import { BoardIcon, NfmSideMenuChevronRightIcon, PageIcon } from "@/components/shared/icons";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import { NodexCheckbox } from "@/components/ui/settings";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type {
  LibraryImportContainerMode,
  LibraryImportOutlineNode,
} from "../../../shared/library-import";
import {
  libraryImportReviewRows,
  withIncluded,
  withMode,
  type LibraryImportChoices,
  type LibraryImportReviewRow,
} from "./library-import-model";

const INDENT_PX = 18;
/** Where a row's title starts: its padding, checkbox, icon and the gaps between them. */
const PROPERTY_LINE_INSET = 6 + 16 + 6 + 20 + 6;

function containerCounts(node: LibraryImportOutlineNode, intl: IntlShape): string {
  const parts: string[] = [];
  if (node.pages > 0)
    parts.push(
      intl.formatMessage(
        {
          id: "libraryImport.review.pages",
          defaultMessage: "{count, plural, one {# page} other {# pages}}",
        },
        { count: node.pages },
      ),
    );
  if (node.files > 0)
    parts.push(
      intl.formatMessage(
        {
          id: "libraryImport.review.files",
          defaultMessage: "{count, plural, one {# file} other {# files}}",
        },
        { count: node.files },
      ),
    );
  return parts.join(" · ");
}

/**
 * The source's folders, databases and notebooks as they will land: each one included or left
 * out, and, where it can be, kept as nested Pages or made a Database.
 */
export function LibraryImportReviewTree({
  root,
  choices,
  expanded,
  onChoicesChange,
  onExpandedChange,
}: {
  readonly root: LibraryImportOutlineNode;
  readonly choices: LibraryImportChoices;
  readonly expanded: ReadonlySet<string>;
  readonly onChoicesChange: (choices: LibraryImportChoices) => void;
  readonly onExpandedChange: (expanded: ReadonlySet<string>) => void;
}) {
  const intl = useIntl();
  const rows = libraryImportReviewRows(root, expanded, choices);
  const toggle = (key: string) => {
    const next = new Set(expanded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onExpandedChange(next);
  };
  return (
    <div
      role="tree"
      aria-label={intl.formatMessage({
        id: "libraryImport.review.treeLabel",
        defaultMessage: "What to import",
      })}
      className="flex flex-col"
    >
      {rows.map((row) => (
        <LibraryImportReviewTreeRow
          key={row.node.key || "<root>"}
          row={row}
          onToggle={() => toggle(row.node.key)}
          onIncludedChange={(included) =>
            onChoicesChange(withIncluded(choices, row.node, included))
          }
          onModeChange={(mode) => onChoicesChange(withMode(choices, row.node, mode))}
        />
      ))}
    </div>
  );
}

function LibraryImportReviewTreeRow({
  row,
  onToggle,
  onIncludedChange,
  onModeChange,
}: {
  readonly row: LibraryImportReviewRow;
  readonly onToggle: () => void;
  readonly onIncludedChange: (included: boolean) => void;
  readonly onModeChange: (mode: LibraryImportContainerMode) => void;
}) {
  const intl = useIntl();
  const { node, depth, expandable, expanded, included, inheritedSkip, mode } = row;
  const isRoot = node.kind === "root";
  const asDatabase = mode === "database";
  const counts = containerCounts(node, intl);
  const Icon = asDatabase ? BoardIcon : PageIcon;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={false}
      className={cn("flex flex-col", !included && "text-token-description-foreground")}
    >
      <div className="group flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-1.5 hover:bg-token-list-hover-background">
        <span className="flex w-4 shrink-0 items-center justify-center">
          {isRoot ? null : (
            <NodexCheckbox
              ariaLabel={intl.formatMessage(
                { id: "libraryImport.review.include", defaultMessage: "Import {title}" },
                { title: node.title },
              )}
              checked={included}
              disabled={inheritedSkip}
              onCheckedChange={onIncludedChange}
            />
          )}
        </span>
        {depth > 0 ? (
          <span aria-hidden className="shrink-0" style={{ width: depth * INDENT_PX }} />
        ) : null}
        <button
          type="button"
          tabIndex={expandable ? 0 : -1}
          aria-label={
            expandable
              ? intl.formatMessage(
                  expanded
                    ? { id: "libraryImport.review.collapse", defaultMessage: "Collapse {title}" }
                    : { id: "libraryImport.review.expand", defaultMessage: "Expand {title}" },
                  { title: node.title },
                )
              : undefined
          }
          disabled={!expandable}
          onClick={onToggle}
          className={cn(
            "relative flex size-5 shrink-0 items-center justify-center rounded text-token-description-foreground",
            expandable && "cursor-interaction",
          )}
        >
          <span
            className={cn("flex items-center", expandable && "group-hover:opacity-0")}
            aria-hidden
          >
            <Icon className="icon-xs" />
          </span>
          {expandable ? (
            <NfmSideMenuChevronRightIcon
              aria-hidden
              className={cn(
                "absolute icon-2xs opacity-0 transition-transform duration-150 group-hover:opacity-100",
                expanded && "rotate-90",
              )}
            />
          ) : null}
        </button>
        <span
          className={cn(
            "min-w-0 truncate text-sm",
            included ? "text-token-text-primary" : "line-through decoration-token-border",
            isRoot && "font-medium",
          )}
        >
          {node.title}
        </span>
        {counts ? (
          <span className="shrink-0 truncate text-xs tabular-nums text-token-description-foreground">
            {counts}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center">
          {node.database && included ? (
            <NodexSegmentedControl
              size="sm"
              ariaLabel={intl.formatMessage(
                { id: "libraryImport.review.modeLabel", defaultMessage: "Import {title} as" },
                { title: node.title },
              )}
              value={mode}
              onChange={onModeChange}
              options={[
                {
                  value: "pages",
                  label: intl.formatMessage({
                    id: "libraryImport.review.modePages",
                    defaultMessage: "Pages",
                  }),
                },
                {
                  value: "database",
                  label: intl.formatMessage({
                    id: "libraryImport.review.modeDatabase",
                    defaultMessage: "Database",
                  }),
                },
              ]}
            />
          ) : null}
        </span>
      </div>
      {node.database && included && asDatabase && node.database.properties.length > 0 ? (
        <p
          className="truncate pb-1 text-xs text-token-description-foreground"
          style={{ paddingLeft: PROPERTY_LINE_INSET + depth * INDENT_PX }}
        >
          {node.database.properties.map((property) => property.name).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
