import { useIntl } from "@/lib/i18n";
import { AgentInstanceIcon } from "@/components/shared/icons";
import { NodexSwitch } from "@/components/ui/button";
import { NodexOptionPicker, NodexSettingsDropdownTrigger } from "@/components/ui/dropdown";
import { NodexSettingsRow } from "@/components/ui/settings";
import type { InstructionTarget } from "../../../../shared/agent-instructions-settings";
import {
  defaultChoice,
  fitTargetOptions,
  targetModel,
  type InstructionModelOption,
  type InstructionTargetAgent,
} from "../instruction-catalog";
import { DEFAULT_MODEL_LABEL, defaultModelPresentation } from "@/lib/default-model-presentation";

const SEPARATOR = "\u0000";
const keyOf = (instanceId: string, model: string | null) =>
  `${instanceId}${SEPARATOR}${model ?? ""}`;

function OptionRow({
  option,
  value,
  disabled,
  onChange,
}: {
  readonly option: InstructionModelOption;
  readonly value: string | boolean | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string | boolean | undefined) => void;
}) {
  const intl = useIntl();
  if (option.type === "boolean") {
    return (
      <NodexSettingsRow
        label={option.label}
        description={option.unavailableReason ?? option.description}
      >
        <NodexSwitch
          ariaLabel={option.label}
          checked={value === true}
          disabled={disabled || option.unavailableReason !== undefined}
          onCheckedChange={(checked) => onChange(checked ? true : undefined)}
        />
      </NodexSettingsRow>
    );
  }
  const fallback = intl.formatMessage(
    { id: "instructions.target.optionDefault", defaultMessage: "Default · {choice}" },
    { choice: defaultChoice(option) ?? "" },
  );
  const selected =
    typeof value === "string" ? option.options.find(({ id }) => id === value) : undefined;
  return (
    <NodexSettingsRow label={option.label} description={option.description}>
      <NodexOptionPicker
        search="none"
        align="end"
        value={selected?.id ?? ""}
        disabled={disabled}
        options={[
          { value: "", label: fallback },
          ...option.options.map((choice) => ({
            value: choice.id,
            label: choice.label,
            tooltipText: choice.description,
          })),
        ]}
        onValueChange={(next) => onChange(next === "" ? undefined : next)}
        triggerButton={
          <NodexSettingsDropdownTrigger
            aria-label={option.label}
            disabled={disabled}
            className="min-w-40 justify-between"
          >
            {selected?.label ?? fallback}
          </NodexSettingsDropdownTrigger>
        }
      />
    </NodexSettingsRow>
  );
}

/**
 * Who takes the work: an Agent and model from those that can run now, then that model's own
 * options, such as how hard it thinks. A choice left unset follows the model's default; the
 * Agent's default model takes no options, since delegation chooses that model itself.
 */
export function InstructionTargetRows({
  label,
  description,
  agents,
  target,
  unavailableLabel,
  disabled = false,
  onChange,
}: {
  readonly label: string;
  readonly description?: string;
  readonly agents: readonly InstructionTargetAgent[];
  readonly target: InstructionTarget;
  /** How the current target reads when its Agent can no longer run. */
  readonly unavailableLabel: string;
  readonly disabled?: boolean;
  readonly onChange: (target: InstructionTarget) => void;
}) {
  const intl = useIntl();
  const defaultModel = intl.formatMessage(DEFAULT_MODEL_LABEL);
  const agent = agents.find(({ instanceId }) => instanceId === target.providerInstanceId);
  const model = targetModel(agent, target.model);
  const options = agents.flatMap((candidate) => {
    const fallback = targetModel(candidate, null);
    return [
      {
        group: candidate.label,
        value: keyOf(candidate.instanceId, null),
        ...defaultModelPresentation(intl, fallback?.name),
        searchText: `${candidate.label} ${defaultModel}`,
        leftSlot: (
          <AgentInstanceIcon
            binding={{ driver: candidate.driver, instanceId: candidate.instanceId }}
            className="size-3.5"
          />
        ),
      },
      ...candidate.models.map((entry) => ({
        group: candidate.label,
        value: keyOf(candidate.instanceId, entry.slug),
        label: entry.name,
        searchText: `${candidate.label} ${entry.name} ${entry.slug}`,
        leftSlot: (
          <AgentInstanceIcon
            binding={{ driver: candidate.driver, instanceId: candidate.instanceId }}
            className="size-3.5"
          />
        ),
      })),
    ];
  });
  const current = agent
    ? `${agent.label} · ${target.model === null ? defaultModel : (model?.name ?? target.model)}`
    : unavailableLabel;
  return (
    <>
      <NodexSettingsRow label={label} description={description}>
        <NodexOptionPicker
          search="filter"
          align="end"
          contentWidth="menuWide"
          value={keyOf(target.providerInstanceId, target.model)}
          options={options}
          disabled={disabled}
          searchPlaceholder={intl.formatMessage({
            id: "instructions.target.search",
            defaultMessage: "Search Agents and models",
          })}
          onValueChange={(value) => {
            const [instanceId = "", slug = ""] = value.split(SEPARATOR);
            const nextAgent = agents.find((candidate) => candidate.instanceId === instanceId);
            const nextModel = slug === "" ? null : slug;
            // Options go with a chosen model: delegation picks the default model itself, so
            // options meant for one model could reach another.
            onChange({
              providerInstanceId: instanceId,
              model: nextModel,
              options:
                nextModel === null
                  ? {}
                  : fitTargetOptions(target.options, targetModel(nextAgent, nextModel)),
            });
          }}
          triggerButton={
            <NodexSettingsDropdownTrigger
              aria-label={label}
              disabled={disabled}
              className="min-w-56 justify-between"
            >
              <span className="flex min-w-0 items-center gap-2">
                {agent ? (
                  <AgentInstanceIcon
                    binding={{ driver: agent.driver, instanceId: agent.instanceId }}
                    className="size-3.5"
                  />
                ) : null}
                <span className="truncate">{current}</span>
              </span>
            </NodexSettingsDropdownTrigger>
          }
        />
      </NodexSettingsRow>
      {(target.model === null ? [] : (model?.options ?? [])).map((option) => (
        <OptionRow
          key={option.id}
          option={option}
          value={target.options[option.id]}
          disabled={disabled}
          onChange={(value) => {
            const next = { ...target.options };
            if (value === undefined) delete next[option.id];
            else next[option.id] = value;
            onChange({ ...target, options: next });
          }}
        />
      ))}
    </>
  );
}
