import type { ReactElement } from "react";
import { NodexOptionPicker } from "@/components/ui/dropdown";
import { useIntl } from "@/lib/i18n";
import type { SystemPromptOption } from "../../../../shared/system-prompts";
import { standardSystemPromptTitle } from "../system-prompt-presentation";
import { SystemPromptIcon } from "./system-prompt-icon";

const STANDARD = "";

/** Chooses a system prompt, or the standard one. One that is no longer there reads as standard. */
export function SystemPromptPicker({
  value,
  options,
  onValueChange,
  trigger,
}: {
  readonly value: string | null;
  readonly options: readonly SystemPromptOption[];
  readonly onValueChange: (systemPromptId: string | null) => void;
  /** The button, given the name of what is chosen. */
  readonly trigger: (name: string) => ReactElement;
}) {
  const standard = standardSystemPromptTitle(useIntl());
  const chosen = options.find(({ id }) => id === value);
  return (
    <NodexOptionPicker
      search="none"
      align="end"
      value={chosen?.id ?? STANDARD}
      options={[
        { value: STANDARD, label: standard },
        ...options.map((option) => ({
          value: option.id,
          label: option.prompt.name,
          leftSlot: <SystemPromptIcon option={option} className="icon-xs" />,
          detail: option.prompt.mod?.name,
        })),
      ]}
      onValueChange={(next) => onValueChange(next === STANDARD ? null : next)}
      triggerButton={trigger(chosen?.prompt.name ?? standard)}
    />
  );
}
