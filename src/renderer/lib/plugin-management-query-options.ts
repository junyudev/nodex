import {
  hashKey,
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  PluginContext,
  PluginQueries,
  PersonalPluginCursor,
  PluginSearchScope,
} from "../../shared/codex-plugin-management";
import { queryPluginManagement } from "./plugin-management-adapter";
import { pluginManagementKeys, pluginQueryParts } from "./plugin-management-query-keys";
const MINUTE = 60_000;
/** Replies looked up by plugin, term or page stay for an hour after their last observer. */
const LOOKUP_RETENTION = 60 * MINUTE;
/**
 * The surfaces Plugins opens on hold one small reply per Project, so the window keeps them for its
 * lifetime: every revisit paints the last reply at once and revalidates it in place.
 */
const SURFACES = new Set<keyof PluginQueries>([
  "public-home",
  "installed",
  "personal",
  "marketplaces",
  "skills",
  "recommended-skills",
  "apps",
  "mcp-servers",
  "hooks",
  "creation-capabilities",
]);
const retention = (resource: keyof PluginQueries) =>
  SURFACES.has(resource) ? Infinity : LOOKUP_RETENTION;
const freshness = {
  "app-tools": 5 * MINUTE,
  marketplaces: MINUTE,
  apps: 5 * MINUTE,
  "mcp-servers": 5 * MINUTE,
  "recommended-skills": 5 * MINUTE,
  "creation-capabilities": MINUTE,
  "plugin-hooks": 5 * MINUTE,
  list: 360 * MINUTE,
  installed: MINUTE,
  "available-from-nodex": MINUTE,
  read: MINUTE,
  search: MINUTE,
  skills: 5 * MINUTE,
  "skill-contents": 5 * MINUTE,
  hooks: MINUTE,
  "public-home": 60 * MINUTE,
  category: MINUTE,
  personal: MINUTE,
  "personal-page": MINUTE,
  "marketplace-removal-preview": 0,
  "develop-reviews": Infinity,
} satisfies Record<keyof PluginQueries, number>;
export function pluginQueryOptions<K extends keyof PluginQueries>(
  context: PluginContext,
  resource: K,
  args: Omit<PluginQueries[K]["input"], keyof PluginContext>,
) {
  return queryOptions({
    queryKey: pluginManagementKeys.resource(context, resource, args),
    queryFn: () =>
      queryPluginManagement(resource, {
        hostId: context.hostId,
        projectId: context.projectId,
        ...args,
      } as PluginQueries[K]["input"]),
    staleTime: freshness[resource],
    gcTime: retention(resource),
    retry: false,
    refetchOnWindowFocus: false,
  });
}
/** The directory surfaces read mostly the same native and account inventory in every Project. */
type DirectorySurface = "public-home" | "installed" | "personal";
/**
 * The newest reply another Project on the same host holds for a directory surface. It stands in
 * until a Project's own first reply arrives, so moving between Projects never blanks Plugins;
 * commands still carry the current Project, and Main checks them against its own inventory.
 */
export function otherProjectReply<K extends DirectorySurface>(
  client: QueryClient,
  context: PluginContext,
  resource: K,
  args: Omit<PluginQueries[K]["input"], keyof PluginContext>,
): PluginQueries[K]["output"] | undefined {
  const argsHash = hashKey([args]);
  let newest: { readonly data: unknown; readonly at: number } | undefined;
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: pluginManagementKeys.all(context.hostId) })) {
    const parts = pluginQueryParts(query.queryKey);
    const { data, dataUpdatedAt } = query.state;
    if (
      parts?.resource !== resource ||
      parts.projectId === context.projectId ||
      data === undefined ||
      hashKey([query.queryKey.at(-1)]) !== argsHash ||
      (newest && newest.at >= dataUpdatedAt)
    )
      continue;
    newest = { data, at: dataUpdatedAt };
  }
  return newest?.data as PluginQueries[K]["output"] | undefined;
}
/** Keeps the previous page of the same Project while a new term or category loads. */
const sameScopePlaceholder =
  (context: PluginContext) =>
  <T>(previous: T | undefined, previousQuery?: { readonly queryKey: readonly unknown[] }) => {
    const scope = pluginManagementKeys.scope(context);
    return JSON.stringify(previousQuery?.queryKey.slice(0, scope.length)) === JSON.stringify(scope)
      ? previous
      : undefined;
  };
export const pluginPageOptions = (
  context: PluginContext,
  resource: "category" | "search",
  args: { slug?: string; search?: string; term?: string; scope?: PluginSearchScope },
) => {
  // An empty search is no search, so a category header and its grid share one query.
  const category = { slug: args.slug ?? "", search: args.search?.trim() || undefined };
  const search = { term: args.term ?? "", scope: args.scope ?? "global" };
  return infiniteQueryOptions({
    queryKey: pluginManagementKeys.resource(
      context,
      resource,
      resource === "category" ? category : search,
    ),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const page = { hostId: context.hostId, projectId: context.projectId, cursor: pageParam };
      return resource === "category"
        ? queryPluginManagement("category", { ...page, ...category })
        : queryPluginManagement("search", { ...page, ...search });
    },
    getNextPageParam: (page, _pages, current) =>
      page.nextCursor === current ? undefined : (page.nextCursor ?? undefined),
    staleTime: MINUTE,
    gcTime: LOOKUP_RETENTION,
    retry: false,
    placeholderData: sameScopePlaceholder(context),
  });
};
export const personalPluginPageOptions = (context: PluginContext, feed: "created" | "shared") =>
  infiniteQueryOptions({
    queryKey: pluginManagementKeys.resource(context, "personal-page", { feed }),
    initialPageParam: null as PersonalPluginCursor | null,
    queryFn: ({ pageParam }) =>
      queryPluginManagement("personal-page", {
        hostId: context.hostId,
        projectId: context.projectId,
        feed,
        cursor: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: MINUTE,
    gcTime: LOOKUP_RETENTION,
    retry: false,
  });
