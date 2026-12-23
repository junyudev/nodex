import type { ReactNode } from "react";
import { IconGlyph } from "./icon-glyph";

interface StepMarkIconProps {
  readonly className?: string;
}

function StepMarkGlyph({ className, children }: StepMarkIconProps & { children: ReactNode }) {
  return (
    <IconGlyph size={14} viewBox="0 0 14 14" className={className}>
      {children}
    </IconGlyph>
  );
}

const ring = <circle cx="7" cy="7" r="5.9" stroke="currentColor" strokeWidth="1.2" />;

export function StepDoneIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      <circle cx="7" cy="7" r="6.5" fill="currentColor" />
      {/* Black cuts the check out of the silhouette. */}
      <path
        d="M4.3 7.2l1.9 1.9 3.6-4"
        stroke="black"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </StepMarkGlyph>
  );
}

/** Drawn to turn inside an `ActivitySpinnerIcon`. */
export function StepRunningIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      <circle cx="7" cy="7" r="5.9" stroke="currentColor" strokeWidth="1.3" opacity="0.2" />
      <path
        d="M7 1.1A5.9 5.9 0 0 1 12.9 7"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </StepMarkGlyph>
  );
}

export function StepWaitingIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      {ring}
      <circle cx="7" cy="7" r="2" fill="currentColor" />
    </StepMarkGlyph>
  );
}

export function StepStoppedIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      {ring}
      <path d="M4.7 7h4.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </StepMarkGlyph>
  );
}

export function StepFailedIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      {ring}
      <path
        d="M5.2 5.2l3.6 3.6m0-3.6L5.2 8.8"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </StepMarkGlyph>
  );
}

export function StepPendingIcon(props: StepMarkIconProps) {
  return (
    <StepMarkGlyph {...props}>
      <circle
        cx="7"
        cy="7"
        r="5.9"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeDasharray="2.3 2.33"
      />
    </StepMarkGlyph>
  );
}
