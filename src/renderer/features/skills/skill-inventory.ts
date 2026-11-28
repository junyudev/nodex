import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { SkillId, SkillInput, SkillInventoryContext } from "../../../shared/skill-inventory";
import {
  skillInventoryAdapter,
  subscribeSkillChanges,
  subscribeSkillScopeChanges,
} from "@/lib/skill-inventory-adapter";
import { spaceQueryKey } from "@/lib/renderer-space";

const contextKey = ({ hostId, projectId }: SkillInventoryContext) =>
  spaceQueryKey(["skillInventory", hostId, projectId] as const);
const documentKey = (context: SkillInventoryContext, skillId: SkillId | null) =>
  [...contextKey(context), "document", skillId] as const;
const inventoryKey = (context: SkillInventoryContext) =>
  [...contextKey(context), "locations"] as const;

async function refreshInventory(client: QueryClient, context: SkillInventoryContext) {
  const result = await skillInventoryAdapter.list({ ...context, forceRefresh: true });
  const queryKey = inventoryKey(context);
  await client.cancelQueries({ queryKey });
  client.setQueryData(queryKey, result);
}

function useSkillWatch(context: SkillInventoryContext, skillId?: SkillId, enabled = true) {
  const { hostId, projectId } = context;
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let generation = 0;
    let subscriptionId: string | undefined;
    let earlyChanges: Set<string> | undefined;
    const input = { hostId, projectId };
    const reconcile = () => {
      void client.invalidateQueries({
        queryKey: skillId ? documentKey(input, skillId) : inventoryKey(input),
      });
    };
    const unsubscribe = subscribeSkillChanges((event) => {
      if (event.subscriptionId === subscriptionId) reconcile();
      else earlyChanges?.add(event.subscriptionId);
    });
    const stop = (id: string) => {
      void skillInventoryAdapter.watchStop({ subscriptionId: id }).catch(() => {});
    };
    const start = () => {
      generation = generation + 1;
      const current = generation;
      if (subscriptionId) stop(subscriptionId);
      subscriptionId = undefined;
      earlyChanges = new Set();
      void skillInventoryAdapter
        .watchStart({ ...input, ...(skillId ? { skillId } : {}) })
        .then((result) => {
          if (result.status !== "ok") return;
          if (current !== generation) {
            stop(result.value.subscriptionId);
            return;
          }
          subscriptionId = result.value.subscriptionId;
          if (skillId || earlyChanges?.has(subscriptionId)) reconcile();
        })
        .catch(() => {})
        .finally(() => {
          if (current === generation) earlyChanges = undefined;
        });
    };
    const unsubscribeScope = subscribeSkillScopeChanges(projectId, () => {
      if (skillId) reconcile();
      else void refreshInventory(client, input).catch(() => {});
      start();
    });
    start();
    return () => {
      generation = generation + 1;
      unsubscribe?.();
      unsubscribeScope();
      if (subscriptionId) stop(subscriptionId);
    };
  }, [client, enabled, hostId, projectId, skillId]);
}

export function useSkillInventory(context: SkillInventoryContext, enabled = true) {
  useSkillWatch(context, undefined, enabled);
  return useQuery({
    queryKey: inventoryKey(context),
    enabled,
    queryFn: () => skillInventoryAdapter.list(context),
    // One small reply per Project that Customize opens on: the window keeps it, so revisits
    // paint at once while they revalidate.
    gcTime: Infinity,
    refetchOnWindowFocus: true,
  });
}

export function useSkillDocument(context: SkillInventoryContext, skillId: SkillId) {
  useSkillWatch(context, skillId);
  return useQuery({
    queryKey: documentKey(context, skillId),
    queryFn: () => skillInventoryAdapter.readDocument({ ...context, skillId }),
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: true,
  });
}

function skillCommands(client: QueryClient, context: SkillInventoryContext) {
  const invalidate = async <Result>(result: Promise<Result>) => {
    try {
      return await result;
    } finally {
      void client.invalidateQueries({ queryKey: contextKey(context) });
    }
  };
  return {
    refresh: () => refreshInventory(client, context),
    async writeDocument(input: Omit<SkillInput<"writeDocument">, keyof SkillInventoryContext>) {
      const result = await skillInventoryAdapter.writeDocument({ ...context, ...input });
      if (result.status === "ok") {
        const key = documentKey(context, input.skillId);
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, result);
      }
      void client.invalidateQueries({ queryKey: contextKey(context) });
      return result;
    },
    createBlank: (input: Omit<SkillInput<"createBlank">, keyof SkillInventoryContext>) =>
      invalidate(skillInventoryAdapter.createBlank({ ...context, ...input })),
    rename: (input: Omit<SkillInput<"rename">, keyof SkillInventoryContext>) =>
      invalidate(skillInventoryAdapter.rename({ ...context, ...input })),
    transfer: (input: Omit<SkillInput<"transfer">, keyof SkillInventoryContext>) =>
      invalidate(skillInventoryAdapter.transfer({ ...context, ...input })),
    trash: (input: Omit<SkillInput<"trash">, keyof SkillInventoryContext>) =>
      invalidate(skillInventoryAdapter.trash({ ...context, ...input })),
    setEnabled: (input: Omit<SkillInput<"setEnabled">, keyof SkillInventoryContext>) =>
      invalidate(skillInventoryAdapter.setEnabled({ ...context, ...input })),
  };
}

export function useSkillCommands({ hostId, projectId }: SkillInventoryContext) {
  const client = useQueryClient();
  return useMemo(() => skillCommands(client, { hostId, projectId }), [client, hostId, projectId]);
}
