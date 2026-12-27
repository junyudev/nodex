import {
  DEFAULT_SNOOZE_OPTIONS,
  parseSnoozeOptions,
  SnoozeOptionsSchema,
  type SnoozeOption,
} from "@nodex/mobile-protocol/snooze-options";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { createBoundedOperationId } from "../../shared/operation-identity";
import { sameSnoozeOptions, type SnoozeOptionTexts } from "../../shared/snooze-options";
import {
  createLatestReturnedValueOwner,
  type LatestReturnedValueOwner,
} from "./latest-returned-value-owner";
import { persistedAtom } from "./maitai";
import { observeMainSettings } from "./observe-main-settings";
import { usePersistedPreference } from "./persisted-preference";
import {
  defineRendererCommand,
  invokePlainCommandWithTrace,
  invokeRendererQuery,
} from "./renderer-command";
import { resolveRendererTransport } from "./renderer-transport";

const queryKey = ["settings", "snoozeOptions"] as const;
const updateCommand = defineRendererCommand({
  key: "snooze_options.update",
  channel: "settings:snooze-options:update",
  authority: "main",
  owner: "snooze-options",
  protocol: { kind: "returned_value" },
});

let owners = new WeakMap<QueryClient, LatestReturnedValueOwner<SnoozeOptionTexts>>();

/** One projection of the Profile's snooze options per renderer query owner; Main keeps them. */
function snoozeOptionsOwnerFor(queryClient: QueryClient) {
  const existing = owners.get(queryClient);
  if (existing) return existing;
  const owner = observeMainSettings(
    createLatestReturnedValueOwner<SnoozeOptionTexts, SnoozeOptionTexts>({
      initialValue: DEFAULT_SNOOZE_OPTIONS,
      equals: sameSnoozeOptions,
      operationId: () => createBoundedOperationId("renderer.snooze-options.update"),
      project: (_current, desired) => desired,
      port: {
        read: async () =>
          SnoozeOptionsSchema.parse(await invokeRendererQuery("settings:snooze-options:get")),
        update: async (desired, trace) =>
          SnoozeOptionsSchema.parse(
            await invokePlainCommandWithTrace(updateCommand, trace, [...desired]),
          ),
      },
      semanticKey: updateCommand.key,
      owner: updateCommand.owner,
      scopeKind: "application",
    }),
    queryClient,
    queryKey,
    (listener) =>
      resolveRendererTransport().subscribeSnoozeOptionsChanges?.(listener) ?? (() => {}),
  );
  owners.set(queryClient, owner);
  return owner;
}

export function useSnoozeOptionSettings() {
  const queryClient = useQueryClient();
  const owner = snoozeOptionsOwnerFor(queryClient);
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  const query = useQuery({
    queryKey,
    queryFn: owner.readCanonical,
    retry: false,
    // Main announces every change, so many mounted menus share one read.
    staleTime: Number.POSITIVE_INFINITY,
  });
  useLayoutEffect(() => {
    if (snapshot.renderToken !== null) owner.markRendered(snapshot.renderToken);
  }, [owner, snapshot.renderToken]);
  return {
    texts: snapshot.value,
    isLoading: query.isPending,
    error: query.error,
    update: owner.update,
  };
}

/** The Profile's snooze options, the same in every menu and window. */
export function useSnoozeOptions(): readonly SnoozeOption[] {
  const { texts } = useSnoozeOptionSettings();
  return useMemo(() => parseSnoozeOptions(texts), [texts]);
}

/** Whether a custom snooze was last picked as a return date or as a length. */
export const SNOOZE_MODES = ["date", "length"] as const;
export type SnoozeMode = (typeof SNOOZE_MODES)[number];

const snoozeModeAtom = persistedAtom<SnoozeMode>({
  debugLabel: "snooze-mode",
  storageKey: "nodex:snooze-mode:v1",
  defaultValue: "date",
  hydration: "eager",
  decode: (value) => (value === "length" ? "length" : "date"),
});

/** The dialog opens the way the person last used it, in every window. */
export const useSnoozeMode = () => usePersistedPreference(snoozeModeAtom);

export function resetSnoozeOptionsOwnersForTests(): void {
  owners = new WeakMap();
}
