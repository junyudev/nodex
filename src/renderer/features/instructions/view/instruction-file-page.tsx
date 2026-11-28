import { useIntl } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { PAGE_TITLE_TEXT_CLASS_NAME } from "@/components/block-documents/page-title-typography";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { PageEmptyState } from "@/components/ui/section-header";
import { ToolbarBreadcrumb } from "@/components/ui/toolbar-breadcrumb";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  MarkdownFileBody,
  MarkdownFileNotice,
  MarkdownFileNotices,
  MarkdownFileSaveStatus,
  MarkdownFileSourceToggle,
  useMarkdownFile,
} from "@/features/skills/view/markdown-file-editor";
import { copyTextWithFeedback } from "@/lib/copy-with-feedback";
import { AppShellHeaderContentRegistrar } from "@/lib/workbench-ui-scopes";
import type {
  InstructionFileDocument,
  InstructionFileEntry,
  InstructionFilesContext,
} from "../../../../shared/instruction-files";
import type { CustomizeNavigation } from "../../plugins/customize-navigation";
import { buildInstructionFilePath, buildInstructionsPath } from "../../plugins/plugins-routes";
import {
  useInstructionFileCommands,
  useInstructionFileDocument,
  useInstructionFiles,
} from "../instruction-files";
import { InstructionFileReaderMarks, fileName, useReaderNames } from "./instruction-file-rows";

const PAGE_COLUMN_CLASS = "mx-auto w-full max-w-(--page-stage-body-max-width) px-7.5";

function LoadedFile({
  context,
  entry,
  entries,
  document,
  removed,
  navigation,
}: {
  readonly context: InstructionFilesContext;
  readonly entry: InstructionFileEntry;
  readonly entries: readonly InstructionFileEntry[];
  readonly document: InstructionFileDocument;
  /** The file left every Agent's reading list while open; its text stays here to copy. */
  readonly removed: boolean;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const commands = useInstructionFileCommands(context);
  const { controller, file } = useMarkdownFile(document, ({ baseRevision, markdown }) =>
    commands.writeDocument({ fileId: entry.id, baseRevision, markdown }),
  );
  const readers = useReaderNames(entry.readers);
  const list = (names: readonly string[]) =>
    new Intl.ListFormat(intl.locale, { style: "long" }).format(names);
  const readerList = list(readers);
  // Readers that read another file in this one's place, such as Codex and its override file.
  const replaced = entry.readers.filter(({ readsInstead }) => readsInstead !== null);
  const shadow = entries.find(({ id }) => id === replaced[0]?.readsInstead);
  const replacedNames = useReaderNames(replaced);
  const readOnly = removed || !file.document.writable;
  const missing = file.document.revision === null;
  const copyText = () => {
    const draft = file.mode === "rich" ? file.session.flush() : null;
    const text =
      file.mode === "source"
        ? file.sourceText
        : draft?.kind === "candidate"
          ? draft.candidate.text
          : file.document.markdown;
    void copyTextWithFeedback(
      text,
      intl.formatMessage({ id: "instructions.file.copied", defaultMessage: "Copied" }),
      intl.formatMessage({ id: "instructions.file.copyFailed", defaultMessage: "Couldn’t copy" }),
    );
  };

  let notice: ReactNode = null;
  if (removed) {
    notice = (
      <MarkdownFileNotice
        actions={
          <ToolbarButton color="outline" onClick={copyText}>
            {intl.formatMessage({ id: "instructions.file.copy", defaultMessage: "Copy text" })}
          </ToolbarButton>
        }
      >
        {intl.formatMessage({
          id: "instructions.file.removed",
          defaultMessage:
            "No Agent reads this file anymore. Its text stays here until you leave, so you can copy what you wrote.",
        })}
      </MarkdownFileNotice>
    );
  } else if (shadow?.exists) {
    notice = (
      <MarkdownFileNotice
        actions={
          <ToolbarButton
            color="outline"
            onClick={() => navigation.onNavigate(buildInstructionFilePath(shadow.id))}
          >
            {intl.formatMessage({ id: "instructions.file.openShadow", defaultMessage: "Open it" })}
          </ToolbarButton>
        }
      >
        {intl.formatMessage(
          {
            id: "instructions.file.shadowed",
            defaultMessage: "{agents} read {file} instead while it exists.",
          },
          { agents: list(replacedNames), file: fileName(shadow) },
        )}
      </MarkdownFileNotice>
    );
  } else if (missing && !readOnly) {
    notice = (
      <MarkdownFileNotice>
        {intl.formatMessage(
          {
            id: "instructions.file.missing",
            defaultMessage:
              "This file doesn’t exist yet. What you write here creates it, and {agents} read it from the next turn.",
          },
          { agents: readerList },
        )}
      </MarkdownFileNotice>
    );
  }

  return (
    <div className={`${PAGE_COLUMN_CLASS} flex min-h-full flex-col pt-10`}>
      <div className="flex items-start gap-3">
        <h1 className={`${PAGE_TITLE_TEXT_CLASS_NAME} min-w-0 flex-1`}>{fileName(entry)}</h1>
        <div className="flex h-9 shrink-0 items-center gap-2">
          <MarkdownFileSaveStatus file={file} />
          <InstructionFileReaderMarks readers={entry.readers} />
          <MarkdownFileSourceToggle file={file} controller={controller} readOnly={readOnly} />
        </div>
      </div>
      <div className="px-0.5 pt-1 text-sm text-token-description-foreground">
        <NodexTooltip tooltipContent={entry.path} side="bottom">
          <span className="font-mono text-xs">{entry.displayPath}</span>
        </NodexTooltip>
        {" · "}
        {intl.formatMessage(
          { id: "instructions.file.readers", defaultMessage: "Read by {agents} on every turn" },
          { agents: readerList },
        )}
      </div>
      {notice}
      <MarkdownFileNotices
        file={file}
        controller={controller}
        readOnly={readOnly}
        conflictMessage={intl.formatMessage({
          id: "instructions.file.changed",
          defaultMessage: "This file changed while you were editing it.",
        })}
        readOnlyNotice={
          <MarkdownFileNotice>
            {intl.formatMessage({
              id: "instructions.file.readOnly",
              defaultMessage: "This file can’t be changed from Nodex.",
            })}
          </MarkdownFileNotice>
        }
      />
      <div className="pt-4 pb-8">
        <MarkdownFileBody
          file={file}
          controller={controller}
          readOnly={readOnly}
          filename={fileName(entry)}
          sourceIdentity={`instruction-file:${entry.id}`}
          sourceLabel={intl.formatMessage(
            { id: "instructions.file.source", defaultMessage: "Source of {file}" },
            { file: entry.displayPath },
          )}
        />
      </div>
    </div>
  );
}

/**
 * One instruction file shown the way a Page is: its name, the Agents that read it, and its text
 * in the Page editor. The page is the file on disk: edits save back to it, changes made elsewhere
 * appear here, and writing in a file that doesn't exist yet creates it.
 */
export function InstructionFilePage({
  context,
  fileId,
  navigation,
}: {
  readonly context: InstructionFilesContext;
  readonly fileId: string;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const files = useInstructionFiles(context);
  const document = useInstructionFileDocument(context, fileId);
  const entries = files.data?.status === "ok" ? files.data.value.files : [];
  const entry = entries.find(({ id }) => id === fileId);
  const loaded = entry && document.data?.status === "ok" ? document.data.value : null;
  // The last file this page showed, kept so a file removed elsewhere keeps its unsaved text.
  const [retained, setRetained] = useState<{
    readonly entry: InstructionFileEntry;
    readonly document: InstructionFileDocument;
  } | null>(null);
  if (entry && loaded && (retained?.entry !== entry || retained.document !== loaded))
    setRetained({ entry, document: loaded });
  const shown = entry && loaded ? { entry, document: loaded } : retained;

  let content: ReactNode;
  if (shown) {
    content = (
      <LoadedFile
        key={fileId}
        context={context}
        entry={shown.entry}
        entries={entries}
        document={shown.document}
        removed={!entry}
        navigation={navigation}
      />
    );
  } else if (files.isPending || document.isPending) {
    content = (
      <div className="flex h-full items-center justify-center py-8">
        <span role="status" className="nodex-loading-deferred text-token-description-foreground">
          <ActivitySpinnerIcon className="icon-xs" />
        </span>
      </div>
    );
  } else {
    content = (
      <div className="flex h-full items-center justify-center py-8">
        <PageEmptyState
          title={intl.formatMessage({
            id: "instructions.file.gone",
            defaultMessage: "No Agent reads this file now",
          })}
          description={document.data?.status === "failed" ? document.data.message : undefined}
        />
      </div>
    );
  }
  return (
    <div className="scrollbar-token h-full w-full overflow-y-auto bg-(--background)">
      <AppShellHeaderContentRegistrar
        content={
          <ToolbarBreadcrumb
            ancestors={[
              {
                id: "instructions",
                label: intl.formatMessage({
                  id: "instructions.page.title",
                  defaultMessage: "Instructions",
                }),
                onSelect: () => navigation.onNavigate(buildInstructionsPath()),
              },
            ]}
            current={shown ? fileName(shown.entry) : undefined}
          />
        }
      />
      {content}
    </div>
  );
}
