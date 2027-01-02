import { getIntl } from "@/lib/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  agentRuntimeChoiceKey,
  agentRuntimeComposerChoicesAtom,
  agentRuntimeNewChatChoiceAtom,
  modsLeftOut,
} from "../features/local-conversation/agent-runtime-composer-choices";
import { agentRuntimeModelSelection } from "../../shared/agent-runtime-provider";
import {
  getConcretePersistedAtom,
  preloadPersistedAtom,
  useMaitaiStore,
  type PersistedAtomDefinition,
} from "./maitai";
import { useCodexServiceTierSettings } from "./use-codex-service-tier-settings";
import { launchAgentRuntimeSession } from "./agent-runtime-session-launch";
import { readStartingSystemPrompt } from "./system-prompt-options";

async function hydratedChoice<Value>(
  store: ReturnType<typeof useMaitaiStore>,
  definition: PersistedAtomDefinition<Value>,
): Promise<Value> {
  await preloadPersistedAtom(store, definition);
  const loaded = store.jotaiStore.get(getConcretePersistedAtom(store, definition));
  if (loaded.status !== "ready")
    throw (
      loaded.error ??
      new Error(
        getIntl().formatMessage({
          id: "lib.useAgentRuntimeSessionLaunch.choiceUnavailable",
          defaultMessage: "The chat's Agent choice is not available yet",
        }),
      )
    );
  return loaded.value;
}

/** Reads the Mods the person switched off in a chat, for a message sent from outside it. */
export function useModsLeftOut() {
  const store = useMaitaiStore();
  return useCallback(
    async (sessionId: string) =>
      modsLeftOut(await hydratedChoice(store, agentRuntimeComposerChoicesAtom), sessionId),
    [store],
  );
}

/** Page and Automations launches read the same hydrated choices as the chat Composer. */
export function useAgentRuntimeSessionLaunch() {
  const store = useMaitaiStore();
  const queryClient = useQueryClient();
  const { serviceTierSettings } = useCodexServiceTierSettings();
  return useCallback(
    async (input: Parameters<typeof launchAgentRuntimeSession>[0]) => {
      const [choices, newChatChoice] = await Promise.all([
        hydratedChoice(store, agentRuntimeComposerChoicesAtom),
        hydratedChoice(store, agentRuntimeNewChatChoiceAtom()),
      ]);
      const draft = choices[agentRuntimeChoiceKey.draft(input.sessionId, input.projectId)];
      const selected = input.modelSelection ? undefined : draft?.selection;
      const modelSelection = selected
        ? agentRuntimeModelSelection(
            selected.binding,
            selected.model,
            selected.options,
            selected.maxCreditMultiplier,
          )
        : undefined;
      if (selected && !modelSelection)
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useAgentRuntimeSessionLaunch.modelUnavailable",
            defaultMessage:
              "The selected Agent or model is unavailable. Choose an available Agent model.",
          }),
        );
      return await launchAgentRuntimeSession({
        ...input,
        ...modsLeftOut(choices, input.sessionId),
        modelSelection: input.modelSelection ?? modelSelection ?? undefined,
        interactionMode: input.interactionMode ?? draft?.interactionMode,
        systemPrompt: await readStartingSystemPrompt(
          queryClient,
          input.projectId,
          choices[agentRuntimeChoiceKey.unstarted(input.sessionId)]?.systemPromptId,
        ),
        newChatDefaults: input.newChatDefaults ?? {
          remembered: newChatChoice,
          codexServiceTier: serviceTierSettings.serviceTier,
        },
      });
    },
    [store, queryClient, serviceTierSettings.serviceTier],
  );
}
