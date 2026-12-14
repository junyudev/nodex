import { sameExecutionHoldScope } from "../../shared/work-application";
import { useEffect } from "react";
import { useQuery, useQueryClient, queryOptions, type QueryClient } from "@tanstack/react-query";
import type {
  ExecutionHold,
  ExecutionHoldInvalidation,
  ExecutionHoldScope,
  ExecutionHoldTarget,
} from "../../shared/work-application";
import { createBoundedOperationId } from "../../shared/operation-identity";
import { subscribeExecutionHoldChanges } from "./api";
import {
  defineLocalCommitRendererCommand,
  invokeLocalCommitCommand,
  invokeRendererQuery,
} from "./renderer-command";

const HOLDS_KEY = ["executionHolds"] as const;
const EFFECTIVE_KEY = ["effectiveExecutionHold"] as const;

/** Holds change only when Core says so; useExecutionHoldInvalidation carries every change. */
export const executionHoldsQuery = () =>
  queryOptions({
    queryKey: HOLDS_KEY,
    queryFn: () => invokeRendererQuery("work:holds"),
    staleTime: Infinity,
  });
export const effectiveHoldQuery = (target: ExecutionHoldTarget) =>
  queryOptions({
    queryKey: [...EFFECTIVE_KEY, target] as const,
    queryFn: () => invokeRendererQuery("work:effective-hold", target),
    staleTime: Infinity,
  });

const invalidateExecutionHolds = (client: QueryClient, change: ExecutionHoldInvalidation) => {
  if (change.kind === "all") {
    void client.invalidateQueries({ queryKey: HOLDS_KEY });
    void client.invalidateQueries({ queryKey: EFFECTIVE_KEY });
    return;
  }
  const sessions = new Set(change.session_ids);
  void client.invalidateQueries({
    queryKey: EFFECTIVE_KEY,
    predicate: ({ queryKey }) => {
      const target = queryKey[EFFECTIVE_KEY.length] as ExecutionHoldTarget | undefined;
      return target?.kind !== "session" || sessions.has(target.session_id);
    },
  });
};

/**
 * Keeps every hold this window shows current. Core announces each pause and resume, and each
 * chat whose placement moves it under or out of a hold. The workbench owns the one subscription
 * per window.
 */
export function useExecutionHoldInvalidation(): void {
  const client = useQueryClient();
  useEffect(
    () => subscribeExecutionHoldChanges((change) => invalidateExecutionHolds(client, change)),
    [client],
  );
}

const command = defineLocalCommitRendererCommand({
  key: "work.setHold",
  channel: "work:set-hold",
  authority: "core",
  owner: "Work",
  protocol: { kind: "receipt_fenced_projection", presentation: "pending" },
});

/**
 * Pauses or resumes one scope. The Space's holds show the change at once, and so does every chat
 * a resume frees; a pause reaches the chats it holds once Core places it. Every hold returns to what
 * it was if Core declines, and Core's announcement of the commit brings them all up to date.
 */
export async function setExecutionHold(
  client: QueryClient,
  scope: ExecutionHoldScope,
  paused: boolean,
): Promise<void> {
  // A read already on its way must not bring back what the person just changed.
  const shown = {
    predicate: (query: { state: { data: unknown } }) => query.state.data !== undefined,
  };
  await client.cancelQueries({ queryKey: HOLDS_KEY, ...shown });
  if (!paused) await client.cancelQueries({ queryKey: EFFECTIVE_KEY, ...shown });
  const rollback: Array<() => void> = [];
  const update = (key: readonly unknown[], holds: readonly ExecutionHold[]) => {
    if (holds.some((hold) => sameExecutionHoldScope(hold.scope, scope)) === paused) return;
    const next = paused
      ? [...holds, { scope, actor: "", revision: 0, paused_at: new Date().toISOString() }]
      : holds.filter((hold) => !sameExecutionHoldScope(hold.scope, scope));
    const installed = client.setQueryData(key, next);
    rollback.push(() => {
      if (client.getQueryData(key) === installed) client.setQueryData(key, holds);
    });
  };
  const holds = client.getQueryData<readonly ExecutionHold[]>(HOLDS_KEY);
  if (holds) update(HOLDS_KEY, holds);
  if (!paused)
    for (const [key, effective] of client.getQueriesData<readonly ExecutionHold[]>({
      queryKey: EFFECTIVE_KEY,
    }))
      if (effective) update(key, effective);
  try {
    await invokeLocalCommitCommand(command, {
      scope,
      paused,
      operationId: createBoundedOperationId(paused ? "work.pause" : "work.resume"),
    });
  } catch (error) {
    for (const undo of rollback) undo();
    throw error;
  }
}

export function useExecutionHold(scope: ExecutionHoldScope) {
  const query = useQuery(executionHoldsQuery());
  const client = useQueryClient();
  const paused = query.data?.some((h) => sameExecutionHoldScope(h.scope, scope)) ?? false;
  const setPaused = (value: boolean) => setExecutionHold(client, scope, value);
  return { paused, setPaused };
}
