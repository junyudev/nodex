import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { NodexSwitchTrack } from "./button";
import { NodexMenuRowContent, nodexMenuRowClassName } from "./menu-row";

/** A row of an editor's settings that turns one thing on or off, with what it means right now. */
export function MenuSwitchRow({
  icon,
  label,
  value,
  checked,
  disabled = false,
  onToggle,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value?: string | null;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        nodexMenuRowClassName,
        "group w-full enabled:hover:bg-token-list-hover-background enabled:focus-visible:bg-token-list-hover-background disabled:opacity-50",
      )}
    >
      <NodexMenuRowContent
        leading={icon}
        labelClassName="flex items-center gap-3"
        trailing={<NodexSwitchTrack checked={checked} size="compact" />}
      >
        <span className="shrink-0">{label}</span>
        {value ? (
          <span className="min-w-0 flex-1 truncate text-right text-token-description-foreground">
            {value}
          </span>
        ) : null}
      </NodexMenuRowContent>
    </button>
  );
}
