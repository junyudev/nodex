import {
  FLOATING_PILL_ACTION_CLASS,
  FLOATING_PILL_CLASS,
  FLOATING_PILL_PRIMARY_ACTION_CLASS,
} from "@/components/ui/floating-pill";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { rememberFocusBeforeTerminal } from "@/lib/terminal-focus";
import { readPreviousWorkbenchFocus } from "@/lib/workbench-focus-landing";
import { useTerminal } from "@/lib/use-terminal";
import type { ReactNode } from "react";

interface TerminalPanelProps {
  terminalId: string;
  cwd: string;
  conversationId?: string | null;
  projectSessionId?: string | null;
  onNewTerminalTab?: () => void;
}

function normalizeCwd(value: string | null | undefined): string | null {
  const trimmedValue = value?.trim();
  return trimmedValue && trimmedValue.length > 0 ? trimmedValue : null;
}

export function TerminalPanel({
  terminalId,
  cwd,
  conversationId,
  projectSessionId,
  onNewTerminalTab,
}: TerminalPanelProps) {
  const intl = useIntl();

  const normalizedCwd = normalizeCwd(cwd);
  if (!normalizedCwd) {
    return (
      <TerminalSurface terminalId={terminalId}>
        <div className="terminal-fallback-surface flex h-full w-full items-center justify-center text-sm text-token-text-secondary">
          {intl.formatMessage({
            id: "board.terminalPanel.unavailable",
            defaultMessage: "Terminal workspace is unavailable",
          })}
        </div>
      </TerminalSurface>
    );
  }

  return (
    <ConnectedTerminalPanel
      terminalId={terminalId}
      cwd={normalizedCwd}
      conversationId={conversationId}
      projectSessionId={projectSessionId}
      onNewTerminalTab={onNewTerminalTab}
    />
  );
}

function ConnectedTerminalPanel({
  terminalId,
  cwd,
  conversationId,
  projectSessionId,
  onNewTerminalTab,
}: TerminalPanelProps) {
  const intl = useIntl();

  const { containerRef, isUnavailable, error, leaseConflict, reconnect, takeOver, kill } =
    useTerminal({
      terminalId,
      cwd,
      conversationId,
      projectSessionId,
      onNewTerminalTab,
    });

  return (
    <TerminalSurface terminalId={terminalId}>
      <div className="h-full w-full ps-4 pt-2 pb-[calc(var(--right-panel-composer-overlay-reserve,0px)+var(--spacing)*3)] tracking-normal">
        {isUnavailable ? (
          <div className="terminal-fallback-surface flex h-full w-full items-center justify-center text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "board.terminalPanel.desktopRequired",
              defaultMessage: "Terminal requires the Electron desktop app",
            })}
          </div>
        ) : (
          <div className="relative h-full w-full overflow-hidden">
            <div ref={containerRef} className="h-full w-full overflow-hidden" />
            {leaseConflict ? (
              <div className="absolute inset-0 flex items-center justify-center bg-token-main-surface-primary/85 px-6 backdrop-blur-sm">
                <div className="max-w-sm text-center">
                  <p className="text-sm font-medium text-token-text-primary">
                    {intl.formatMessage({
                      id: "board.terminalPanel.otherWindow",
                      defaultMessage: "Active in another window",
                    })}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-token-text-secondary">
                    {intl.formatMessage({
                      id: "board.terminalPanel.takeoverDetails",
                      defaultMessage:
                        "This terminal can be viewed here after transferring its interactive lease.",
                    })}
                  </p>
                  <div className="mt-3 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      className="rounded-md bg-token-foreground px-3 py-1.5 text-xs font-medium text-token-main-surface-primary hover:opacity-90"
                      onClick={takeOver}
                    >
                      {intl.formatMessage({
                        id: "board.terminalPanel.takeOver",
                        defaultMessage: "Take over",
                      })}
                    </button>
                    <button
                      type="button"
                      className="rounded-md px-3 py-1.5 text-xs text-token-error-foreground hover:bg-token-error-background"
                      onClick={kill}
                    >
                      {intl.formatMessage({
                        id: "board.terminalPanel.kill",
                        defaultMessage: "Kill terminal",
                      })}
                    </button>
                  </div>
                </div>
              </div>
            ) : error ? (
              <div
                className={cn(
                  FLOATING_PILL_CLASS,
                  "absolute inset-x-3 bottom-3 flex min-h-8 items-center gap-2 py-1 pr-1 pl-3 text-sm text-token-text-primary",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{error}</span>
                <button
                  type="button"
                  className={cn(FLOATING_PILL_ACTION_CLASS, FLOATING_PILL_PRIMARY_ACTION_CLASS)}
                  onClick={reconnect}
                >
                  {intl.formatMessage({
                    id: "board.terminalPanel.restart",
                    defaultMessage: "Restart",
                  })}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </TerminalSurface>
  );
}

function TerminalSurface({ terminalId, children }: { terminalId: string; children: ReactNode }) {
  return (
    <div
      id={`terminal-panel-${terminalId}`}
      data-codex-terminal="true"
      data-nodex-keyboard-scope="terminal"
      data-codex-xterm="true"
      className="app-theme relative flex h-full w-full flex-col"
      onFocus={() => rememberFocusBeforeTerminal(readPreviousWorkbenchFocus())}
      style={{
        backgroundColor: "var(--color-codex-terminal-background)",
        color: "var(--color-codex-terminal-foreground)",
      }}
    >
      <div className="flex-1 overflow-hidden">{children}</div>
    </div>
  );
}
