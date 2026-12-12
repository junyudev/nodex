import { useState, type ComponentType } from "react";
import {
  ActivitySpinnerIcon,
  EvernoteIcon,
  InfoIcon,
  MarkdownIcon,
  NfmSideMenuChevronRightIcon,
  ObsidianIcon,
  PageIcon,
} from "@/components/shared/icons";
import { WebsiteNotionIcon } from "@/components/shared/icons/website-icons";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type {
  LibraryImportNotice,
  LibraryImportSourceKind,
  LibraryImportSummary,
} from "../../../shared/library-import";
import {
  libraryImportNoticeMessage,
  libraryImportProgressFraction,
  sourcePathFolder,
  sourcePathLeaf,
} from "./library-import-model";

const SOURCE_MARKS: Record<LibraryImportSourceKind, ComponentType<{ className?: string }>> = {
  obsidian: ObsidianIcon,
  notion: WebsiteNotionIcon,
  evernote: EvernoteIcon,
  markdown: MarkdownIcon,
};

/** Each source's own mark, so a person finds their app by sight before reading its name. */
export function LibraryImportSourceIcon({ kind }: { readonly kind: LibraryImportSourceKind }) {
  const Mark = SOURCE_MARKS[kind];
  return <Mark className="size-5 shrink-0 text-token-text-primary" />;
}

/** A thin determinate bar, or a moving one while Nodex is still reading the source. */
export function LibraryImportProgressBar({ summary }: { readonly summary: LibraryImportSummary }) {
  const intl = useIntl();
  const fraction = libraryImportProgressFraction(summary);
  const planning = summary.state === "planning";
  return (
    <div
      role="progressbar"
      aria-label={intl.formatMessage({
        id: "libraryImport.progress.label",
        defaultMessage: "Import progress",
      })}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={planning ? undefined : Math.round(fraction * 100)}
      className={cn(
        "relative h-1 w-full overflow-hidden rounded-full bg-text/10",
        planning && "animate-pulse",
      )}
    >
      <div
        className="h-full rounded-full bg-text-info transition-[width] duration-300 ease-out"
        style={{ width: `${fraction * 100}%` }}
      />
    </div>
  );
}

/** One quiet line saying where an import stands, for lists. */
export function LibraryImportStateLine({ summary }: { readonly summary: LibraryImportSummary }) {
  const intl = useIntl();
  const { progress } = summary;
  switch (summary.state) {
    case "planning":
      return (
        <span className="flex items-center gap-1.5 text-token-description-foreground">
          <ActivitySpinnerIcon className="icon-2xs" />
          {intl.formatMessage({ id: "libraryImport.state.planning", defaultMessage: "Reading…" })}
        </span>
      );
    case "running":
      return (
        <span className="flex items-center gap-1.5 tabular-nums text-token-description-foreground">
          <ActivitySpinnerIcon className="icon-2xs" />
          {intl.formatMessage(
            { id: "libraryImport.state.running", defaultMessage: "{done} of {total}" },
            {
              done: intl.formatNumber(progress.done + progress.failed),
              total: intl.formatNumber(progress.total),
            },
          )}
        </span>
      );
    case "completed":
      return (
        <span className="tabular-nums text-token-description-foreground">
          {intl.formatMessage(
            {
              id: "libraryImport.state.completed",
              defaultMessage: "{pages, plural, one {# page} other {# pages}}",
            },
            { pages: progress.pages },
          )}
          {progress.failed > 0 ? (
            <span className="text-danger">
              {" · "}
              {intl.formatMessage(
                {
                  id: "libraryImport.state.failedItems",
                  defaultMessage: "{count} not imported",
                },
                { count: intl.formatNumber(progress.failed) },
              )}
            </span>
          ) : null}
        </span>
      );
    case "canceled":
      return (
        <span className="text-token-description-foreground">
          {intl.formatMessage({ id: "libraryImport.state.canceled", defaultMessage: "Stopped" })}
        </span>
      );
    case "failed":
      return (
        <span className="text-danger">
          {intl.formatMessage({
            id: "libraryImport.state.failed",
            defaultMessage: "Couldn’t import",
          })}
        </span>
      );
  }
}

/**
 * What did not come across exactly, one line per kind. A line opens onto its examples; once the
 * import has run, each example opens the Page that holds it.
 */
export function LibraryImportNoticeList({
  notices,
  onOpenPage,
}: {
  readonly notices: readonly LibraryImportNotice[];
  readonly onOpenPage?: (pageId: string) => void;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  if (notices.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-token-description-foreground">
        {intl.formatMessage({
          id: "libraryImport.notices.title",
          defaultMessage: "Won’t come across exactly",
        })}
      </h3>
      <ul className="flex flex-col">
        {notices.map((notice) => {
          const expanded = open.has(notice.code);
          return (
            <li key={notice.code} className="flex flex-col">
              <button
                type="button"
                aria-expanded={expanded}
                className="group -mx-1.5 flex min-h-7 items-start gap-2 rounded-md px-1.5 py-1 text-left text-sm text-token-text-secondary hover:bg-token-list-hover-background"
                onClick={() =>
                  setOpen((current) => {
                    const next = new Set(current);
                    if (next.has(notice.code)) next.delete(notice.code);
                    else next.add(notice.code);
                    return next;
                  })
                }
              >
                <InfoIcon className="mt-0.5 icon-2xs shrink-0 text-token-description-foreground" />
                <span className="min-w-0 flex-1 text-pretty">
                  {libraryImportNoticeMessage(notice.code, notice.count, intl)}
                </span>
                <NfmSideMenuChevronRightIcon
                  className={cn(
                    "mt-0.5 icon-2xs shrink-0 text-token-description-foreground opacity-0 transition-transform duration-150 group-hover:opacity-100",
                    expanded && "rotate-90 opacity-100",
                  )}
                />
              </button>
              {expanded ? (
                <ul className="mb-1 ml-[22px] flex flex-col border-l-[0.5px] border-token-border pl-2.5">
                  {notice.samples.map((sample, index) => {
                    const pageId = sample.pageId;
                    const folder = sourcePathFolder(sample.path);
                    const label = (
                      <>
                        <span className="shrink-0 truncate">{sourcePathLeaf(sample.path)}</span>
                        {folder ? (
                          <span className="min-w-0 truncate text-token-description-foreground">
                            {folder}
                          </span>
                        ) : null}
                        {sample.detail ? (
                          <span className="min-w-0 truncate text-token-text-secondary">
                            {sample.detail}
                          </span>
                        ) : null}
                      </>
                    );
                    return (
                      <li key={`${sample.path}:${index}`}>
                        {pageId && onOpenPage ? (
                          <button
                            type="button"
                            className="-mx-1.5 flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-sm text-token-text-secondary hover:bg-token-list-hover-background hover:text-token-text-primary"
                            onClick={() => onOpenPage(pageId)}
                          >
                            <PageIcon className="icon-2xs shrink-0" />
                            {label}
                          </button>
                        ) : (
                          <div className="flex h-6 min-w-0 items-center gap-2 text-sm text-token-text-secondary">
                            {label}
                          </div>
                        )}
                      </li>
                    );
                  })}
                  {notice.count > notice.samples.length ? (
                    <li className="flex h-6 items-center text-sm text-token-description-foreground">
                      {intl.formatMessage(
                        { id: "libraryImport.notices.more", defaultMessage: "and {count} more" },
                        { count: intl.formatNumber(notice.count - notice.samples.length) },
                      )}
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Where a source is: its kind, then its location shortened from the start, so the folder or
 * file name at the end stays visible however long the path is.
 */
export function LibraryImportSourceLocation({
  label,
  path,
}: {
  readonly label: string;
  readonly path: string;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1 text-sm">
      <span className="shrink-0">{label} ·</span>
      <span className="min-w-0 truncate text-left [direction:rtl]">
        <bdi>{path}</bdi>
      </span>
    </span>
  );
}
