import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { useIntl } from "@/lib/i18n";
import {
  LIBRARY_IMPORT_SOURCE_KINDS,
  type LibraryImportSourceKind,
} from "../../../shared/library-import";
import {
  librarySourceAction,
  librarySourceDescription,
  librarySourceLabel,
} from "./library-import-model";
import { LibraryImportSourceIcon } from "./library-import-presentation";

/**
 * One row per app Nodex imports from, each asking for what that app exports. The rows are
 * returned bare so a Settings section or a dialog lays them out with its own dividers.
 */
export function LibraryImportSourceRows({
  picking,
  onPick,
}: {
  /** The source whose picker is open. */
  readonly picking: LibraryImportSourceKind | null;
  readonly onPick: (kind: LibraryImportSourceKind) => void;
}) {
  const intl = useIntl();
  return LIBRARY_IMPORT_SOURCE_KINDS.map((kind) => (
    <div key={kind} className="flex min-h-12 items-center gap-3 py-2">
      <LibraryImportSourceIcon kind={kind} className="text-token-text-secondary" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-token-text-primary">
          {librarySourceLabel(kind, intl)}
        </span>
        <span className="truncate text-sm text-token-text-secondary">
          {librarySourceDescription(kind, intl)}
        </span>
      </div>
      <NodexButton
        size="toolbar"
        variant="secondary"
        disabled={picking !== null}
        onClick={() => onPick(kind)}
      >
        {picking === kind ? <ActivitySpinnerIcon className="icon-2xs" /> : null}
        {librarySourceAction(kind, intl)}
      </NodexButton>
    </div>
  ));
}
