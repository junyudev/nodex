import { resolveRendererTransport } from "../../../../lib/renderer-transport";
import { agentDefinition } from "../../../../../shared/agents/registry";
import {
  skipToken,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComposerPredictionResult } from "../../../../../shared/composer-prediction";
import { recordProductEvent } from "../../../../lib/product-analytics";
import { isHostedChat } from "../../../../lib/hosted-chat";
import { analyticsCode, analyticsModelName } from "../../../../../shared/product-analytics/names";
import { useConversationRuntimeOverride } from "../../conversation-runtime";
import { runConversationOperation } from "../../local-conversation-operations";
import {
  composerPredictionAvailabilityOptions,
  useComposerPredictionSettings,
} from "../../composer-prediction-settings";
import type { ComposerPredictionInteraction } from "./composer-prediction-plugin";

export interface ComposerPredictionSubmission {
  readonly prediction: ComposerPredictionResult;
  readonly accepted: boolean;
  readonly acceptedText?: string;
}

const reportInteraction = (
  prediction: ComposerPredictionResult,
  action: string,
  edited?: boolean,
) =>
  recordProductEvent({
    name: "composer_prediction_interaction",
    properties: {
      action,
      ...(edited === undefined ? {} : { edited }),
      trigger: analyticsCode(prediction.generationTrigger),
      model: analyticsModelName(prediction.model),
    },
  });

const composerPredictionKey = (
  hostId: string,
  binding: readonly [threadId: string | null, latestTurnId: string | null, native: boolean] | null,
) => ["composer_prediction", hostId, binding] as const;

async function requestComposerPrediction({
  queryKey: [, hostId, binding],
  signal,
}: QueryFunctionContext<ReturnType<typeof composerPredictionKey>>) {
  const [threadId, latestTurnId, native] = binding ?? [];
  if (!threadId || !latestTurnId) return null;
  signal.throwIfAborted();
  const result = await runConversationOperation("codex:composer-prediction:request", {
    hostId,
    threadId,
    latestTurnId,
    generationTrigger: "catch-up",
    ...(native ? { nativeSuggestion: true } : {}),
  });
  signal.throwIfAborted();
  return result;
}

/** Catch-up shares the execution owner's cache with background completion. */
export function useComposerPrediction({
  driver,
  hostId,
  threadId,
  latestTurnId,
  eligible,
  connected,
}: {
  readonly driver?: string;
  readonly hostId: string;
  readonly threadId: string | null;
  readonly latestTurnId: string | null;
  readonly eligible: boolean;
  readonly connected: boolean;
}) {
  const override = useConversationRuntimeOverride();
  const queryClient = useQueryClient();
  const preference = useComposerPredictionSettings();
  const enabledPreference =
    !preference.isLoading && !preference.error && preference.settings.enabled;
  // Direct Gateway conversations have no Runtime override and use prediction forks.
  const provider = driver ?? override?.kind;
  const strategy = provider ? agentDefinition(provider).capabilities.predictions : "fork";
  const native = strategy === "native";
  const allowed = eligible && !isHostedChat() && strategy !== undefined && threadId !== null;
  const availability = useQuery({
    ...composerPredictionAvailabilityOptions(hostId),
    enabled: allowed && enabledPreference && !native,
    staleTime: Infinity,
    refetchOnWindowFocus: true,
  });
  const available = native || availability.data?.enabled === true;
  const target = JSON.stringify([hostId, threadId, latestTurnId]);
  const [suppressedTarget, setSuppressedTarget] = useState<string | null>(null);
  const interactionRef = useRef<{
    readonly target: string;
    readonly interaction: ComposerPredictionInteraction;
  } | null>(null);
  const shownId = useRef<string | null>(null);
  const acceptedId = useRef<string | null>(null);
  const activeTarget =
    allowed &&
    enabledPreference &&
    available &&
    connected &&
    latestTurnId !== null &&
    suppressedTarget !== target;
  const request = useQuery({
    queryKey: composerPredictionKey(hostId, activeTarget ? [threadId, latestTurnId, native] : null),
    queryFn: activeTarget ? requestComposerPrediction : skipToken,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    networkMode: "always",
    refetchOnWindowFocus: true,
  });
  useLayoutEffect(() => {
    if (!activeTarget) return;
    return resolveRendererTransport().subscribeComposerPredictionChanges((changed) => {
      if (changed !== threadId) return;
      // Cancel even an initial empty read racing the post-result notification.
      void queryClient.resetQueries({
        queryKey: composerPredictionKey(hostId, [threadId, latestTurnId, native]),
        exact: true,
      });
    });
  }, [activeTarget, hostId, threadId, latestTurnId, native, queryClient]);
  useEffect(() => {
    if (enabledPreference) return;
    queryClient.removeQueries({ queryKey: ["composer_prediction_availability", hostId] });
    queryClient.removeQueries({ queryKey: ["composer_prediction", hostId] });
    interactionRef.current = null;
  }, [enabledPreference, hostId, queryClient]);

  const onInteraction = useCallback(
    (interaction: ComposerPredictionInteraction) => {
      if (interaction.prediction.sourceTurnId !== latestTurnId) return;
      if (interaction.action === "dismissed" && threadId && latestTurnId) {
        setSuppressedTarget(target);
        interactionRef.current = null;
        reportInteraction(interaction.prediction, "dismissed");
        void runConversationOperation("composer-prediction:dismiss", {
          hostId,
          threadId,
          sourceTurnId: latestTurnId,
        }).catch((error) => console.debug("Could not dismiss prediction", error));
        return;
      }
      const previous = interactionRef.current;
      if (
        previous?.target !== target ||
        previous.interaction.prediction.id !== interaction.prediction.id ||
        interaction.action === "accepted"
      )
        interactionRef.current = { target, interaction };
      if (interaction.action === "shown") {
        if (shownId.current === interaction.prediction.id) return;
        shownId.current = interaction.prediction.id;
      } else {
        if (acceptedId.current === interaction.prediction.id) return;
        acceptedId.current = interaction.prediction.id;
      }
      reportInteraction(interaction.prediction, interaction.action);
    },
    [latestTurnId, target, hostId, threadId],
  );

  const beforeSubmit = useCallback((): ComposerPredictionSubmission | null => {
    if (!allowed || !enabledPreference || !available || latestTurnId === null) return null;
    setSuppressedTarget(target);
    const record = interactionRef.current;
    const interaction = record?.target === target ? record.interaction : null;
    if (!interaction || interaction.prediction.sourceTurnId !== latestTurnId) return null;
    interactionRef.current = null;
    if (interaction.action === "shown") reportInteraction(interaction.prediction, "ignored");
    return {
      prediction: interaction.prediction,
      accepted: interaction.action === "accepted",
      acceptedText: interaction.acceptedText,
    };
  }, [allowed, available, enabledPreference, latestTurnId, target]);

  const recordSubmitted = useCallback(
    (submission: ComposerPredictionSubmission | null, submittedText: string) => {
      if (!submission) return;
      const edited =
        submission.accepted && submission.acceptedText !== undefined
          ? submittedText !== submission.acceptedText
          : undefined;
      if (submission.accepted) reportInteraction(submission.prediction, "submitted", edited);
      recordProductEvent({
        name: "composer_prediction_submitted",
        properties: {
          accepted: submission.accepted,
          ...(edited === undefined ? {} : { edited }),
          trigger: analyticsCode(submission.prediction.generationTrigger),
        },
      });
    },
    [],
  );

  const prediction =
    activeTarget && request.data?.sourceTurnId === latestTurnId ? request.data : null;
  return { prediction, onInteraction, beforeSubmit, recordSubmitted };
}
