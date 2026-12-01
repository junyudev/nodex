import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { MiniSettingsSnapshot } from "../../shared/ipc-api";
import { DEFAULT_MINI_SETTINGS, type MiniSettings } from "../../shared/mini";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";
import { resolveRendererTransport } from "./renderer-transport";

const MINI_SETTINGS_KEY = ["settings", "mini"] as const;

const updateCommand = defineRendererCommand({
  authority: "main",
  channel: "settings:mini:update",
  key: "settings.mini.update",
  owner: "Settings",
  protocol: { kind: "returned_value" },
});

/** Read and command replies can arrive independently of broadcasts from Main. */
function isNewerMiniSettings(
  incoming: MiniSettingsSnapshot,
  current: MiniSettingsSnapshot | undefined,
): boolean {
  return current === undefined || incoming.revision > current.revision;
}

function applyMiniSettings(client: QueryClient, snapshot: MiniSettingsSnapshot): void {
  client.setQueryData<MiniSettingsSnapshot>(MINI_SETTINGS_KEY, (current) =>
    isNewerMiniSettings(snapshot, current) ? snapshot : undefined,
  );
}

export function subscribeMiniSettings(client: QueryClient): () => void {
  return (
    resolveRendererTransport().subscribeMiniSettingsChanges?.((snapshot) =>
      applyMiniSettings(client, snapshot),
    ) ?? (() => {})
  );
}

/** Whether Mini is shown over other apps and how it rests, as the Profile keeps it. */
export function useMiniSettings() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: MINI_SETTINGS_KEY,
    queryFn: () => invokeRendererQuery("settings:mini:get"),
    structuralSharing: (previous, incoming) =>
      isNewerMiniSettings(
        incoming as MiniSettingsSnapshot,
        previous as MiniSettingsSnapshot | undefined,
      )
        ? incoming
        : previous,
  });
  const update = useMutation({
    mutationFn: async (change: Partial<MiniSettings> | "toggle") => {
      if (change !== "toggle") return invokePlainCommand(updateCommand, change);
      const { settings: current } = await invokeRendererQuery("settings:mini:get");
      return invokePlainCommand(updateCommand, { shown: !current.shown });
    },
    onSuccess: (snapshot) => applyMiniSettings(queryClient, snapshot),
  });
  return {
    settings: query.data?.settings ?? DEFAULT_MINI_SETTINGS,
    loading: query.isPending,
    change: (change: Partial<MiniSettings>) => update.mutate(change),
    toggle: async () => {
      await update.mutateAsync("toggle");
    },
  };
}
