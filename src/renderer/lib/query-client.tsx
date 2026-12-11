import {
  QueryClient,
  QueryClientProvider,
  hashKey,
  type DefaultOptions,
} from "@tanstack/react-query";
import { spaceQueryKey } from "./renderer-space";
import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ProjectionInvalidationProvider } from "./projection-invalidation-context";
import { PageFileQueryCacheSync } from "./page-file-query-cache";
import { useDevelopmentFeature } from "./development-features-context";
import { subscribeComposerSkillInvalidation } from "./skill-inventory-adapter";
import { queryKeys } from "./query-keys";
import { DocumentMemberPresenceProvider } from "./document-member-presence";
import { followMemberDirectory } from "./members-runtime";
import { acquirePluginManagementSubscription } from "./plugin-management-cache";
import { subscribeLinkFaviconSettings } from "./link-favicon-settings";
import { subscribeMiniSettings } from "./use-mini-settings";

const ReactQueryDevtools = lazy(async () => {
  const module = await import("@tanstack/react-query-devtools");
  return { default: module.ReactQueryDevtools };
});

export const NODEX_QUERY_DEFAULT_OPTIONS: DefaultOptions = {
  queries: {
    queryKeyHashFn: (key) => hashKey(spaceQueryKey(key)),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  },
  mutations: {
    retry: false,
  },
};

export function createNodexQueryClient(
  defaultOptions: DefaultOptions = NODEX_QUERY_DEFAULT_OPTIONS,
): QueryClient {
  return new QueryClient({ defaultOptions });
}

function CodexHostCatalogQuerySync({ queryClient }: { queryClient: QueryClient }) {
  useEffect(() => acquirePluginManagementSubscription(queryClient), [queryClient]);
  useEffect(
    () =>
      subscribeComposerSkillInvalidation(({ hostId }) => {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.codexComposerSkills.list([], hostId),
        });
      }),
    [queryClient],
  );
  return null;
}

function PageFileQueryCacheBridge({ queryClient }: { queryClient: QueryClient }) {
  useEffect(() => {
    const sync = new PageFileQueryCacheSync(queryClient);
    return sync.start();
  }, [queryClient]);
  return null;
}

export function NodexQueryProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => createNodexQueryClient());
  useLayoutEffect(() => subscribeMiniSettings(queryClient), [queryClient]);
  useEffect(() => subscribeLinkFaviconSettings(queryClient), [queryClient]);
  const queryDevtoolsEnabled = useDevelopmentFeature("query-devtools");
  useEffect(() => followMemberDirectory(queryClient), [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ProjectionInvalidationProvider>
        <PageFileQueryCacheBridge queryClient={queryClient} />
        <DocumentMemberPresenceProvider>{children}</DocumentMemberPresenceProvider>
      </ProjectionInvalidationProvider>
      <CodexHostCatalogQuerySync queryClient={queryClient} />
      {import.meta.env.DEV && queryDevtoolsEnabled ? (
        <Suspense fallback={null}>
          <ReactQueryDevtools initialIsOpen={false} />
        </Suspense>
      ) : null}
    </QueryClientProvider>
  );
}
