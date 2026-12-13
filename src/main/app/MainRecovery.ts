import type { AutomaticRestartCause, AutomaticRestartNotice } from "../../shared/app-startup";

/**
 * A runtime failure restarts Nodex on its own instead of waiting behind a dialog. The restart
 * carries content-free facts about the failure to the next process as one command-line switch,
 * so the budget and the notice survive even when the Profile cannot record diagnostics.
 */
const SWITCH = "--nodex-automatic-restart";
const TOKEN = /^(\d+):(\d+):(\d+):(service|protocol|runtime):([0-9a-f-]{36})$/u;

/** Automatic restarts allowed inside one window before Nodex stops and asks the person. */
export const MAX_AUTOMATIC_RESTARTS = 3;
export const AUTOMATIC_RESTART_WINDOW_MS = 10 * 60_000;

export interface AutomaticRestart {
  readonly incidentId: string;
  readonly occurredAtMs: number;
  readonly cause: AutomaticRestartCause;
  /** Automatic restarts since `windowStartedAtMs`, including this one. */
  readonly restarts: number;
  readonly windowStartedAtMs: number;
}

export const readAutomaticRestart = (argv: readonly string[]): AutomaticRestart | null => {
  const prefix = `${SWITCH}=`;
  const value = argv.findLast((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  const match = value ? TOKEN.exec(value) : null;
  if (!match) return null;
  const [, restarts, windowStartedAtMs, occurredAtMs, cause, incidentId] = match;
  return {
    restarts: Number(restarts),
    windowStartedAtMs: Number(windowStartedAtMs),
    occurredAtMs: Number(occurredAtMs),
    cause: cause as AutomaticRestartCause,
    incidentId: incidentId!,
  };
};

/** Null once the budget is spent: repeated failures need the person, not another restart. */
export const nextAutomaticRestart = (
  previous: AutomaticRestart | null,
  failure: {
    readonly incidentId: string;
    readonly occurredAtMs: number;
    readonly cause: AutomaticRestartCause;
  },
): AutomaticRestart | null => {
  const continuesWindow =
    previous !== null &&
    failure.occurredAtMs >= previous.windowStartedAtMs &&
    failure.occurredAtMs - previous.windowStartedAtMs < AUTOMATIC_RESTART_WINDOW_MS;
  const restarts = continuesWindow ? previous.restarts + 1 : 1;
  if (restarts > MAX_AUTOMATIC_RESTARTS) return null;
  return {
    ...failure,
    restarts,
    windowStartedAtMs: continuesWindow ? previous.windowStartedAtMs : failure.occurredAtMs,
  };
};

/** Arguments for a replacement process, without facts about an earlier automatic restart. */
export const withoutAutomaticRestart = (argv: readonly string[]): string[] =>
  argv.slice(1).filter((argument) => !argument.startsWith(`${SWITCH}=`));

/** Arguments for the replacement process: the current ones with this restart's facts. */
export const automaticRestartArguments = (
  argv: readonly string[],
  restart: AutomaticRestart,
): string[] => [
  ...withoutAutomaticRestart(argv),
  `${SWITCH}=${restart.restarts}:${restart.windowStartedAtMs}:${restart.occurredAtMs}:${restart.cause}:${restart.incidentId}`,
];

export const automaticRestartNotice = (restart: AutomaticRestart): AutomaticRestartNotice => ({
  incidentId: restart.incidentId,
  occurredAt: new Date(restart.occurredAtMs).toISOString(),
  cause: restart.cause,
});
