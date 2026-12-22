import type { FileDiffMetadata } from "@pierre/diffs/react";
import { NodexTooltip } from "../../../../../components/ui/tooltip";
import { cn } from "../../../../../lib/utils";
import { summarizeUnifiedDiffChanges } from "../../../../../lib/unified-diff-summary";
import { basename } from "@/lib/file-path";
export {
  basename,
  normalizePathSegments,
  normalizeSlashes,
  resolveOpenPath,
  stripPatchPrefix,
} from "@/lib/file-path";

export interface DiffSummary {
  additions: number;
  deletions: number;
}

export function summarizeFileDiffMetadata(fileDiff: FileDiffMetadata): DiffSummary {
  return fileDiff.hunks.reduce(
    (summary, hunk) => ({
      additions: summary.additions + hunk.additionLines,
      deletions: summary.deletions + hunk.deletionLines,
    }),
    { additions: 0, deletions: 0 },
  );
}

export function summarizeDiff(diffText: string | undefined): DiffSummary {
  return summarizeUnifiedDiffChanges(diffText);
}

export function DiffStats({
  additions,
  deletions,
  className,
  showZero = false,
}: DiffSummary & {
  className?: string;
  showZero?: boolean;
}) {
  if (!showZero && additions === 0 && deletions === 0) return null;

  return (
    <span
      data-thread-find-skip="true"
      className={cn(
        "inline-flex items-center gap-1 disambiguated-digits tabular-nums tracking-tight",
        className,
      )}
    >
      <span className="flex shrink-0 items-center text-token-git-decoration-added-resource-foreground">
        +{additions}
      </span>
      <span className="flex shrink-0 items-center text-token-git-decoration-deleted-resource-foreground">
        -{deletions}
      </span>
    </span>
  );
}

export function FilenameButton({
  displayPath,
  onOpen,
  dataState,
  className,
}: {
  displayPath: string;
  onOpen: ((intent?: FilenameOpenIntent) => void) | null;
  dataState?: "open" | "closed";
  className: string;
}) {
  const button = (
    <button
      type="button"
      className={className}
      onClick={(event) => {
        event.stopPropagation();
        onOpen?.(
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ? "external" : "primary",
        );
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen?.("durable");
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        onOpen?.("external");
      }}
      data-state={dataState}
      disabled={!onOpen}
    >
      {basename(displayPath)}
    </button>
  );

  return (
    <NodexTooltip
      tooltipContent={<span className="font-mono">{displayPath}</span>}
      side="top"
      delay={0}
      tooltipBodyClassName="font-mono text-xs leading-4"
    >
      {button}
    </NodexTooltip>
  );
}

export type FilenameOpenIntent = "primary" | "durable" | "external";
