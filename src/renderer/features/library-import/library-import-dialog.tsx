import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivitySpinnerIcon, PageIcon } from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { useIntl, type IntlShape } from "@/lib/i18n";
import type { ModalCloseProps } from "@/lib/modal-registry";
import { localPathPresentationContextQueryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";
import { abbreviateHomeDirectory } from "../../../shared/local-path-presentation";
import {
  isLibraryImportActive,
  type LibraryImportDetail,
  type LibraryImportPreview,
  type LibraryImportSourceKind,
  type LibraryImportSummary,
} from "../../../shared/library-import";
import {
  LIBRARY_ROOT_DESTINATION,
  LibraryImportDestinationButton,
  type LibraryImportDestinationChoice,
} from "./library-import-destination";
import {
  NO_LIBRARY_IMPORT_CHOICES,
  formatLibraryImportBytes,
  initiallyExpanded,
  libraryImportNoticeMessage,
  libraryImportOptions,
  libraryImportSelectionTotals,
  librarySourceLabel,
  sourcePathFolder,
  sourcePathLeaf,
  type LibraryImportChoices,
} from "./library-import-model";
import type { LibraryImportOwner } from "./library-import-owner";
import {
  LibraryImportNoticeList,
  LibraryImportProgressBar,
  LibraryImportSourceLocation,
} from "./library-import-presentation";
import { LibraryImportReviewTree } from "./library-import-review";
import { LibraryImportSourceRows } from "./library-import-sources";
import { useLibraryImportSourceDrop } from "./use-library-import-source-drop";

/** What the dialog opens on. */
export type LibraryImportRequest =
  | { readonly kind: "choose"; readonly destination?: LibraryImportDestinationChoice }
  | {
      readonly kind: "source";
      readonly sourcePath: string;
      readonly destination?: LibraryImportDestinationChoice;
    }
  | { readonly kind: "import"; readonly importId: string };

export interface LibraryImportDialogProps extends ModalCloseProps {
  readonly owner: LibraryImportOwner;
  readonly request: LibraryImportRequest;
  readonly onOpenPage: (pageId: string) => void;
  /** Starts a chat with an unsent draft, for tidying up after an import. */
  readonly onStartChat?: (prompt: string) => void;
}

const requestKey = (request: LibraryImportRequest): string =>
  request.kind === "choose"
    ? "choose"
    : request.kind === "source"
      ? `source:${request.sourcePath}`
      : `import:${request.importId}`;

/**
 * One import from choosing a source to its report. Reviewing reads the source without changing
 * anything; importing runs in Core, so closing the dialog leaves it running.
 */
export function LibraryImportDialog(props: LibraryImportDialogProps) {
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <NodexDialogContent size="wide">
        <LibraryImportFlow key={requestKey(props.request)} {...props} />
      </NodexDialogContent>
    </NodexDialog>
  );
}

type Phase =
  | { readonly kind: "choose" }
  | { readonly kind: "reading"; readonly sourcePath: string }
  | { readonly kind: "unreadable"; readonly sourcePath: string; readonly message: string }
  | { readonly kind: "review"; readonly preview: LibraryImportPreview }
  | { readonly kind: "import"; readonly importId: string };

const initialPhase = (request: LibraryImportRequest): Phase =>
  request.kind === "choose"
    ? { kind: "choose" }
    : request.kind === "source"
      ? { kind: "reading", sourcePath: request.sourcePath }
      : { kind: "import", importId: request.importId };

function LibraryImportFlow({
  owner,
  request,
  onOpenPage,
  onStartChat,
  onClose,
}: LibraryImportDialogProps) {
  const intl = useIntl();
  const [phase, setPhase] = useState<Phase>(() => initialPhase(request));
  const destination =
    request.kind === "import"
      ? LIBRARY_ROOT_DESTINATION
      : (request.destination ?? LIBRARY_ROOT_DESTINATION);
  const readingPath = phase.kind === "reading" ? phase.sourcePath : null;

  useEffect(() => {
    if (readingPath === null) return;
    let current = true;
    owner.runtime.preview(readingPath).then(
      (result) => {
        if (!current) return;
        setPhase(
          result.ok
            ? { kind: "review", preview: result.preview }
            : { kind: "unreadable", sourcePath: readingPath, message: result.message },
        );
      },
      (error: unknown) => {
        if (!current) return;
        setPhase({
          kind: "unreadable",
          sourcePath: readingPath,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      current = false;
    };
  }, [owner, readingPath]);

  const openPage = (pageId: string) => {
    onClose();
    onOpenPage(pageId);
  };

  switch (phase.kind) {
    case "choose":
      return (
        <ChooseSource
          owner={owner}
          onSource={(sourcePath) => setPhase({ kind: "reading", sourcePath })}
          onClose={onClose}
        />
      );
    case "reading":
      return (
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {intl.formatMessage(
                { id: "libraryImport.reading.title", defaultMessage: "Reading {name}" },
                { name: sourcePathLeaf(phase.sourcePath) },
              )}
            </NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody>
            <p className="flex items-center gap-2 text-sm text-token-text-secondary">
              <ActivitySpinnerIcon className="icon-xs" />
              {intl.formatMessage({
                id: "libraryImport.reading.body",
                defaultMessage: "Looking through notes, folders and files…",
              })}
            </p>
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onClose}>
              {intl.formatMessage({ id: "libraryImport.cancel", defaultMessage: "Cancel" })}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      );
    case "unreadable":
      return (
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {intl.formatMessage(
                { id: "libraryImport.unreadable.title", defaultMessage: "Can’t import {name}" },
                { name: sourcePathLeaf(phase.sourcePath) },
              )}
            </NodexDialogTitle>
            <NodexDialogDescription>{phase.message}</NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogFooter>
            <NodexDialogAction onClick={() => setPhase({ kind: "choose" })}>
              {intl.formatMessage({
                id: "libraryImport.unreadable.another",
                defaultMessage: "Choose another",
              })}
            </NodexDialogAction>
            <NodexDialogAction tone="primary" onClick={onClose}>
              {intl.formatMessage({ id: "libraryImport.close", defaultMessage: "Close" })}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      );
    case "review":
      return (
        <ReviewImport
          owner={owner}
          preview={phase.preview}
          initialDestination={destination}
          onStarted={(summary) => setPhase({ kind: "import", importId: summary.importId })}
          onOpenPage={openPage}
          onClose={onClose}
        />
      );
    case "import":
      return (
        <ImportProgress
          owner={owner}
          importId={phase.importId}
          onOpenPage={openPage}
          onStartChat={
            onStartChat
              ? (prompt) => {
                  onClose();
                  onStartChat(prompt);
                }
              : undefined
          }
          onClose={onClose}
        />
      );
  }
}

function ChooseSource({
  owner,
  onSource,
  onClose,
}: {
  readonly owner: LibraryImportOwner;
  readonly onSource: (sourcePath: string) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const [picking, setPicking] = useState<LibraryImportSourceKind | null>(null);
  const drop = useLibraryImportSourceDrop(onSource);
  const pick = (kind: LibraryImportSourceKind) => {
    setPicking(kind);
    owner.runtime.pickSource(kind).then(
      (path) => {
        setPicking(null);
        if (path) onSource(path);
      },
      () => setPicking(null),
    );
  };
  return (
    <NodexDialogFrame {...drop.handlers} className={cn(drop.dragging && "bg-token-foreground/5")}>
      <NodexDialogHeader>
        <NodexDialogTitle>
          {intl.formatMessage({ id: "libraryImport.choose.title", defaultMessage: "Import notes" })}
        </NodexDialogTitle>
        <NodexDialogDescription>
          {intl.formatMessage({
            id: "libraryImport.choose.description",
            defaultMessage:
              "Bring pages, databases and files from another app into your Library. The originals stay as they are.",
          })}
        </NodexDialogDescription>
      </NodexDialogHeader>
      <NodexDialogBody>
        <div className="flex flex-col divide-y-[0.5px] divide-token-border">
          <LibraryImportSourceRows picking={picking} onPick={pick} />
        </div>
        <p
          className={cn(
            "pt-2 text-sm",
            drop.refusal ? "text-danger" : "text-token-description-foreground",
          )}
        >
          {drop.refusal ??
            intl.formatMessage({
              id: "libraryImport.choose.drop",
              defaultMessage: "You can also drop a folder or file here.",
            })}
        </p>
      </NodexDialogBody>
      <NodexDialogFooter>
        <NodexDialogAction onClick={onClose}>
          {intl.formatMessage({ id: "libraryImport.cancel", defaultMessage: "Cancel" })}
        </NodexDialogAction>
      </NodexDialogFooter>
    </NodexDialogFrame>
  );
}

function useDisplayPath(path: string): string {
  const { data } = useQuery(localPathPresentationContextQueryOptions());
  return abbreviateHomeDirectory(path, data);
}

function ReviewImport({
  owner,
  preview,
  initialDestination,
  onStarted,
  onOpenPage,
  onClose,
}: {
  readonly owner: LibraryImportOwner;
  readonly preview: LibraryImportPreview;
  readonly initialDestination: LibraryImportDestinationChoice;
  readonly onStarted: (summary: LibraryImportSummary) => void;
  readonly onOpenPage: (pageId: string) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const { outline } = preview;
  const [choices, setChoices] = useState<LibraryImportChoices>(NO_LIBRARY_IMPORT_CHOICES);
  const [expanded, setExpanded] = useState(() => initiallyExpanded(outline.root));
  const [destination, setDestination] = useState(initialDestination);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const displayPath = useDisplayPath(preview.sourcePath);
  const totals = libraryImportSelectionTotals(outline.root, choices);
  const previous = preview.previous.find((summary) => summary.rootPageId !== null);
  const previousRootPageId = previous?.rootPageId ?? null;

  const start = () => {
    setStarting(true);
    setStartError(null);
    owner
      .start({
        sourcePath: preview.sourcePath,
        kind: preview.kind,
        destination: destination.destination,
        options: libraryImportOptions(outline.root, choices),
      })
      .then(onStarted, (error: unknown) => {
        setStarting(false);
        setStartError(error instanceof Error ? error.message : String(error));
      });
  };

  const summaryParts = [
    intl.formatMessage(
      {
        id: "libraryImport.review.totalPages",
        defaultMessage: "{count, plural, one {# page} other {# pages}}",
      },
      { count: totals.pages },
    ),
    totals.databases > 0
      ? intl.formatMessage(
          {
            id: "libraryImport.review.totalDatabases",
            defaultMessage: "{count, plural, one {# database} other {# databases}}",
          },
          { count: totals.databases },
        )
      : null,
    totals.files > 0
      ? intl.formatMessage(
          {
            id: "libraryImport.review.totalFiles",
            defaultMessage: "{count, plural, one {# file} other {# files}} · {size}",
          },
          { count: totals.files, size: formatLibraryImportBytes(outline.totals.fileBytes, intl) },
        )
      : null,
  ].filter((part): part is string => part !== null);

  return (
    <NodexDialogFrame>
      <NodexDialogHeader>
        <NodexDialogTitle className="truncate pr-8">
          {intl.formatMessage(
            { id: "libraryImport.review.title", defaultMessage: "Import {name}" },
            { name: outline.name },
          )}
        </NodexDialogTitle>
        <NodexDialogDescription render={<div />}>
          <LibraryImportSourceLocation
            label={librarySourceLabel(preview.kind, intl)}
            path={displayPath || preview.sourcePath}
          />
        </NodexDialogDescription>
      </NodexDialogHeader>
      {previous && previousRootPageId ? (
        <NodexDialogBody>
          <div className="flex min-h-8 items-center gap-2 rounded-lg bg-token-foreground/5 px-2.5 py-1.5 text-sm text-token-text-secondary">
            <span className="min-w-0 flex-1 text-pretty">
              {intl.formatMessage(
                {
                  id: "libraryImport.review.previous",
                  defaultMessage:
                    "You imported this on {date}. Importing again makes a separate copy.",
                },
                { date: intl.formatDate(previous.createdAt, { dateStyle: "medium" }) },
              )}
            </span>
            <button
              type="button"
              className="flex h-6 shrink-0 cursor-interaction items-center gap-1 rounded-md px-1.5 text-token-text-primary hover:bg-token-foreground/5"
              onClick={() => onOpenPage(previousRootPageId)}
            >
              <PageIcon className="icon-2xs" />
              {intl.formatMessage({ id: "libraryImport.open", defaultMessage: "Open" })}
            </button>
          </div>
        </NodexDialogBody>
      ) : null}
      <NodexDialogBody className="gap-2">
        <p className="text-xs tabular-nums text-token-description-foreground">
          {summaryParts.join(" · ")}
        </p>
        <div className="-mx-2 max-h-[min(46vh,420px)] overflow-y-auto px-2 [scrollbar-gutter:stable]">
          <LibraryImportReviewTree
            root={outline.root}
            choices={choices}
            expanded={expanded}
            onChoicesChange={setChoices}
            onExpandedChange={setExpanded}
          />
        </div>
      </NodexDialogBody>
      {outline.notices.length > 0 ? (
        <NodexDialogBody>
          <LibraryImportNoticeList notices={outline.notices} />
        </NodexDialogBody>
      ) : null}
      {startError ? (
        <NodexDialogBody>
          <p role="alert" className="text-sm text-danger">
            {startError}
          </p>
        </NodexDialogBody>
      ) : null}
      <NodexDialogFooter className="justify-between">
        <LibraryImportDestinationButton
          value={destination}
          onChange={setDestination}
          disabled={starting}
        />
        <div className="flex items-center gap-3">
          <NodexDialogAction onClick={onClose}>
            {intl.formatMessage({ id: "libraryImport.cancel", defaultMessage: "Cancel" })}
          </NodexDialogAction>
          <NodexDialogAction tone="primary" disabled={starting} onClick={start}>
            {starting ? <ActivitySpinnerIcon className="icon-2xs" /> : null}
            {intl.formatMessage({ id: "libraryImport.review.import", defaultMessage: "Import" })}
          </NodexDialogAction>
        </div>
      </NodexDialogFooter>
    </NodexDialogFrame>
  );
}

function useImport(owner: LibraryImportOwner, importId: string) {
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  const detail = snapshot.details.get(importId) ?? null;
  const summary =
    snapshot.imports.find((candidate) => candidate.importId === importId) ??
    detail?.summary ??
    null;
  const settled = summary !== null && !isLibraryImportActive(summary.state);
  const detailSettled = detail !== null && !isLibraryImportActive(detail.summary.state);
  useEffect(() => {
    if (settled && !detailSettled) owner.loadDetail(importId);
  }, [owner, importId, settled, detailSettled]);
  useEffect(() => {
    if (summary === null) owner.loadDetail(importId);
  }, [owner, importId, summary]);
  return { summary, detail: detailSettled ? detail : null };
}

/** The draft an Agent gets to tidy up after an import, naming the import and its report. */
export function libraryImportTidyPrompt(
  summary: LibraryImportSummary,
  detail: LibraryImportDetail,
  intl: IntlShape,
): string {
  const lines = [
    intl.formatMessage(
      {
        id: "libraryImport.tidy.intro",
        defaultMessage:
          "I imported “{name}” from {source} into {page}. Please tidy it up: point links at the notes they meant where the intended note is clear, make live queries into Database views where that helps, and tell me what needs my decision.",
      },
      {
        name: summary.sourceName,
        source: librarySourceLabel(summary.kind, intl),
        page: summary.rootPageId ? `<nodex://pages/${summary.rootPageId}>` : summary.sourceName,
      },
    ),
    "",
  ];
  for (const notice of detail.notices) {
    lines.push(`- ${libraryImportNoticeMessage(notice.code, notice.count, intl)}`);
    for (const sample of notice.samples) {
      const where = sample.pageId ? `<nodex://pages/${sample.pageId}>` : sample.path;
      lines.push(`  - ${where}${sample.detail ? `: ${sample.detail}` : ""}`);
    }
  }
  for (const failure of detail.failures.slice(0, 20)) {
    lines.push(`- ${failure.sourcePath}: ${failure.message}`);
  }
  return lines.join("\n");
}

function ImportProgress({
  owner,
  importId,
  onOpenPage,
  onStartChat,
  onClose,
}: {
  readonly owner: LibraryImportOwner;
  readonly importId: string;
  readonly onOpenPage: (pageId: string) => void;
  readonly onStartChat?: (prompt: string) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const { summary, detail } = useImport(owner, importId);
  const displayPath = useDisplayPath(summary?.sourcePath ?? "");
  const [acting, setActing] = useState(false);
  if (!summary)
    return (
      <NodexDialogFrame>
        <NodexDialogBody>
          <p className="flex items-center gap-2 text-sm text-token-text-secondary">
            <ActivitySpinnerIcon className="icon-xs" />
            {intl.formatMessage({ id: "libraryImport.loading", defaultMessage: "Loading…" })}
          </p>
        </NodexDialogBody>
      </NodexDialogFrame>
    );

  const act = (action: () => Promise<void>) => {
    setActing(true);
    void action().finally(() => setActing(false));
  };
  const { progress } = summary;
  const name = summary.sourceName;
  const titles: Record<LibraryImportSummary["state"], string> = {
    planning: intl.formatMessage(
      { id: "libraryImport.progress.titleActive", defaultMessage: "Importing {name}" },
      { name },
    ),
    running: intl.formatMessage(
      { id: "libraryImport.progress.titleActive", defaultMessage: "Importing {name}" },
      { name },
    ),
    completed: intl.formatMessage(
      { id: "libraryImport.progress.titleCompleted", defaultMessage: "Imported {name}" },
      { name },
    ),
    canceled: intl.formatMessage(
      { id: "libraryImport.progress.titleCanceled", defaultMessage: "Stopped importing {name}" },
      { name },
    ),
    failed: intl.formatMessage(
      { id: "libraryImport.progress.titleFailed", defaultMessage: "Couldn’t import {name}" },
      { name },
    ),
  };
  const created = intl.formatMessage(
    {
      id: "libraryImport.progress.created",
      defaultMessage:
        "{pages, plural, one {# page} other {# pages}}{databases, plural, =0 {} one {, # database} other {, # databases}}{files, plural, =0 {} one {, # file} other {, # files}}",
    },
    { pages: progress.pages, databases: progress.databases, files: progress.files },
  );
  const active = isLibraryImportActive(summary.state);
  const rootPageId = summary.rootPageId;
  const hasReport = detail !== null && (detail.notices.length > 0 || detail.failures.length > 0);

  let body: ReactNode;
  if (active)
    body = (
      <div className="flex flex-col gap-2">
        <LibraryImportProgressBar summary={summary} />
        <p className="text-sm tabular-nums text-token-text-secondary">
          {summary.state === "planning"
            ? intl.formatMessage({
                id: "libraryImport.progress.planning",
                defaultMessage: "Reading notes and resolving links…",
              })
            : intl.formatMessage(
                {
                  id: "libraryImport.progress.running",
                  defaultMessage: "{done} of {total} · {created}",
                },
                {
                  done: intl.formatNumber(progress.done + progress.failed),
                  total: intl.formatNumber(progress.total),
                  created,
                },
              )}
        </p>
        <p className="text-sm text-token-description-foreground">
          {intl.formatMessage({
            id: "libraryImport.progress.background",
            defaultMessage: "You can close this. The import keeps going.",
          })}
        </p>
      </div>
    );
  else if (summary.state === "failed")
    body = <p className="text-sm text-token-text-secondary">{summary.error}</p>;
  else
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-sm tabular-nums text-token-text-secondary">
          {summary.state === "canceled"
            ? intl.formatMessage(
                {
                  id: "libraryImport.progress.canceledBody",
                  defaultMessage: "{done} of {total} were imported: {created}.",
                },
                {
                  done: intl.formatNumber(progress.done),
                  total: intl.formatNumber(progress.total),
                  created,
                },
              )
            : created}
        </p>
        {detail && detail.failures.length > 0 ? (
          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-danger">
              {intl.formatMessage(
                {
                  id: "libraryImport.failures.title",
                  defaultMessage:
                    "{count, plural, one {# item} other {# items}} couldn’t be imported",
                },
                { count: progress.failed },
              )}
            </h3>
            <ul className="flex max-h-40 flex-col overflow-y-auto">
              {detail.failures.map((failure, index) => (
                <li
                  key={`${failure.sourcePath}:${index}`}
                  className="flex min-h-6 min-w-0 items-center gap-2 text-sm text-token-text-secondary"
                >
                  <span className="shrink-0 truncate">{sourcePathLeaf(failure.sourcePath)}</span>
                  {sourcePathFolder(failure.sourcePath) ? (
                    <span className="min-w-0 max-w-[30%] shrink truncate text-token-description-foreground">
                      {sourcePathFolder(failure.sourcePath)}
                    </span>
                  ) : null}
                  <span className="min-w-0 truncate text-token-description-foreground">
                    {failure.message}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {detail ? (
          <LibraryImportNoticeList notices={detail.notices} onOpenPage={onOpenPage} />
        ) : null}
      </div>
    );

  return (
    <NodexDialogFrame>
      <NodexDialogHeader>
        <NodexDialogTitle className="truncate pr-8">{titles[summary.state]}</NodexDialogTitle>
        <NodexDialogDescription render={<div />}>
          <LibraryImportSourceLocation
            label={librarySourceLabel(summary.kind, intl)}
            path={displayPath || summary.sourcePath}
          />
        </NodexDialogDescription>
      </NodexDialogHeader>
      <NodexDialogBody>{body}</NodexDialogBody>
      <NodexDialogFooter className="justify-between">
        {/* Ghost actions keep their hover plate outside the text edge the body shares. */}
        <div className="-ml-4 flex items-center gap-1">
          {active ? (
            <NodexDialogAction disabled={acting} onClick={() => act(() => owner.cancel(importId))}>
              {intl.formatMessage({ id: "libraryImport.stop", defaultMessage: "Stop import" })}
            </NodexDialogAction>
          ) : null}
          {summary.state === "canceled" ||
          (summary.state === "completed" && progress.failed > 0) ? (
            <NodexDialogAction disabled={acting} onClick={() => act(() => owner.retry(importId))}>
              {summary.state === "canceled"
                ? intl.formatMessage({ id: "libraryImport.continue", defaultMessage: "Continue" })
                : intl.formatMessage({ id: "libraryImport.retry", defaultMessage: "Try again" })}
            </NodexDialogAction>
          ) : null}
          {!active && hasReport && onStartChat && rootPageId ? (
            <NodexDialogAction
              onClick={() => onStartChat(libraryImportTidyPrompt(summary, detail, intl))}
            >
              {intl.formatMessage({
                id: "libraryImport.tidy",
                defaultMessage: "Ask an Agent to tidy up",
              })}
            </NodexDialogAction>
          ) : null}
        </div>
        {rootPageId && summary.state !== "planning" ? (
          <NodexDialogAction tone="primary" onClick={() => onOpenPage(rootPageId)}>
            {intl.formatMessage({ id: "libraryImport.open", defaultMessage: "Open" })}
          </NodexDialogAction>
        ) : (
          <NodexDialogAction tone="primary" onClick={onClose}>
            {intl.formatMessage({ id: "libraryImport.close", defaultMessage: "Close" })}
          </NodexDialogAction>
        )}
      </NodexDialogFooter>
    </NodexDialogFrame>
  );
}
