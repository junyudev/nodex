import { defineMessage, type IntlShape } from "@/lib/i18n";

export const DEFAULT_MODEL_LABEL = defineMessage({
  id: "instructions.target.defaultModel",
  defaultMessage: "Default model",
});

/** The same floating model choice in standing instructions and Automations. */
export function defaultModelPresentation(intl: IntlShape, modelName?: string) {
  return { label: intl.formatMessage(DEFAULT_MODEL_LABEL), detail: modelName };
}
