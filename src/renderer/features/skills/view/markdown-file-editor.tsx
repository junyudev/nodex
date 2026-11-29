import { useIntl } from "@/lib/i18n";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { WorkspacePierreEditor } from "@/features/workspace-files/workspace-pierre-editor";
import { SkillBodyEditor, useSkillEditorSnapshot } from "../skill-body-editor";
import {
  createSkillFileController,
  type MarkdownFileDocument,
  type MarkdownFileSaveResult,
  type SkillFileController,
  type SkillFileSnapshot,
} from "../skill-file-controller";
import { mountSkillFile } from "../skill-file-lifecycle";

/**
 * One open Markdown file and its editor state. The controller is made once for the page and
 * follows every later disk read; pending writes outlive the page until they land.
 */
export function useMarkdownFile<Document extends MarkdownFileDocument>(
  document: Document,
  write: (input: {
    readonly baseRevision: Document["revision"];
    readonly markdown: string;
  }) => Promise<MarkdownFileSaveResult<Document>>,
  surfaceKey?: string,
): {
  readonly controller: SkillFileController<Document>;
  readonly file: SkillFileSnapshot<Document>;
} {
  const [controller] = useState(() => createSkillFileController(document, write));
  useEffect(() => {
    controller.observeDisk(document);
  }, [controller, document]);
  useEffect(() => mountSkillFile(controller, surfaceKey), [controller, surfaceKey]);
  const file = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return { controller, file };
}

/** One quiet word on where the page's edits stand; nothing while they are simply saved. */
export function MarkdownFileSaveStatus({
  file,
}: {
  readonly file: SkillFileSnapshot<MarkdownFileDocument>;
}) {
  const intl = useIntl();
  const { save } = file;
  if (file.conflict || save.kind === "saved") return null;
  if (save.kind === "refused" || save.kind === "failed") {
    return (
      <NodexTooltip
        tooltipContent={save.kind === "refused" ? save.reason : save.message}
        side="bottom"
      >
        <span className="text-xs text-danger">
          {intl.formatMessage({ id: "skills.skillPage.notSaved", defaultMessage: "Not saved" })}
        </span>
      </NodexTooltip>
    );
  }
  return (
    <span className="text-xs text-token-description-foreground">
      {save.kind === "saving"
        ? intl.formatMessage({ id: "skills.skillPage.saving", defaultMessage: "Saving…" })
        : intl.formatMessage({ id: "skills.skillPage.edited", defaultMessage: "Edited" })}
    </span>
  );
}

/** A line across the page for the one thing that needs a decision before editing continues. */
export function MarkdownFileNotice({
  children,
  actions,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="mt-3 flex min-h-9 items-center gap-3 rounded-lg bg-token-foreground/5 py-1 ps-3 pe-1 text-sm text-token-text-secondary">
      <span className="min-w-0 flex-1 py-1">{children}</span>
      {actions ? <span className="flex shrink-0 items-center gap-1">{actions}</span> : null}
    </div>
  );
}

/** Switches between the Page editor and the file's raw Markdown. */
export function MarkdownFileSourceToggle<Document extends MarkdownFileDocument>({
  file,
  controller,
  readOnly,
}: {
  readonly file: SkillFileSnapshot<Document>;
  readonly controller: SkillFileController<Document>;
  readonly readOnly: boolean;
}) {
  const intl = useIntl();
  const { source } = useSkillEditorSnapshot(file.session);
  if (readOnly && !source.rich.editable) return null;
  return (
    <ToolbarButton
      color={file.mode === "source" ? "ghostActive" : "ghost"}
      aria-pressed={file.mode === "source"}
      disabled={!source.rich.editable && file.mode === "source"}
      onClick={() => void controller.setMode(file.mode === "source" ? "rich" : "source")}
    >
      {intl.formatMessage({ id: "skills.skillPage.source", defaultMessage: "Source" })}
    </ToolbarButton>
  );
}

/**
 * The notice a file page shows before its body, in order of what must be decided first: a disk
 * change that met unsaved edits, a file that can't be changed here, a file the Page editor can't
 * represent, or an edit it refused to write.
 */
export function MarkdownFileNotices<Document extends MarkdownFileDocument>({
  file,
  controller,
  readOnly,
  conflictMessage,
  readOnlyNotice,
}: {
  readonly file: SkillFileSnapshot<Document>;
  readonly controller: SkillFileController<Document>;
  readonly readOnly: boolean;
  readonly conflictMessage: string;
  readonly readOnlyNotice?: ReactNode;
}) {
  const intl = useIntl();
  const { source } = useSkillEditorSnapshot(file.session);
  if (file.conflict) {
    return (
      <MarkdownFileNotice
        actions={
          <>
            <ToolbarButton color="ghost" onClick={() => void controller.resolveConflict("disk")}>
              {intl.formatMessage({
                id: "skills.skillPage.useFile",
                defaultMessage: "Use the file",
              })}
            </ToolbarButton>
            <ToolbarButton color="outline" onClick={() => void controller.resolveConflict("mine")}>
              {intl.formatMessage({
                id: "skills.skillPage.keepEdits",
                defaultMessage: "Keep my edits",
              })}
            </ToolbarButton>
          </>
        }
      >
        {conflictMessage}
      </MarkdownFileNotice>
    );
  }
  if (readOnly) return readOnlyNotice ?? null;
  if (!source.rich.editable) {
    return (
      <MarkdownFileNotice>
        {intl.formatMessage(
          {
            id: "skills.skillPage.sourceNotice",
            defaultMessage: "This file is edited as source: {reason}.",
          },
          { reason: source.rich.reason.replace(/\.$/u, "") },
        )}
      </MarkdownFileNotice>
    );
  }
  if (file.save.kind === "refused") {
    return (
      <MarkdownFileNotice
        actions={
          <ToolbarButton color="outline" onClick={() => void controller.resolveConflict("disk")}>
            {intl.formatMessage({
              id: "skills.skillPage.discardEdit",
              defaultMessage: "Discard edit",
            })}
          </ToolbarButton>
        }
      >
        {intl.formatMessage({
          id: "skills.skillPage.rewriteNotice",
          defaultMessage:
            "That edit would rewrite surrounding text. Discard it, then switch to Source to make it.",
        })}
      </MarkdownFileNotice>
    );
  }
  return null;
}

/** The file's body, in the Page editor or as raw Markdown, following the page's mode. */
export function MarkdownFileBody<Document extends MarkdownFileDocument>({
  file,
  controller,
  readOnly,
  filename,
  sourceIdentity,
  sourceLabel,
  placeholder,
}: {
  readonly file: SkillFileSnapshot<Document>;
  readonly controller: SkillFileController<Document>;
  readonly readOnly: boolean;
  readonly filename: string;
  readonly sourceIdentity: string;
  readonly sourceLabel: string;
  /** Shown while the file is empty. */
  readonly placeholder: string;
}) {
  const locked = readOnly || file.conflict !== null;
  return file.mode === "rich" ? (
    <SkillBodyEditor session={file.session} readOnly={locked} placeholder={placeholder} />
  ) : (
    <WorkspacePierreEditor
      value={file.sourceText}
      filename={filename}
      language="markdown"
      readOnly={locked}
      sourceIdentity={sourceIdentity}
      documentVersion={file.sourceVersion}
      ariaLabel={sourceLabel}
      className="h-[calc(100vh-18rem)] min-h-80 overflow-hidden rounded-lg ring-[0.5px] ring-token-border ring-inset"
      onChange={(text) => {
        if (!readOnly) controller.setSourceText(text);
      }}
    />
  );
}
