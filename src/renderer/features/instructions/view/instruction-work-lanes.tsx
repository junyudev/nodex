import { useIntl } from "@/lib/i18n";
import { AgentInstanceIcon, CloseIcon } from "@/components/shared/icons";
import { CheckmarkIcon } from "@/components/shared/icons/customize-action-icons";
import { PlusMdIcon } from "@/components/shared/icons/plugin-detail-icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
  NodexSettingsDropdownTrigger,
} from "@/components/ui/dropdown";
import { NodexSettingsRow, NodexSettingsStackedRow } from "@/components/ui/settings";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  INSTRUCTION_WORK_KINDS,
  type InstructionAudience,
  type InstructionWork,
  type InstructionWorkAssignment,
} from "../../../../shared/agent-instructions-settings";
import type { InstructionTargetAgent } from "../instruction-catalog";
import { WORK_KIND_HINTS, WORK_KIND_LABELS, workOf } from "../instruction-presentation";

const CHIP_CLASS =
  "flex h-6 cursor-interaction items-center rounded-md px-2 text-sm outline-hidden ring-[0.5px] ring-token-border ring-inset hover:bg-token-foreground/5 focus-visible:bg-token-foreground/10 disabled:cursor-default disabled:hover:bg-transparent";

/**
 * One assignment's kinds of work as chips. Clicking a chip moves it to the other lane, so the
 * two lanes always split the work between the two Agents; the add menu brings in a kind
 * neither lane names yet.
 */
function WorkLane({
  label,
  description,
  assignment,
  work,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly assignment: InstructionWorkAssignment;
  readonly work: InstructionWork;
  readonly disabled: boolean;
  readonly onChange: (work: InstructionWork) => void;
}) {
  const intl = useIntl();
  const other: InstructionWorkAssignment = assignment === "hand-off" ? "keep" : "hand-off";
  const kinds = workOf(work, assignment);
  const unassigned = INSTRUCTION_WORK_KINDS.filter((kind) => work[kind] === undefined);
  const moveHint = intl.formatMessage(
    {
      id: "instructions.work.moveHint",
      defaultMessage: "{assignment, select, keep {Hand it off instead} other {Keep it instead}}",
    },
    { assignment },
  );
  return (
    <NodexSettingsStackedRow label={label} description={description}>
      <div className="flex flex-wrap gap-1.5">
        {kinds.map((kind) => (
          <NodexTooltip
            key={kind}
            tooltipContent={`${intl.formatMessage(WORK_KIND_HINTS[kind])} · ${moveHint}`}
          >
            <span className="group/chip relative flex">
              <button
                type="button"
                disabled={disabled}
                className={cn(CHIP_CLASS, "pe-6 text-token-foreground")}
                onClick={() => onChange({ ...work, [kind]: other })}
              >
                {intl.formatMessage(WORK_KIND_LABELS[kind])}
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label={intl.formatMessage(
                  { id: "instructions.work.remove", defaultMessage: "Don’t mention {work}" },
                  { work: intl.formatMessage(WORK_KIND_LABELS[kind]) },
                )}
                className="absolute inset-y-0 end-0 flex w-5.5 cursor-interaction items-center justify-center rounded-e-md text-token-description-foreground outline-hidden hover:text-token-foreground disabled:hidden"
                onClick={() => {
                  const next = { ...work };
                  delete next[kind];
                  onChange(next);
                }}
              >
                <CloseIcon className="icon-xxs" />
              </button>
            </span>
          </NodexTooltip>
        ))}
        {unassigned.length === 0 || disabled ? null : (
          <NodexDropdownMenu
            align="end"
            triggerButton={
              <button
                type="button"
                aria-label={intl.formatMessage(
                  { id: "instructions.work.add", defaultMessage: "Add to {lane}" },
                  { lane: label },
                )}
                className={cn(
                  CHIP_CLASS,
                  "w-6 justify-center px-0 text-token-description-foreground",
                )}
              >
                <PlusMdIcon className="icon-2xs" />
              </button>
            }
          >
            {unassigned.map((kind) => (
              <NodexDropdownItem
                key={kind}
                subText={intl.formatMessage(WORK_KIND_HINTS[kind])}
                onSelect={() => onChange({ ...work, [kind]: assignment })}
              >
                {intl.formatMessage(WORK_KIND_LABELS[kind])}
              </NodexDropdownItem>
            ))}
          </NodexDropdownMenu>
        )}
      </div>
    </NodexSettingsStackedRow>
  );
}

export function InstructionWorkLanes({
  agentLabel,
  work,
  disabled,
  onChange,
}: {
  readonly agentLabel: string;
  readonly work: InstructionWork;
  readonly disabled: boolean;
  readonly onChange: (work: InstructionWork) => void;
}) {
  const intl = useIntl();
  return (
    <>
      <WorkLane
        label={intl.formatMessage({
          id: "instructions.work.handOffLane",
          defaultMessage: "Hands off",
        })}
        description={intl.formatMessage(
          {
            id: "instructions.work.handOffLaneDescription",
            defaultMessage: "Work given to {agent}",
          },
          { agent: agentLabel },
        )}
        assignment="hand-off"
        work={work}
        disabled={disabled}
        onChange={onChange}
      />
      <WorkLane
        label={intl.formatMessage({ id: "instructions.work.keepLane", defaultMessage: "Keeps" })}
        description={intl.formatMessage({
          id: "instructions.work.keepLaneDescription",
          defaultMessage: "Work the Agent directing it does itself",
        })}
        assignment="keep"
        work={work}
        disabled={disabled}
        onChange={onChange}
      />
    </>
  );
}

/** Which Agents receive an instruction: all of them, or the ones ticked. */
export function InstructionAudienceRow({
  agents,
  audience,
  onChange,
}: {
  readonly agents: readonly InstructionTargetAgent[];
  readonly audience: InstructionAudience;
  readonly onChange: (audience: InstructionAudience) => void;
}) {
  const intl = useIntl();
  const all = intl.formatMessage({ id: "instructions.audience.all", defaultMessage: "All Agents" });
  const chosen = audience === "all" ? [] : audience;
  const removed = intl.formatMessage({
    id: "instructions.audience.removed",
    defaultMessage: "An Agent that’s no longer set up",
  });
  // A chosen Agent that is no longer set up still narrows who receives the instruction.
  const listed = [
    ...agents.map((agent) => ({ ...agent, missing: false })),
    ...chosen
      .filter((instanceId) => !agents.some((agent) => agent.instanceId === instanceId))
      .map((instanceId) => ({ instanceId, driver: "", label: removed, missing: true })),
  ];
  const names = listed
    .filter(({ instanceId }) => chosen.includes(instanceId))
    .map(({ label }) => label);
  const label = intl.formatMessage({
    id: "instructions.audience.label",
    defaultMessage: "Sent to",
  });
  /** Ticking narrows the audience; only All Agents widens it, so the last tick stays. */
  const toggle = (instanceId: string) => {
    if (audience === "all") return onChange([instanceId]);
    if (!audience.includes(instanceId)) return onChange([...audience, instanceId]);
    if (audience.length > 1) onChange(audience.filter((id) => id !== instanceId));
  };
  return (
    <NodexSettingsRow
      label={label}
      description={intl.formatMessage({
        id: "instructions.audience.description",
        defaultMessage: "Keep All Agents unless one of them needs different guidance",
      })}
    >
      <NodexDropdownMenu
        align="end"
        triggerButton={
          <NodexSettingsDropdownTrigger aria-label={label} className="min-w-40 justify-between">
            <span className="truncate">
              {audience === "all"
                ? all
                : new Intl.ListFormat(intl.locale, { style: "narrow" }).format(names)}
            </span>
          </NodexSettingsDropdownTrigger>
        }
      >
        <NodexDropdownItem
          closeOnClick={false}
          rightSlot={audience === "all" ? <CheckmarkIcon className="icon-xs" /> : null}
          onSelect={() => onChange("all")}
        >
          {all}
        </NodexDropdownItem>
        <NodexDropdownSeparator />
        {listed.map((agent) => (
          <NodexDropdownItem
            key={agent.instanceId}
            closeOnClick={false}
            disabled={
              audience !== "all" && audience.length === 1 && audience[0] === agent.instanceId
            }
            leftSlot={
              agent.missing ? null : (
                <AgentInstanceIcon
                  binding={{ driver: agent.driver, instanceId: agent.instanceId }}
                  className="size-4"
                />
              )
            }
            rightSlot={
              chosen.includes(agent.instanceId) ? <CheckmarkIcon className="icon-xs" /> : null
            }
            onSelect={() => toggle(agent.instanceId)}
          >
            {agent.label}
          </NodexDropdownItem>
        ))}
      </NodexDropdownMenu>
    </NodexSettingsRow>
  );
}
