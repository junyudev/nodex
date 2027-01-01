import { InstructionsIcon } from "@/components/shared/icons";
import {
  systemPromptReceives,
  systemPromptTitle,
} from "@/features/instructions/system-prompt-presentation";
import { useIntl, type IntlShape } from "@/lib/i18n";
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
  if (selected) return systemPromptTitle(selected, intl);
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

/** The person's system prompt the chat will start with; removing it leaves the standard one. */
export function ComposerSystemPromptChip({
  prompt,
  disabled,
  onRemove,
}: {
  readonly prompt: NonNullable<SystemPromptChoice["selected"]>;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  const title = systemPromptTitle(prompt, intl);
  return (
    <ComposerModeChip
      icon={InstructionsIcon}
      label={title}
      ariaLabel={intl.formatMessage(
        {
          id: "systemPrompts.removeFromChat",
          defaultMessage: "Remove system prompt {name}",
        },
        { name: title },
      )}
      tooltip={
        <span className="flex flex-col">
          <span>{title}</span>
          <span className="text-token-description-foreground">
            {systemPromptReceives(prompt, intl)}
          </span>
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
