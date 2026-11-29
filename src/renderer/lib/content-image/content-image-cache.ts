import type { FetchQueryOptions, Query, QueryClient, QueryKey } from "@tanstack/react-query";

export const CONTENT_IMAGE_GC_TIME_MS = 30_000;
export const CONTENT_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const CONTENT_IMAGE_CACHE_MAX_IDLE_ENTRIES = 64;
export const CONTENT_IMAGE_CACHE_META = { contentImage: true } as const;

type CachedImage = string | { dataUrl: string; blob?: Blob };

function retainedBytes(data: unknown): number {
  // Count UTF-16 units conservatively and include a pointer preview's native Blob.
  if (typeof data === "string") return data.length * 2;
  if (data && typeof data === "object" && "dataUrl" in data && typeof data.dataUrl === "string") {
    return (
      data.dataUrl.length * 2 + ("blob" in data && data.blob instanceof Blob ? data.blob.size : 0)
    );
  }
  return 0;
}

const caches = new WeakMap<QueryClient, Map<Query, number>>();

/** Mounted previews and in-flight reads have leases. Release idle results oldest first. */
export function trackContentImageCache(client: QueryClient): Map<Query, number> {
  const tracked = caches.get(client);
  if (tracked) return tracked;

  const entries = new Map<Query, number>();
  const cache = client.getQueryCache();
  let scheduled = false;
  const trim = () => {
    scheduled = false;
    let bytes = 0;
    const idle: Query[] = [];
    for (const [query, weight] of entries) {
      bytes += weight;
      if (query.getObserversCount() === 0 && query.state.fetchStatus === "idle") idle.push(query);
    }
    let remaining = idle.length;
    for (const query of idle) {
      if (
        bytes <= CONTENT_IMAGE_CACHE_MAX_BYTES &&
        remaining <= CONTENT_IMAGE_CACHE_MAX_IDLE_ENTRIES
      )
        break;
      bytes -= entries.get(query) ?? 0;
      remaining -= 1;
      cache.remove(query);
    }
  };
  cache.subscribe((event) => {
    const query = event.query;
    if (query.meta?.contentImage !== true) return;
    if (event.type === "removed") {
      entries.delete(query);
      return;
    }
    if (
      event.type !== "observerRemoved" &&
      event.type !== "observerAdded" &&
      event.type !== "updated"
    )
      return;

    entries.delete(query);
    entries.set(query, retainedBytes(query.state.data));
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(trim);
  });
  caches.set(client, entries);
  return entries;
}

export function fetchContentImage<T extends CachedImage, Key extends QueryKey>(
  client: QueryClient,
  options: FetchQueryOptions<T, Error, T, Key> & { queryKey: Key },
): Promise<T> {
  const entries = trackContentImageCache(client);
  const query = client.getQueryCache().find({ queryKey: options.queryKey, exact: true });
  if (query && entries.has(query)) {
    const weight = entries.get(query) ?? 0;
    entries.delete(query);
    entries.set(query, weight);
  }
  return client.fetchQuery(options);
}
