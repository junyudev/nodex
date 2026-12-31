import type { ProjectSessionsChangeEvent } from "./ipc-api";

/** Coalesce a short window of commits without losing affected identities or the structural fence. */
export function mergeProjectSessionChanges(
  events: readonly ProjectSessionsChangeEvent[],
): ProjectSessionsChangeEvent {
  const scopes = new Map(
    events.flatMap((event) =>
      event.summaryScopes.map(
        (scope) =>
          [scope.kind === "project" ? `project:${scope.projectId}` : scope.kind, scope] as const,
      ),
    ),
  );
  const changes = events.flatMap((event) => (event.catalog ? [event.catalog] : []));
  const sessionIds = [
    ...new Set(
      events.flatMap(({ detailInvalidation }) =>
        detailInvalidation.kind === "sessions" ? detailInvalidation.sessionIds : [],
      ),
    ),
  ];
  const deletedSessionIds = [...new Set(events.flatMap((event) => event.deletedSessionIds ?? []))];
  const allDetails = events.some(({ detailInvalidation }) => detailInvalidation.kind === "all");
  return {
    changeType: events.every((event) => event.changeType === events[0]?.changeType)
      ? (events[0]?.changeType ?? "update")
      : "update",
    summaryScopes: scopes.has("all") ? [{ kind: "all" }] : [...scopes.values()],
    detailInvalidation: allDetails ? { kind: "all" } : { kind: "sessions", sessionIds },
    ...(deletedSessionIds.length > 0 && { deletedSessionIds }),
    catalog: {
      kind:
        changes.length !== events.length || changes.some(({ kind }) => kind === "structure")
          ? "structure"
          : changes.some(({ kind }) => kind === "rows")
            ? "rows"
            : "observation",
      revision: Math.max(0, ...changes.map(({ revision }) => revision)),
      pageIds: [...new Set(changes.flatMap(({ pageIds }) => pageIds))],
      threadIds: [...new Set(changes.flatMap(({ threadIds }) => threadIds))],
    },
  };
}
