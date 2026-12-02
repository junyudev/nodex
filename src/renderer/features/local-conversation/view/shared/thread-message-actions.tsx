import { type ButtonHTMLAttributes, type ReactNode } from "react";
import { NodexTooltip } from "./thread-message-actions-deps";
import {
  CheckmarkIcon,
  CopyIcon,
  ResponseCopyIcon,
  EditIcon,
  ForkIcon,
} from "../../../../components/shared/icons";
import { useCopyFeedback } from "../../../../lib/use-copy-feedback";
import { cn } from "../../../../lib/utils";
import { getMessageCopyHtml, writeMessageToClipboard } from "./message-clipboard";
import { useIntl } from "@/lib/i18n";
import type { CodexTurnSummary } from "@/lib/types";
import { formatThreadMessageTimestamp } from "./thread-message-timestamp";

const USER_COPY_FEEDBACK_MS = 1500;
const ASSISTANT_COPY_FEEDBACK_MS = 2000;

export const threadMessageActionButtonClassName = `
  border-token-border no-drag cursor-interaction flex items-center
  gap-1 border whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0 disabled:cursor-not-allowed
  disabled:opacity-40 rounded-full electron:rounded-md text-token-text-tertiary
  enabled:hover:bg-token-list-hover-background data-[state=open]:bg-token-list-hover-background
  border-transparent electron:p-1
  flex items-center justify-center p-0.5 select-none
`;

const threadMessageActionButtonActiveClassName = `
  text-token-foreground enabled:hover:bg-token-list-hover-background
  data-[state=open]:bg-token-list-hover-background border-transparent
`;

interface ThreadActionIconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type"
> {
  label: string;
  children: ReactNode;
  active?: boolean;
  state?: "open" | "closed";
  tooltip?: ReactNode;
}

export function ThreadActionIconButton({
  label,
  children,
  active = false,
  className,
  state = "closed",
  tooltip,
  ...props
}: ThreadActionIconButtonProps) {
  const button = (
    <button
      type="button"
      className={cn(
        threadMessageActionButtonClassName,
        active && threadMessageActionButtonActiveClassName,
        className,
      )}
      aria-label={label}
      data-state={state}
      {...props}
    >
      {children}
    </button>
  );

  if (!tooltip) return button;

  return (
    <NodexTooltip tooltipContent={tooltip} side="top" delay={0} sideOffset={2}>
      {button}
    </NodexTooltip>
  );
}

export function ThreadMessageActionRow({
  align,
  className,
  children,
}: {
  align: "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        align === "end"
          ? "mr-1 ms-1 flex items-center gap-2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          : "extension:-translate-x-1.5 electron:-translate-x-1 mt-1.5 flex h-5 items-center justify-start gap-0.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MessageTimestamp({
  sentAtMs,
  nowMs,
  variant = "assistant",
  hoverOnly = false,
  modelSelection,
}: {
  sentAtMs: number | null | undefined;
  nowMs?: number;
  variant?: "assistant" | "user";
  hoverOnly?: boolean;
  modelSelection?: CodexTurnSummary["runtimeModelSelection"];
}) {
  const intl = useIntl();
  const timestampText = formatThreadMessageTimestamp(sentAtMs, nowMs, intl);
  if (timestampText === null) return null;

  const modelDetails =
    modelSelection && [modelSelection.model, modelSelection.effort].filter(Boolean).join(" · ");

  return (
    <span
      className={cn(
        "flex h-full items-center opacity-0 group-hover:opacity-100",
        modelDetails ? "min-w-0 gap-1.5" : "shrink-0",
        variant === "assistant" && "ms-1.5",
        !hoverOnly && "group-focus-within:opacity-100",
      )}
    >
      {modelDetails ? (
        <NodexTooltip tooltipContent={modelDetails} side="top">
          <span className="truncate text-xs text-token-text-tertiary">{modelDetails}</span>
        </NodexTooltip>
      ) : null}
      <span className="shrink-0 whitespace-nowrap text-xs leading-5 text-token-text-tertiary">
        {timestampText}
      </span>
    </span>
  );
}

export function CopyMessageIcon({ className }: { className?: string }) {
  return <CopyIcon className={cn("shrink-0", className ?? "icon-xs electron:icon-sm")} />;
}

export function CopyMessageActionButton({
  text,
  getText,
  html,
  getHtml,
  label,
  copiedLabel,
  tooltipLabel,
  copiedTooltipLabel,
  feedbackMs = ASSISTANT_COPY_FEEDBACK_MS,
  iconClassName,
  responseIcon = false,
  stopPropagation = false,
  className,
}: {
  text?: string;
  getText?: () => string | null;
  html?: string | null;
  getHtml?: () => string | null;
  label?: string;
  copiedLabel?: string;
  tooltipLabel?: string;
  copiedTooltipLabel?: string;
  feedbackMs?: number;
  iconClassName?: string;
  responseIcon?: boolean;
  stopPropagation?: boolean;
  className?: string;
}) {
  const { copied, copy } = useCopyFeedback(feedbackMs);
  const intl = useIntl();
  const copyMessage = intl.formatMessage({
    id: "conversation.threadMessageActions.copyMessage",
    defaultMessage: "Copy message",
  });
  const copiedMessage = intl.formatMessage({
    id: "conversation.threadMessageActions.copied",
    defaultMessage: "Copied",
  });

  const handleCopy = (trigger: HTMLElement) =>
    copy(() => {
      const currentText = getText ? getText() : (text ?? "");
      if (currentText === null) return Promise.resolve(false);
      return writeMessageToClipboard(
        currentText,
        getHtml?.() ?? html ?? getMessageCopyHtml(trigger),
      );
    });

  return (
    <ThreadActionIconButton
      label={copied ? (copiedLabel ?? copiedMessage) : (label ?? copyMessage)}
      tooltip={copied ? (copiedTooltipLabel ?? copiedMessage) : (tooltipLabel ?? copyMessage)}
      className={cn(copied && "text-token-foreground", className)}
      onClick={(event) => {
        if (stopPropagation) {
          event.stopPropagation();
        }
        if (!copied) void handleCopy(event.currentTarget);
      }}
    >
      {copied ? (
        <CheckmarkIcon className={cn("shrink-0", iconClassName ?? "icon-xs electron:icon-sm")} />
      ) : responseIcon ? (
        <ResponseCopyIcon className={cn("shrink-0", iconClassName ?? "icon-xs electron:icon-sm")} />
      ) : (
        <CopyMessageIcon className={iconClassName} />
      )}
    </ThreadActionIconButton>
  );
}

export function EditMessageIcon({ className }: { className?: string }) {
  return <EditIcon className={cn("shrink-0", className ?? "icon-xs electron:icon-sm")} />;
}

export function ForkMessageIcon({ className }: { className?: string }) {
  return <ForkIcon className={cn("shrink-0", className ?? "icon-xs electron:icon-sm")} />;
}

export { ASSISTANT_COPY_FEEDBACK_MS, USER_COPY_FEEDBACK_MS };
