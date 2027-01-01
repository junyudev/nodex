import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Words exactly as an Agent receives them. */
export function GuidanceText({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "overflow-x-auto rounded-lg bg-token-foreground/[0.035] px-3 py-2.5 font-mono text-xs leading-relaxed wrap-break-word whitespace-pre-wrap text-token-text-secondary ring-[0.5px] ring-token-border select-text ring-inset",
        className,
      )}
    >
      {children}
    </div>
  );
}
