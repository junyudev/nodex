import { systemPromptReceives } from "@/features/instructions/system-prompt-presentation";
import { SystemPromptIcon } from "@/features/instructions/view/system-prompt-icon";
import { FormattedMessage, useIntl, type IntlShape } from "@/lib/i18n";
import type { SystemPromptOption } from "../../../../../shared/system-prompts";
import type { SystemPromptChoice, ThreadFooterModel } from "../../thread-stage-types";
import { ComposerModeChip } from "./composer-mode-chip";

/** What the composer's chat can still choose: a system prompt is settled by its first message. */
export function composerSystemPromptChoice(
  model: Pick<ThreadFooterModel, "isNewThreadTab" | "conversation" | "provider">,
): SystemPromptChoice | null {
  return model.isNewThreadTab && model.conversation === null
    ? (model.provider?.systemPromptChoice ?? null)
    : null;
}

/** What a way into the choice says beside its name: the prompt chosen, or what it leads to. */
export function systemPromptChoiceHint(
  { prompts, selected }: SystemPromptChoice,
  intl: Pick<IntlShape, "formatMessage">,
): string {
  if (selected) return selected.prompt.name;
  return prompts.length > 0
    ? intl.formatMessage({
        id: "systemPrompts.chooseForChat",
        defaultMessage: "Choose one for this chat",
      })
    : intl.formatMessage({
        id: "systemPrompts.writeForChat",
        defaultMessage: "Write one for this chat",
      });
}

/** The system prompt the chat will start with; removing it leaves the standard one. */
export function ComposerSystemPromptChip({
  option,
  fromProject,
  disabled,
  onRemove,
}: {
  readonly option: SystemPromptOption;
  /** Whether it is there because the person starts the Project's chats with it. */
  readonly fromProject: boolean;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  const { prompt } = option;
  return (
    <ComposerModeChip
      icon={<SystemPromptIcon option={option} className="icon-xs" />}
      label={prompt.name}
      ariaLabel={intl.formatMessage(
        {
          id: "systemPrompts.removeFromChat",
          defaultMessage: "Remove system prompt {name}",
        },
        { name: prompt.name },
      )}
      tooltip={
        <span className="flex flex-col">
          <span>{prompt.name}</span>
          <span className="text-token-description-foreground">
            {systemPromptReceives(prompt, intl)}
          </span>
          {fromProject ? (
            <span className="text-token-description-foreground">
              <FormattedMessage
                id="systemPrompts.fromProject"
                defaultMessage="You start this project’s chats with it"
              />
            </span>
          ) : null}
        </span>
      }
      disabled={disabled}
      className="min-w-0"
      // Its name gives way first: to a narrow composer, and to a message that shares its line.
      labelClassName="max-w-32 min-w-0 truncate @max-xl/composer-footer:max-w-20 @max-lg/composer-footer:hidden in-data-[composer-layout=single-line]:hidden"
      onRemove={onRemove}
    />
  );
}
