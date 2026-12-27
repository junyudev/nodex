import { useMemo } from "react";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { libraryContentRoute } from "../../shared/content-routing-context";
import type { LibraryPageDetail } from "../../shared/page-detail";
import { createUuidV7 } from "../../shared/uuid-v7";
import { libraryPageDetailQueryOptions } from "./library-page-detail-query";
import type { ReadyPageBlockDocumentDescriptor } from "./owned-block-document";
import { ownedBlockDocumentQueryOptions } from "./owned-block-document-query";
import {
  pageDetailDataDependencies,
  pageDetailDocumentDependencies,
} from "./page-detail-projection-dependencies";
import { usePageDetailPresentation } from "./page-detail-presentation";
import {
  projectPageDetailToStageModel,
  type PageStageMetadataMutationResult,
} from "./page-stage-page";
import type { PageStagePropertyEdit } from "./page-stage-properties";
import { usePublishCanonicalPageTitle } from "./page-title-projection-context";
import { useProjectionRegistration } from "./projection-invalidation-context";
import { invalidateExactQuery } from "./query-invalidation";
import { queryKeys } from "./query-keys";
import type { PageInput } from "./types";

/** The Document to edit, once it belongs to the same store as the properties. */
const documentToEdit = (
  detail: LibraryPageDetail | undefined,
  document: ReadyPageBlockDocumentDescriptor | undefined,
): ReadyPageBlockDocumentDescriptor | null =>
  detail &&
  document &&
  document.libraryId === detail.libraryId &&
  document.storeEpoch === detail.storeEpoch
    ? document
    : null;

/**
 * One Page as a surface edits it: its properties, its Document, and the edits that show at once
 * while Core confirms them. Every place a Page opens reads it here.
 */
export function usePageStageResource(
  pageId: string,
  {
    clientSessionId,
    executionProjectId = null,
  }: {
    /** The surface the edits come from. */
    readonly clientSessionId: string;
    readonly executionProjectId?: string | null;
  },
) {
  const queryClient = useQueryClient();
  const detailQueryKey = useMemo(() => queryKeys.library.pageDetail(pageId), [pageId]);
  const detail = useQuery(libraryPageDetailQueryOptions(pageId));
  const documentOptions = ownedBlockDocumentQueryOptions({
    routingContext: libraryContentRoute,
    ownerBlockId: pageId,
  });
  const documentQueryKey = documentOptions.queryKey;
  const document = useQuery(documentOptions);
  usePublishCanonicalPageTitle(
    detail.data?.libraryId ?? null,
    detail.data?.page.pageId ?? null,
    detail.data?.page.title ?? null,
    detail.data
      ? {
          generation: detail.data.page.documentGeneration,
          headSeq: detail.data.page.documentHeadSeq,
        }
      : undefined,
  );
  // The surface shows its own metadata edits at once; the detail read confirms them.
  const { detail: presentedDetail, store } = usePageDetailPresentation(pageId, detail.data);
  const page = useMemo(
    () => (presentedDetail ? projectPageDetailToStageModel(presentedDetail) : null),
    [presentedDetail],
  );

  const authority = detail.data;
  const getCursor = () => {
    const currentDetail = queryClient.getQueryData<typeof authority>(detailQueryKey);
    const currentDocument =
      queryClient.getQueryData<ReadyPageBlockDocumentDescriptor>(documentQueryKey);
    if (!currentDetail || !currentDocument || currentDetail.libraryId !== currentDocument.libraryId)
      return null;
    if (
      currentDetail.storeEpoch !== currentDocument.storeEpoch ||
      currentDetail.page.documentGeneration !== currentDocument.generation ||
      currentDetail.page.documentHeadSeq !== currentDocument.headSeq
    )
      return null;
    return {
      storeEpoch: currentDetail.storeEpoch,
      commitSeq: currentDetail.commitSeq,
    };
  };
  useProjectionRegistration(
    authority
      ? {
          scope: { kind: "library", libraryId: authority.libraryId },
          consumerKey: hashKey(["projection", detailQueryKey]),
          getDependencies: () => {
            const currentDetail = queryClient.getQueryData<typeof authority>(detailQueryKey);
            return pageDetailDataDependencies(currentDetail ?? null, pageId);
          },
          getCursor,
          invalidate: async () => {
            await invalidateExactQuery(queryClient, detailQueryKey);
          },
        }
      : null,
  );
  useProjectionRegistration(
    authority
      ? {
          scope: { kind: "library", libraryId: authority.libraryId },
          consumerKey: hashKey(["projection", documentQueryKey]),
          getDependencies: () =>
            pageDetailDocumentDependencies(
              queryClient.getQueryData<typeof authority>(detailQueryKey) ?? null,
              pageId,
            ),
          getCursor,
          invalidate: async () => {
            await invalidateExactQuery(queryClient, documentQueryKey);
          },
        }
      : null,
  );

  const refreshProperties = () => invalidateExactQuery(queryClient, detailQueryKey);
  // A commit's projection refreshes the detail; an edit Core refused reads what it has instead.
  const refreshUnlessUpdated = (result: PageStageMetadataMutationResult) => {
    if (result.status !== "updated") void refreshProperties();
    return result;
  };
  return {
    detail,
    document,
    page,
    descriptor: documentToEdit(authority, document.data),
    reloadDocument: async () => {
      await queryClient.resetQueries({ queryKey: documentQueryKey, exact: true });
    },
    refreshProperties,
    updateMetadata: async (targetPageId: string, patch: Partial<PageInput>) =>
      refreshUnlessUpdated(
        await store.updateMetadata({
          executionProjectId,
          pageId: targetPageId,
          operationId: createUuidV7(),
          clientSessionId,
          patch,
        }),
      ),
    updateProperty: async (targetPageId: string, propertyId: string, edit: PageStagePropertyEdit) =>
      refreshUnlessUpdated(
        await store.editProperty({
          pageId: targetPageId,
          propertyId,
          edit,
          operationId: createUuidV7(),
        }),
      ),
  };
}
