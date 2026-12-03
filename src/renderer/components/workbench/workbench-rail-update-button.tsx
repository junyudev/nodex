import { useState } from "react";
import { ActivitySpinnerIcon, DownloadIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { NodexTooltip } from "@/components/ui/tooltip";
import { summarizeAppUpdateReleaseNotes } from "@/lib/app-update-release-summary";
import { installAppUpdate } from "@/lib/app-update-runtime";
import { useIntl, type IntlShape } from "@/lib/i18n";
import type { AppUpdateStatus } from "@/lib/types";
import { useAppUpdateStatus } from "../../app-providers";
import { WORKBENCH_RAIL_BUTTON_CLASS } from "./workbench-app-rail";

type RailUpdatePhase =
  | { readonly kind: "downloading"; readonly percent: number | null }
  | { readonly kind: "installing" }
  | { readonly kind: "ready" };

/** Updates download on their own; the rail shows one from its download until it installs. */
function resolveRailUpdatePhase(status: AppUpdateStatus): RailUpdatePhase | null {
  switch (status.status) {
    case "available":
      return { kind: "downloading", percent: null };
    case "downloading":
      return { kind: "downloading", percent: status.progressPercent };
    case "downloaded":
      return { kind: "ready" };
    case "installing":
      return { kind: "installing" };
    default:
      return null;
  }
}

const PROGRESS_RADIUS = 6;
const PROGRESS_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RADIUS;

function UpdateProgressRing({ percent }: { readonly percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" fill="none" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r={PROGRESS_RADIUS}
        strokeWidth="2"
        stroke="currentColor"
        opacity={0.3}
      />
      <circle
        cx="8"
        cy="8"
        r={PROGRESS_RADIUS}
        strokeWidth="2"
        strokeLinecap="round"
        stroke="currentColor"
        strokeDasharray={`${((PROGRESS_CIRCUMFERENCE * clamped) / 100).toFixed(2)} ${PROGRESS_CIRCUMFERENCE.toFixed(2)}`}
        className="transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
      />
    </svg>
  );
}

/** The accent disc: a download arrow when ready, else how far the update has come. */
function UpdateDisc({ phase }: { readonly phase: RailUpdatePhase }) {
  return (
    <span className="inline-flex size-6 items-center justify-center rounded-full bg-(--color-background-accent-solid) text-(--color-text-accent-solid)">
      {phase.kind === "ready" ? (
        <DownloadIcon className="size-4" />
      ) : phase.kind === "downloading" && phase.percent !== null ? (
        <UpdateProgressRing percent={phase.percent} />
      ) : (
        <ActivitySpinnerIcon className="size-3.5" />
      )}
    </span>
  );
}

function describeRailUpdate(intl: IntlShape, phase: RailUpdatePhase): string {
  switch (phase.kind) {
    case "ready":
      return intl.formatMessage({
        id: "workbench.railUpdate.ready",
        defaultMessage: "Downloaded · Click to restart and update",
      });
    case "installing":
      return intl.formatMessage({
        id: "workbench.railUpdate.installing",
        defaultMessage: "Installing update…",
      });
    case "downloading":
      if (phase.percent === null) {
        return intl.formatMessage({
          id: "workbench.railUpdate.downloading",
          defaultMessage: "Downloading update…",
        });
      }
      return intl.formatMessage(
        {
          id: "workbench.railUpdate.downloadingPercent",
          defaultMessage: "Downloading update · {percent}",
        },
        { percent: intl.formatNumber(phase.percent / 100, { style: "percent" }) },
      );
  }
}

/** Only an active, visible update owns a restart request. */
export function WorkbenchRailUpdateButton() {
  const status = useAppUpdateStatus();
  const phase = status ? resolveRailUpdatePhase(status) : null;
  if (!status || !phase) return null;
  return <RailUpdateControl status={status} reportedPhase={phase} />;
}

/** Keep one hover and focus target through download, readiness and restart. */
function RailUpdateControl({
  status,
  reportedPhase,
}: {
  status: AppUpdateStatus;
  reportedPhase: RailUpdatePhase;
}) {
  const intl = useIntl();
  const [restartPending, setRestartPending] = useState(false);
  const phase: RailUpdatePhase =
    restartPending && reportedPhase.kind === "ready" ? { kind: "installing" } : reportedPhase;
  const ready = phase.kind === "ready";
  const restart = async () => {
    if (!ready) return;
    setRestartPending(true);
    const installed = await installAppUpdate().catch(() => false);
    if (installed === true) return;
    setRestartPending(false);
    toast.danger(
      intl.formatMessage({
        id: "workbench.railUpdate.restartFailed",
        defaultMessage: "Couldn’t restart to install the update",
      }),
    );
  };

  const version = status.availableVersion?.trim();
  const title = version
    ? intl.formatMessage(
        { id: "workbench.railUpdate.version", defaultMessage: "Nodex {version}" },
        { version },
      )
    : intl.formatMessage({
        id: "workbench.railUpdate.newVersion",
        defaultMessage: "A new version of Nodex",
      });
  const state = describeRailUpdate(intl, phase);
  const restartLabel = intl.formatMessage({
    id: "workbench.railUpdate.restart",
    defaultMessage: "Restart to update",
  });
  const summary = summarizeAppUpdateReleaseNotes(status.releaseNotes);
  return (
    <NodexTooltip
      side="right"
      align="start"
      collisionAvoidance={{ align: "shift" }}
      surface="rich"
      hoverable
      tooltipClassName="overflow-y-auto"
      tooltipContent={
        <div className="flex w-72 max-w-full flex-col gap-2 p-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium text-token-text-primary tabular-nums">
              {title}
            </span>
            <span
              role={phase.kind === "downloading" ? "progressbar" : undefined}
              aria-label={phase.kind === "downloading" ? state : undefined}
              aria-valuenow={
                phase.kind === "downloading" ? (phase.percent ?? undefined) : undefined
              }
              className="text-xs text-token-text-secondary tabular-nums"
            >
              {state}
            </span>
          </div>
          {summary.headline ? (
            <p className="text-sm text-pretty text-token-text-primary">{summary.headline}</p>
          ) : null}
          {summary.highlights.length > 0 ? (
            <ul className="flex flex-col gap-1 text-sm text-token-text-secondary">
              {summary.highlights.map((highlight) => (
                <li key={highlight} className="flex gap-1.5">
                  <span aria-hidden="true">·</span>
                  <span className="line-clamp-2 min-w-0">{highlight}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      }
    >
      <NodexButton
        aria-label={ready ? restartLabel : state}
        aria-disabled={ready ? undefined : true}
        data-rail-update={phase.kind}
        variant="ghostSecondary"
        size="icon"
        className={WORKBENCH_RAIL_BUTTON_CLASS}
        onClick={restart}
      >
        <UpdateDisc phase={phase} />
      </NodexButton>
    </NodexTooltip>
  );
}
