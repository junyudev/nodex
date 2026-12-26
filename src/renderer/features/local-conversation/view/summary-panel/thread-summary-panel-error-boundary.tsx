import type { ReactNode } from "react";
import { RenderBoundary, RenderFailureNotice } from "@/components/ui/render-boundary";
import { FormattedMessage } from "@/lib/i18n";
import { CODEX_SUMMARY_PANEL_WIDTH } from "../../../../lib/codex-panel-motion";
import { cn } from "../../../../lib/utils";
import {
  REMOTE_HOSTED_PIP_HOME_SURFACE_ATTRIBUTE,
  REMOTE_HOSTED_PIP_OBSTACLE_ATTRIBUTE,
} from "../../../../../shared/remote-hosted-pip";

/** Keeps a chat readable when its floating summary fails, in the place the summary would take. */
export function ThreadSummaryPanelBoundary({
  children,
  hideImmediately = false,
  mounted,
  open,
  threadId,
}: {
  readonly children: ReactNode;
  readonly hideImmediately?: boolean;
  readonly mounted: boolean;
  readonly open: boolean;
  readonly threadId: string | null;
}) {
  return (
    <RenderBoundary
      resetKey={threadId}
      renderFailure={({ retry }) =>
        mounted && open ? (
          <div className="pointer-events-none absolute top-(--thread-floating-content-top-inset) right-0 bottom-(--thread-floating-content-bottom-inset) z-40">
            <div className="relative flex max-h-full">
              <div className={cn("max-h-full min-h-0 pe-4", hideImmediately && "invisible")}>
                <div
                  {...{
                    [REMOTE_HOSTED_PIP_HOME_SURFACE_ATTRIBUTE]: "thread-summary-panel",
                    [REMOTE_HOSTED_PIP_OBSTACLE_ATTRIBUTE]: "thread-summary-panel",
                  }}
                  className="pointer-events-auto rounded-lg border border-token-border bg-token-main-surface-primary px-4 py-3 text-sm shadow-lg"
                  style={{ width: CODEX_SUMMARY_PANEL_WIDTH }}
                >
                  <RenderFailureNotice className="justify-between" onRetry={retry}>
                    <FormattedMessage
                      id="conversation.threadSummaryPanelErrorBoundary.renderError"
                      defaultMessage="Summary panel couldn't render"
                    />
                  </RenderFailureNotice>
                </div>
              </div>
            </div>
          </div>
        ) : null
      }
    >
      {children}
    </RenderBoundary>
  );
}
