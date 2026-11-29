import { observeMainSettings } from "../../lib/observe-main-settings";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  ComposerPredictionSettingsSchema,
  DEFAULT_COMPOSER_PREDICTION_SETTINGS,
  type ComposerPredictionSettings,
} from "../../../shared/composer-prediction-settings";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import {
  createLatestReturnedValueOwner,
  type LatestReturnedValueOwner,
} from "../../lib/latest-returned-value-owner";
import {
  defineRendererCommand,
  invokePlainCommandWithTrace,
  invokeRendererQuery,
} from "../../lib/renderer-command";
import { runConversationOperation } from "./local-conversation-operations";
import { resolveRendererTransport } from "../../lib/renderer-transport";

type ComposerPredictionAvailabilityKey = readonly ["composer_prediction_availability", string];

function readComposerPredictionAvailability({
  queryKey: [, hostId],
}: QueryFunctionContext<ComposerPredictionAvailabilityKey>) {
  return runConversationOperation("codex:composer-prediction:availability", hostId);
}

export const composerPredictionAvailabilityOptions = (hostId: string) =>
  queryOptions({
    queryKey: ["composer_prediction_availability", hostId],
    queryFn: readComposerPredictionAvailability,
    gcTime: 0,
    retry: false,
    networkMode: "always",
  });

const queryKey = ["settings", "composerPredictions"] as const;
const updateCommand = defineRendererCommand({
  key: "composer_predictions_settings.update",
  channel: "settings:composer-predictions:update",
  authority: "main",
  owner: "composer-prediction-settings",
  protocol: { kind: "returned_value" },
});

let owners = new WeakMap<QueryClient, LatestReturnedValueOwner<ComposerPredictionSettings>>();

/** One Profile preference projection per renderer query owner; Main owns persistence and inference. */
export function composerPredictionSettingsOwnerFor(queryClient: QueryClient) {
  const existing = owners.get(queryClient);
  if (existing) return existing;
  const owner = createLatestReturnedValueOwner({
    initialValue: DEFAULT_COMPOSER_PREDICTION_SETTINGS,
    equals: (left, right) => left.enabled === right.enabled,
    operationId: () => createBoundedOperationId("renderer.composer-prediction-settings.update"),
    project: (_current, desired: ComposerPredictionSettings) => desired,
    port: {
      read: async () =>
        ComposerPredictionSettingsSchema.parse(
          await invokeRendererQuery("settings:composer-predictions:get"),
        ),
      update: async (desired, trace) =>
        ComposerPredictionSettingsSchema.parse(
          await invokePlainCommandWithTrace(updateCommand, trace, desired),
        ),
    },
    semanticKey: updateCommand.key,
    owner: updateCommand.owner,
    scopeKind: "application",
  });
  const sharedOwner = observeMainSettings(owner, queryClient, queryKey, (listener) =>
    resolveRendererTransport().subscribeComposerPredictionSettingsChanges(listener),
  );
  owners.set(queryClient, sharedOwner);
  return sharedOwner;
}

function readComposerPredictionSettings({ client }: QueryFunctionContext<typeof queryKey>) {
  return composerPredictionSettingsOwnerFor(client).readCanonical();
}

export function useComposerPredictionSettings() {
  const queryClient = useQueryClient();
  const owner = composerPredictionSettingsOwnerFor(queryClient);
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  const query = useQuery({
    queryKey,
    queryFn: readComposerPredictionSettings,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  useLayoutEffect(() => {
    if (snapshot.renderToken !== null) owner.markRendered(snapshot.renderToken);
  }, [owner, snapshot.renderToken]);
  return {
    settings: snapshot.value,
    isLoading: query.isPending,
    isSaving: snapshot.pending,
    error: query.error,
    updateSettings: owner.update,
  };
}

export function resetComposerPredictionSettingsOwnersForTests(): void {
  owners = new WeakMap();
}
