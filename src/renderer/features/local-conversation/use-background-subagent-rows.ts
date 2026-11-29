import { useIntl } from "@/lib/i18n";
import { useConversationRuntimeOverride } from "./conversation-runtime";
import { useEffect, useMemo } from "react";
import { projectNativeTaskRows } from "./native-task-presentation";
import {
  skipToken,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { subscribeCodexEvents } from "@/lib/api";
import type { CodexSubagentRow } from "../../../shared/codex-subagent-row-model";
import type { CodexSubagentOverviewRow } from "../../../shared/types";
import {
  readCodexConversationSubagentOverview,
  useCodexAppServerManagerForConversationId,
} from "./local-conversation-store";
import { spaceQueryKey } from "@/lib/renderer-space";
import { useConversationRuntimeTaskObservations } from "./conversation-runtime-hooks";

const EMPTY_ROWS: readonly CodexSubagentRow[] = [];

function toBackgroundRow(row: CodexSubagentOverviewRow): CodexSubagentRow | null {
  if (row.status === "unknown") return null;
  return {
    conversationId: row.threadId,
    identityThreadId: row.identityThreadId,
    parentConversationId: row.parentThreadId ?? "",
    parentTurnKey: row.parentTurnKey ?? null,
    displayName: row.displayName,
    actorName: row.actorName ?? row.displayName,
    agentRole: row.agentRole,
    spawnModel: row.spawnModel,
    status: row.status,
    statusSummary: row.statusSummary,
    lastAssistantMessage: null,
    lastAssistantMessageAtMs: row.lastAssistantMessageAtMs ?? null,
    recencyAtMs: row.recencyAtMs ?? row.lastActivityAtMs ?? 0,
    showInlineActivity: row.showInlineActivity ?? false,
    objective: row.objective,
    startedAtMs: row.startedAtMs,
    isCurrentParentTurn: row.isCurrentParentTurn,
    diffStats: row.diffStats,
    canInteract: row.canInteract,
    role: "backgroundChild",
  };
}

const backgroundSubagentRowsKey = (hostId: string | null, rootThreadId: string | null) =>
  spaceQueryKey(["codex", "background-subagent-rows", hostId, rootThreadId]);

async function readBackgroundSubagentRows({
  queryKey: [, , , , hostId, rootThreadId],
}: QueryFunctionContext<ReturnType<typeof backgroundSubagentRowsKey>>) {
  if (!hostId || !rootThreadId) return EMPTY_ROWS;
  const overview = await readCodexConversationSubagentOverview(hostId, rootThreadId);
  return (overview.rows ?? [...overview.active.rows, ...overview.done.rows]).flatMap((row) => {
    const projected = toBackgroundRow(row);
    return projected ? [projected] : [];
  });
}

/** All descendant consumers share the same host-scoped overview. */
export function useBackgroundSubagentRows(
  rootThreadId: string | null,
  preferredHostId?: string | null,
) {
  const intl = useIntl();
  const runtime = useConversationRuntimeOverride();
  const enabled = !runtime || (runtime.kind === "codex" && !runtime.sessionId);
  const nativeObservations = useConversationRuntimeTaskObservations(
    enabled ? null : runtime,
    rootThreadId,
  );
  const nativeRows = useMemo(() => {
    if (!nativeObservations.length) return EMPTY_ROWS;
    const conversations = new Map(
      nativeObservations.map((entry) => [entry.membership.threadId, entry.conversation]),
    );
    const projected = projectNativeTaskRows(
      nativeObservations.map((entry) => entry.membership),
      (id) => conversations.get(id) ?? null,
      intl,
    );
    if (!runtime?.sessionId) return projected;
    return projected.map((row, index) =>
      nativeObservations[index]?.membership.task
        ? row
        : { ...row, canInteract: true, showInlineActivity: true },
    );
  }, [intl, nativeObservations, runtime?.sessionId]);
  const manager = useCodexAppServerManagerForConversationId(
    enabled ? rootThreadId : null,
    enabled ? preferredHostId : null,
  );
  const client = useQueryClient();
  const hostId = manager.getHostId();
  const query = useQuery({
    queryKey: backgroundSubagentRowsKey(enabled ? hostId : null, enabled ? rootThreadId : null),
    queryFn: enabled && rootThreadId ? readBackgroundSubagentRows : skipToken,
    staleTime: Infinity,
    gcTime: 30_000,
  });
  useEffect(() => {
    if (!rootThreadId || !enabled) return;
    return subscribeCodexEvents((event) => {
      if (event.type !== "subagentOverviewInvalidated" || event.rootThreadId !== rootThreadId)
        return;
      void client.invalidateQueries({
        queryKey: backgroundSubagentRowsKey(hostId, rootThreadId),
      });
    });
  }, [client, enabled, hostId, rootThreadId]);
  const rows = query.data ?? EMPTY_ROWS;
  return enabled ? rows : nativeRows;
}
