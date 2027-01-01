import type { ComponentType, ReactNode } from "react";
import { COMPOSER_FOOTER_MODE_CHIP_CLASS_NAME } from "@/components/composer/composer-footer-controls";
import { ClearIcon } from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import { NodexTooltip } from "./local-conversation-thread-composer-deps";

/**
 * Something the person turned on for the chat, such as Plan mode. It is in the composer only while
 * it is on: pointing at it shows that a click turns it off.
 */
export function ComposerModeChip({
  icon: Icon,
  label,
  ariaLabel,
  tooltip,
  disabled = false,
  className,
  labelClassName,
  onRemove,
}: {
  readonly icon: ComponentType<{ className?: string }>;
  readonly label: string;
  readonly ariaLabel: string;
  readonly tooltip: ReactNode;
  readonly disabled?: boolean;
  readonly className?: string;
  /** How far the label goes before it is cut short. */
  readonly labelClassName: string;
  readonly onRemove: () => void;
}) {
  return (
    <NodexTooltip
      tooltipContent={tooltip}
      side="top"
      align="center"
      sideOffset={4}
      tooltipBodyClassName="text-center"
    >
      <button
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        className={cn(COMPOSER_FOOTER_MODE_CHIP_CLASS_NAME, className)}
        onClick={onRemove}
      >
        <Icon className="icon-xs shrink-0 group-enabled:group-hover:hidden" />
        <ClearIcon className="icon-xs hidden shrink-0 group-enabled:group-hover:block" />
        <span className={labelClassName}>{label}</span>
      </button>
    </NodexTooltip>
  );
}
