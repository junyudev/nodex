import { useState } from "react";
import { OpenInIcon } from "@/components/shared/icons";
import { NodexIconButton } from "@/components/ui/button";
import {
  NODEX_SETTINGS_INTERACTIVE_ROW_CLASS_NAME,
  NodexSettingsSection,
} from "@/components/ui/settings";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { LibraryImportSourceKind, LibraryImportSummary } from "../../../shared/library-import";
import { librarySourceLabel } from "./library-import-model";
import { useLibraryImportLauncher, type LibraryImportLauncher } from "./library-import-launcher";
import { LibraryImportSourceIcon, LibraryImportStateLine } from "./library-import-presentation";
import { LibraryImportSourceRows } from "./library-import-sources";
import { useLibraryImports } from "./use-library-import";
import { useLibraryImportSourceDrop } from "./use-library-import-source-drop";

const RECENT_IMPORTS = 8;

/** Settings → Import: bring notes from other apps into the Library, and see recent imports. */
export function LibraryImportSettingsSections() {
  const launcher = useLibraryImportLauncher();
  if (!launcher) return null;
  return <LibraryImportSettingsContent launcher={launcher} />;
}

function LibraryImportSettingsContent({ launcher }: { readonly launcher: LibraryImportLauncher }) {
  const intl = useIntl();
  const snapshot = useLibraryImports(launcher.owner);
  const [picking, setPicking] = useState<LibraryImportSourceKind | null>(null);
  const openSource = (sourcePath: string) => launcher.open({ kind: "source", sourcePath });
  const drop = useLibraryImportSourceDrop(openSource);
  const pick = (kind: LibraryImportSourceKind) => {
    setPicking(kind);
    launcher.owner.runtime.pickSource(kind).then(
      (path) => {
        setPicking(null);
        if (path) openSource(path);
      },
      () => setPicking(null),
    );
  };
  const recent = snapshot.imports.slice(0, RECENT_IMPORTS);
  return (
    <>
      <div
        {...drop.handlers}
        className={cn(
          "-mx-2 rounded-xl px-2",
          drop.dragging && "bg-token-foreground/5 outline-1 -outline-offset-1 outline-token-border",
        )}
      >
        <NodexSettingsSection
          id="notes"
          title={intl.formatMessage({
            id: "libraryImport.settings.title",
            defaultMessage: "Notes & documents",
          })}
          footnote={
            drop.refusal ? (
              <span className="text-danger">{drop.refusal}</span>
            ) : (
              intl.formatMessage({
                id: "libraryImport.settings.footnote",
                defaultMessage:
                  "Notes become Pages in your Library; drop a folder or file here to start. For Agents to read files that stay where they are, add their folder to a Project instead.",
              })
            )
          }
        >
          <LibraryImportSourceRows picking={picking} onPick={pick} />
        </NodexSettingsSection>
      </div>
      {recent.length > 0 ? (
        <NodexSettingsSection
          id="recent-imports"
          title={intl.formatMessage({
            id: "libraryImport.settings.recent",
            defaultMessage: "Recent imports",
          })}
        >
          {recent.map((summary) => (
            <RecentImportRow
              key={summary.importId}
              summary={summary}
              onShow={() => launcher.open({ kind: "import", importId: summary.importId })}
              onOpenPage={launcher.openPage}
            />
          ))}
        </NodexSettingsSection>
      ) : null}
    </>
  );
}

function RecentImportRow({
  summary,
  onShow,
  onOpenPage,
}: {
  readonly summary: LibraryImportSummary;
  readonly onShow: () => void;
  readonly onOpenPage: (pageId: string) => void;
}) {
  const intl = useIntl();
  const rootPageId = summary.rootPageId;
  return (
    <div
      className={cn(
        "flex min-h-11 items-center gap-3 py-1.5",
        NODEX_SETTINGS_INTERACTIVE_ROW_CLASS_NAME,
      )}
    >
      <button
        type="button"
        onClick={onShow}
        className="flex min-w-0 flex-1 cursor-interaction items-center gap-3 text-left outline-hidden after:absolute after:inset-0"
      >
        <LibraryImportSourceIcon kind={summary.kind} className="text-token-text-secondary" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm text-token-text-primary">{summary.sourceName}</span>
          <span className="truncate text-xs text-token-description-foreground">
            {librarySourceLabel(summary.kind, intl)}
            {" · "}
            {intl.formatDate(summary.createdAt, { dateStyle: "medium" })}
          </span>
        </span>
      </button>
      <span className="shrink-0 text-xs">
        <LibraryImportStateLine summary={summary} />
      </span>
      {rootPageId && summary.state !== "planning" ? (
        <NodexIconButton
          size="sm"
          icon={OpenInIcon}
          className="relative z-10"
          ariaLabel={intl.formatMessage(
            { id: "libraryImport.settings.openPage", defaultMessage: "Open {name}" },
            { name: summary.sourceName },
          )}
          onClick={() => onOpenPage(rootPageId)}
        />
      ) : null}
    </div>
  );
}
