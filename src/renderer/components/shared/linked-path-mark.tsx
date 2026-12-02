import { LinkedPathIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Where a link leads or what links here, beside a file or skill's own name: the first path,
 * a count of the rest, and every path in the tooltip. Agents follow links, so the path is
 * worth seeing but quieter than the name.
 */
export function LinkedPathMark({
  paths,
  label,
  className,
}: {
  /** Paths as people read them, with the home folder shortened. */
  readonly paths: readonly string[];
  /** Names every path, such as "Linked from ~/.codex/AGENTS.md". */
  readonly label: string;
  readonly className?: string;
}) {
  if (paths.length === 0) return null;
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <span
        role="img"
        aria-label={label}
        className={cn(
          "inline-flex min-w-0 items-center gap-1 align-middle text-token-description-foreground",
          className,
        )}
      >
        <LinkedPathIcon />
        {/* Trimmed from the start, so the name the path ends with stays in view. */}
        <span dir="rtl" className="min-w-0 truncate text-left font-mono text-xs">
          <bdi dir="ltr">{paths[0]}</bdi>
        </span>
        {paths.length > 1 ? (
          <span className="shrink-0 text-xs tabular-nums">+{paths.length - 1}</span>
        ) : null}
      </span>
    </NodexTooltip>
  );
}
