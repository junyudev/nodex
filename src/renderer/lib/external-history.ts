import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ExternalConversationReadInput,
  ExternalHistoryState,
} from "../../shared/external-history";
import { persistedAtom } from "./maitai";
import { queryKeys } from "./query-keys";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";
import { isRemoteSpace } from "./renderer-space";

const accessCommand = defineRendererCommand({
  key: "external_history.access",
  channel: "external-history:access",
  authority: "main",
  owner: "ExternalHistory",
  protocol: { kind: "returned_value" },
});

export const readExternalConversation = (input: ExternalConversationReadInput) =>
  invokeRendererQuery("external-history:read", input);

/** Access is granted and some conversations have not been read yet. */
export const isReadingExternalHistory = (state: ExternalHistoryState | undefined): boolean =>
  state?.access === "granted" && !state.covered;

const stateQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.externalHistory.state(),
    queryFn: () => invokeRendererQuery("external-history:state"),
    staleTime: 5_000,
    refetchInterval: ({ state }) => (isReadingExternalHistory(state.data) ? 1_000 : false),
  });

/** Whether Nodex may search the person's Claude Code chats, and how far its first reading is. */
export function useExternalHistoryState(enabled: boolean) {
  // A Space's own host answers a search there, and it never holds anyone's Claude Code chats.
  return useQuery({ ...stateQueryOptions(), enabled: enabled && !isRemoteSpace() }).data;
}

export function useSetExternalHistoryAccess() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (granted: boolean) => invokePlainCommand(accessCommand, { granted }),
    onSuccess: (state) => queryClient.setQueryData(stateQueryOptions().queryKey, state),
  });
}

/** Search offers this once. Whoever says no finds it in Settings. */
export const externalHistoryDeclinedAtom = persistedAtom<boolean>({
  debugLabel: "external-history-declined",
  storageKey: "nodex:external-history-declined:v1",
  defaultValue: false,
  hydration: "eager",
  synchronization: "cross-window",
  optimistic: true,
  writeFailure: "retain-and-error",
  decode: (value) => value === true,
});
