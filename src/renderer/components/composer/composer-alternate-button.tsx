import type { ComponentType } from "react";
import { NodexTooltip } from "@/components/ui/tooltip";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import {
  formatAcceleratorAriaKeyShortcut,
  formatAcceleratorLabel,
} from "../../../shared/command-keybindings";
import { cn } from "@/lib/utils";
import { COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME } from "./composer-footer-controls";

/** Runs the composer's alternate action, such as starting the work now. */
const ALTERNATE_ACCELERATOR = "CmdOrCtrl+Enter";

/** The composer's alternate action, beside Send; `Cmd/Ctrl+Enter` does the same. */
export function ComposerAlternateButton({
  label,
  icon: Icon,
  disabled,
  onRun,
}: {
  readonly label: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly disabled: boolean;
  readonly onRun: () => void;
}) {
  const platform = resolveCodexRendererCommandPlatform();
  return (
    <NodexTooltip
      tooltipContent={label}
      shortcutLabel={formatAcceleratorLabel(ALTERNATE_ACCELERATOR, platform)}
      side="top"
    >
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={
          formatAcceleratorAriaKeyShortcut(ALTERNATE_ACCELERATOR, platform) ?? undefined
        }
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onRun}
        className={cn(COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME, disabled && "opacity-50")}
      >
        <Icon className="icon-sm" />
      </button>
    </NodexTooltip>
  );
}
