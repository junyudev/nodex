import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  InstructionFileEntry,
  InstructionFileId,
  InstructionFilesContext,
  InstructionFilesInput,
} from "../../../shared/instruction-files";
import {
  instructionFilesAdapter,
  subscribeInstructionFileChanges,
  subscribeInstructionFileScopeChanges,
} from "@/lib/instruction-files-adapter";
import { spaceQueryKey } from "@/lib/renderer-space";

const contextKey = ({ hostId, projectId }: InstructionFilesContext) =>
  spaceQueryKey(["instructionFiles", hostId, projectId] as const);
const inventoryKey = (context: InstructionFilesContext) =>
  [...contextKey(context), "inventory"] as const;
const documentKey = (context: InstructionFilesContext, fileId: InstructionFileId | null) =>
  [...contextKey(context), "document", fileId] as const;

type WatchLease = { readonly dispose: () => void; users: number };
const watches = new WeakMap<QueryClient, Map<string, WatchLease>>();

/** List and document consumers share one watch for their Project. */
function acquireWatch(client: QueryClient, context: InstructionFilesContext) {
  const active = watches.get(client) ?? new Map<string, WatchLease>();
  watches.set(client, active);
  const key = JSON.stringify(contextKey(context));
  const watch = active.get(key) ?? { users: 0, dispose: startWatch(client, context) };
  active.set(key, watch);
  watch.users += 1;
  return () => {
    watch.users -= 1;
    if (watch.users !== 0) return;
    active.delete(key);
    watch.dispose();
  };
}

function startWatch(client: QueryClient, context: InstructionFilesContext) {
  let generation = 0;
  let subscriptionId: string | undefined;
  const reconcile = () => {
    void client.invalidateQueries({ queryKey: contextKey(context) });
  };
  const stop = (id: string) => {
    void instructionFilesAdapter.watchStop({ subscriptionId: id }).catch(() => {});
  };
  const restart = () => {
    generation += 1;
    const current = generation;
    if (subscriptionId) stop(subscriptionId);
    subscriptionId = undefined;
    void instructionFilesAdapter
      .watchStart(context)
      .then((result) => {
        if (result.status !== "ok") return;
        if (current !== generation) {
          stop(result.value.subscriptionId);
          return;
        }
        subscriptionId = result.value.subscriptionId;
        reconcile();
      })
      .catch(() => {});
  };
  const stopFiles = subscribeInstructionFileChanges((event) => {
    if (subscriptionId === event.subscriptionId) reconcile();
  });
  const stopScope = subscribeInstructionFileScopeChanges(context.projectId, () => {
    reconcile();
    restart();
  });
  restart();
  return () => {
    generation += 1;
    stopFiles?.();
    stopScope();
    if (subscriptionId) stop(subscriptionId);
  };
}

function useInstructionFilesWatch(
  { hostId, projectId }: InstructionFilesContext,
  enabled: boolean,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return acquireWatch(client, { hostId, projectId });
  }, [client, enabled, hostId, projectId]);
}

/** A file's name, as its row and tab show it. */
export function fileName(entry: Pick<InstructionFileEntry, "displayPath">): string {
  return entry.displayPath.split(/[\\/]/u).at(-1) ?? entry.displayPath;
}

export function useInstructionFiles(context: InstructionFilesContext, enabled = true) {
  useInstructionFilesWatch(context, enabled);
  return useQuery({
    queryKey: inventoryKey(context),
    queryFn: () => instructionFilesAdapter.list(context),
    enabled,
    refetchOnWindowFocus: true,
  });
}

export function useInstructionFileDocument(
  context: InstructionFilesContext,
  fileId: InstructionFileId | null,
) {
  useInstructionFilesWatch(context, fileId !== null);
  return useQuery({
    queryKey: documentKey(context, fileId),
    queryFn: () => {
      if (fileId === null) throw new Error("No instruction file is selected.");
      return instructionFilesAdapter.readDocument({ ...context, fileId });
    },
    enabled: fileId !== null,
    refetchOnWindowFocus: true,
  });
}

function instructionFileCommands(client: QueryClient, context: InstructionFilesContext) {
  return {
    refresh: () => client.invalidateQueries({ queryKey: contextKey(context) }),
    async writeDocument(
      input: Omit<InstructionFilesInput<"writeDocument">, keyof InstructionFilesContext>,
    ) {
      const result = await instructionFilesAdapter.writeDocument({ ...context, ...input });
      if (result.status === "ok" || result.status === "conflict") {
        const key = documentKey(context, input.fileId);
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, () =>
          result.status === "ok" ? result : { status: "ok" as const, value: result.document },
        );
      }
      void client.invalidateQueries({ queryKey: contextKey(context) });
      return result;
    },
  };
}

export function useInstructionFileCommands({ hostId, projectId }: InstructionFilesContext) {
  const client = useQueryClient();
  return useMemo(
    () => instructionFileCommands(client, { hostId, projectId }),
    [client, hostId, projectId],
  );
}
