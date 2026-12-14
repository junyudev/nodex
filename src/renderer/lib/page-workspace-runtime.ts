import { useQuery, useQueryClient } from "@tanstack/react-query";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";
import { useProjectionRegistration } from "./projection-invalidation-context";
import { useLocalMember } from "./members-runtime";
import { spaceQueryKey } from "./renderer-space";

/**
 * Where a Page's code lives. Every change to it, its pull request or its followed threads is a
 * Core commit on the Page, so the Page's projection keeps it current without asking again.
 */
export function usePageWorkspace(pageId: string) {
  const client = useQueryClient();
  const libraryId = useLocalMember().data?.library_id;
  const key = spaceQueryKey(["pageWorkspace", pageId]);
  const query = useQuery({
    queryKey: key,
    queryFn: () => invokeRendererQuery("work:workspace", pageId),
    enabled: pageId.length > 0,
    staleTime: Infinity,
  });
  useProjectionRegistration(
    libraryId
      ? {
          scope: { kind: "library", libraryId },
          consumerKey: `page-workspace:${pageId}`,
          getDependencies: () => ({ pageIds: [pageId] }),
          getCursor: () =>
            query.data
              ? { storeEpoch: query.data.storeEpoch, commitSeq: query.data.commitSeq }
              : null,
          invalidate: () => client.invalidateQueries({ queryKey: key, exact: true }),
        }
      : null,
  );
  return query;
}
const refreshCommand = defineRendererCommand({
  key: "work.refreshWorkspace",
  channel: "work:refresh-workspace",
  authority: "main",
  owner: "Page Workspace",
  protocol: { kind: "returned_value" },
});
/** Requests a fresh forge observation without clearing a previously known PR. */
export const refreshPageWorkspace = (pageId: string) => invokePlainCommand(refreshCommand, pageId);
