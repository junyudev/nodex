import { useIntl } from "@/lib/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ReceiptOptimisticActivity } from "@/lib/receipt-fenced-optimistic-journal";

interface ContentSaveStatusSource {
  getActivity(): ReceiptOptimisticActivity;
  subscribe(listener: () => void): () => void;
}

/**
 * Local projection progress stays beside its content without shifting the editor or View.
 * An acknowledged edit the View already presents is silent while canonical repair catches up.
 */
export function ContentSaveStatus({ source }: { readonly source: ContentSaveStatusSource }) {
  const intl = useIntl();
  const phase = useSyncExternalStore(source.subscribe, () => {
    const activity = source.getActivity();
    if (activity.unknown > 0) return "unconfirmed";
    if (activity.pending > 0) return "saving";
    if (activity.awaitingView > 0) return "updating";
    return "idle";
  });
  const active = phase !== "idle";
  const [delayed, setDelayed] = useState(false);
  if (!active && delayed) setDelayed(false);
  useEffect(() => {
    if (!active) return;
    const timeout = setTimeout(() => setDelayed(true), 1000);
    return () => clearTimeout(timeout);
  }, [active]);
  const label =
    phase === "unconfirmed"
      ? intl.formatMessage({
          id: "components.contentSaveStatus.notConfirmed",
          defaultMessage: "Save not confirmed",
        })
      : active && delayed
        ? phase === "saving"
          ? intl.formatMessage({
              id: "components.contentSaveStatus.saving",
              defaultMessage: "Saving…",
            })
          : intl.formatMessage({
              id: "components.contentSaveStatus.updatingView",
              defaultMessage: "Changes saved. Updating view…",
            })
        : "";
  return (
    <span
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute right-3 bottom-[calc(var(--right-panel-composer-overlay-reserve,0px)+var(--spacing)*2)] z-10 rounded-sm bg-token-main-surface-primary/90 px-1 text-xs text-token-text-secondary empty:hidden"
    >
      {label}
    </span>
  );
}
