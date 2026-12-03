import { useState, type DragEvent } from "react";
import { useIntl } from "@/lib/i18n";
import { dragCarriesDesktopFiles, libraryImportDrop } from "@/lib/library-import-drop";

/**
 * Accepts one desktop folder or file dropped anywhere on a surface as an import source, and
 * says why when a drop is not one.
 */
export function useLibraryImportSourceDrop(
  onSource: (path: string) => void,
  /** Says why a drop is refused somewhere else, such as a toast, instead of in `refusal`. */
  onRefuse?: (reason: string) => void,
) {
  const intl = useIntl();
  const [dragging, setDragging] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  return {
    dragging,
    refusal,
    handlers: {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragCarriesDesktopFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDragging(false);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!dragCarriesDesktopFiles(event.dataTransfer)) return;
        event.preventDefault();
        setDragging(false);
        const drop = libraryImportDrop(event.dataTransfer);
        if (drop.kind === "source") {
          setRefusal(null);
          onSource(drop.path);
          return;
        }
        const reason =
          drop.kind === "several"
            ? intl.formatMessage({
                id: "libraryImport.drop.several",
                defaultMessage: "Drop one folder or file at a time.",
              })
            : intl.formatMessage({
                id: "libraryImport.drop.unsupported",
                defaultMessage:
                  "Drop a folder, a .zip export, an .enex notebook or a Markdown note.",
              });
        if (onRefuse) onRefuse(reason);
        else setRefusal(reason);
      },
    },
  };
}
