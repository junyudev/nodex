import { useState, type ReactNode } from "react";
import {
  FLOATING_PILL_ACTION_CLASS,
  FLOATING_PILL_CLASS,
  FLOATING_PILL_PRIMARY_ACTION_CLASS,
} from "@/components/ui/floating-pill";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { cn } from "@/lib/utils";

/**
 * One line said above a docked composer that does not hold it: a tip, or why the chat is off its
 * reader's list. A notice is a tab on the composer because it holds the composer; this holds
 * nothing, so it floats clear of it, over whatever scrolls beneath.
 */
export function ComposerFloatingLine({
  children,
  className,
  ...attributes
}: {
  readonly children: ReactNode;
  readonly className?: string;
} & Record<`data-${string}`, string>) {
  return (
    <div
      {...attributes}
      role="status"
      className="flex w-full animate-in justify-center duration-300 ease-[cubic-bezier(.23,1,.32,1)] fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
    >
      <div
        className={cn(
          FLOATING_PILL_CLASS,
          "flex min-h-8 max-w-full min-w-0 items-center gap-2 p-1 text-size-chat-sm leading-5 text-token-text-secondary select-none",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** What a line offers to do. It waits for the work, so a second press can't start it twice. */
export function ComposerFloatingLineAction({
  label,
  pendingLabel = label,
  run,
  onError,
}: {
  readonly label: string;
  readonly pendingLabel?: string;
  readonly run: () => unknown;
  readonly onError: (cause: unknown) => void;
}) {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      aria-busy={pending || undefined}
      className={cn(FLOATING_PILL_ACTION_CLASS, FLOATING_PILL_PRIMARY_ACTION_CLASS)}
      onClick={() => {
        setPending(true);
        void runWithCleanup(async () => void (await run()), {
          onError,
          cleanup: () => setPending(false),
        });
      }}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
