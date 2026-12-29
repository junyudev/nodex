import type { ReactNode } from "react";
import {
  CodeIcon,
  TextActionBoldIcon,
  TextActionItalicIcon,
  TextActionStrikeIcon,
  TextActionUnderlineIcon,
} from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { defineMessages, useIntl } from "@/lib/i18n";
import { PAGE_TEXT_FORMAT_SHORTCUTS, type PageTextFormat } from "@/lib/page-text-formats";
import { formatAcceleratorLabel } from "../../../shared/command-keybindings";

export const PAGE_TEXT_FORMAT_LABELS = defineMessages({
  bold: { id: "editor.nfmTextActionMenu.bold", defaultMessage: "Bold" },
  italic: { id: "editor.nfmTextActionMenu.italic", defaultMessage: "Italic" },
  underline: { id: "editor.nfmTextActionMenu.underline", defaultMessage: "Underline" },
  strike: { id: "editor.nfmTextActionMenu.strike", defaultMessage: "Strikethrough" },
  code: { id: "editor.nfmTextActionMenu.code", defaultMessage: "Code" },
});

export const PAGE_TEXT_FORMAT_ICONS = {
  bold: TextActionBoldIcon,
  italic: TextActionItalicIcon,
  underline: TextActionUnderlineIcon,
  strike: TextActionStrikeIcon,
  code: CodeIcon,
} as const satisfies Record<PageTextFormat, unknown>;

/** Names a formatting button and the key that does the same, in the title and the body alike. */
export function PageTextFormatTooltip({
  format,
  children,
}: {
  readonly format: PageTextFormat;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <NodexTooltip
      tooltipContent={intl.formatMessage(PAGE_TEXT_FORMAT_LABELS[format])}
      shortcutLabel={formatAcceleratorLabel(
        PAGE_TEXT_FORMAT_SHORTCUTS[format],
        resolveCodexRendererCommandPlatform(),
      )}
      side="top"
      delay={0}
    >
      {children}
    </NodexTooltip>
  );
}
