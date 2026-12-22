import { getIntl } from "@/lib/i18n";
import { hashKey, useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { boardByProjectQueryOptions } from "@/lib/query-options";
import { queryKeys } from "@/lib/query-keys";
import type { BoardSummary, BoardSummarySnapshot, Project } from "@/lib/types";
import { invalidateExactQuery } from "./query-invalidation";
import { useProjectionInvalidationRegistry } from "./projection-invalidation-context";

interface BoardSummaryQueryResult {
  data?: BoardSummarySnapshot;
  isError: boolean;
  isPending: boolean;
}

/**
 * Fetches boards for every project. Used by Page pickers and @ mention menus.
 */
export function useBoardsForProjects(
  projects: readonly Project[],
  projectsLoading = false,
  projectsError: string | null = null,
) {
  const queryClient = useQueryClient();
  const projectionRegistry = useProjectionInvalidationRegistry();
  const projectAuthorityKey = JSON.stringify(
    projects.map((project) => [project.id, project.libraryId, project.databaseId]),
  );
  const combineBoardResults = useCallback(
    (results: readonly BoardSummaryQueryResult[]) => {
      const boards = new Map<string, BoardSummary>();
      let failedBoardCount = 0;
      results.forEach((result, index) => {
        const project = projects[index];
        if (!project) return;
        if (result.data) {
          boards.set(project.id, result.data.board);
          return;
        }
        if (result.isError) failedBoardCount += 1;
      });

      const loading = projectsLoading || results.some((result) => result.isPending);
      const allBoardsFailed =
        projects.length > 0 && failedBoardCount === projects.length && !loading;

      return {
        projects,
        boards,
        loading,
        error:
          projectsError ??
          (allBoardsFailed
            ? getIntl().formatMessage({
                id: "lib.useProjectBoardWindows.genericError",
                defaultMessage: "Something went wrong",
              })
            : null),
      };
    },
    [projects, projectsError, projectsLoading],
  );

  const boardsQuery = useQueries({
    queries: projects.map((project) => boardByProjectQueryOptions(project.id)),
    combine: combineBoardResults,
  });
  useEffect(() => {
    const authorities = JSON.parse(projectAuthorityKey) as Array<[string, string, string]>;
    const unregister = authorities.map(([projectId, libraryId, databaseId]) => {
      const queryKey = queryKeys.boards.byProject(projectId);
      const read = () => queryClient.getQueryData<BoardSummarySnapshot>(queryKey);
      return projectionRegistry.register({
        scope: { kind: "project", libraryId, projectId },
        consumerKey: hashKey(queryKey),
        getDependencies: () => {
          const snapshot = read();
          return {
            databaseIds: [snapshot?.databaseId ?? databaseId],
            dataSourceIds: snapshot ? [snapshot.dataSourceId] : [],
            viewIds: snapshot ? [snapshot.viewId] : [],
            pageIds:
              snapshot?.board.columns.flatMap((column) => column.cards.map((card) => card.id)) ??
              [],
          };
        },
        getCursor: () => {
          const snapshot = read();
          return snapshot
            ? { storeEpoch: snapshot.storeEpoch, commitSeq: snapshot.commitSeq }
            : null;
        },
        invalidate: () => invalidateExactQuery(queryClient, queryKey),
      });
    });
    return () => {
      for (const release of unregister) release();
    };
  }, [projectAuthorityKey, projectionRegistry, queryClient]);

  return boardsQuery;
}
