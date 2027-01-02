import { useIntl } from "@/lib/i18n";
import { XmarkMdIcon } from "@/components/shared/icons/plugin-detail-icons";
import {
  FLOATING_PILL_ACTION_CLASS,
  FLOATING_PILL_QUIET_ACTION_CLASS,
} from "@/components/ui/floating-pill";
import { toastFailure } from "@/lib/failure-toast";
import { cn } from "@/lib/utils";
import { useComposerTipOnScreen } from "@/features/tips/tips-on-screen";
import type { ComposerTip } from "../../thread-stage-types";
import { ComposerFloatingLine, ComposerFloatingLineAction } from "./composer-floating-line";

/** A tip: one sentence above the composer, a way to try it, and a way to put it away. */
export function ComposerTipLine({ tip }: { readonly tip: ComposerTip }) {
  const intl = useIntl();
  useComposerTipOnScreen();
  const { action } = tip;
  return (
    <ComposerFloatingLine data-composer-tip={tip.key} className="pl-1.5">
      <span className="flex h-5 shrink-0 items-center rounded-full bg-[color-mix(in_srgb,var(--color-text-info)_12%,transparent)] px-2 text-xs leading-none font-medium text-info">
        {intl.formatMessage({ id: "tips.badge", defaultMessage: "Tip" })}
      </span>
      <span className="min-w-0 text-pretty">{tip.text}</span>
      <span className="flex shrink-0 items-center gap-0.5">
        {action ? (
          <ComposerFloatingLineAction
            label={action.label}
            pendingLabel={action.pendingLabel}
            run={action.run}
            onError={(cause) => toastFailure(tip.text, cause)}
          />
        ) : null}
        <button
          type="button"
          aria-label={intl.formatMessage({ id: "tips.dismiss", defaultMessage: "Dismiss tip" })}
          className={cn(
            FLOATING_PILL_ACTION_CLASS,
            FLOATING_PILL_QUIET_ACTION_CLASS,
            "flex w-6 items-center justify-center px-0",
          )}
          onClick={tip.dismiss}
        >
          <XmarkMdIcon className="icon-2xs" />
        </button>
      </span>
    </ComposerFloatingLine>
  );
}
