import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { DEFAULT_CODEX_HOST_ID } from "../../../shared/codex-host";
import { readManagedImageDataUrl } from "../assets";
import { queryKeys } from "../query-keys";
import { invokeRendererQuery } from "../renderer-command";
import { spaceQueryKey } from "../renderer-space";
import {
  CONTENT_IMAGE_CACHE_META,
  CONTENT_IMAGE_GC_TIME_MS,
  fetchContentImage,
  trackContentImageCache,
} from "./content-image-cache";
import {
  codexImageAssetRetryOptions,
  readCodexConversationImageAsset,
} from "./codex-image-pointers";
import { buildImageDataUrl, fetchImageSourceAsDataUrl } from "./image-bytes";
import { classifyImageAssetSource, resolveImageDisplaySource } from "./image-source";
import { imageSourceIdentity } from "./image-source-identity";

export interface ResolvedImageAsset {
  previewSrc: string | null;
  downloadSrc: string | null;
  dataUrl: string | null;
  localPath: string | null;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch(): Promise<void>;
  materialize(): Promise<string>;
}

export interface UseResolvedImageAssetOptions {
  hostId?: string;
  /**
   * Local-path reads stay opt-in. Conversation transcripts use this only when
   * the trusted local host already owns the attachment; generic renderer URLs
   * never gain filesystem access by passing through this hook.
   */
  allowLocalPath?: boolean;
  materialize?: boolean;
}

interface MaterializedImage {
  readonly dataUrl: string;
  readonly objectUrl?: string | null;
}

function requestImage(source: string, allowLocalPath: boolean, isLocalHost: boolean) {
  const { kind, localPath, source: value } = classifyImageAssetSource(source);
  if (kind === "data" || kind === "invalid") return null;
  if (kind === "pointer" && !isLocalHost) return null;
  if (kind === "local" && (!allowLocalPath || !localPath)) return null;

  const identity = imageSourceIdentity(localPath ?? value);
  // oxlint-disable-next-line @tanstack/query/exhaustive-deps -- The key contains a digest of the source so it never retains the request URL.
  const options = queryOptions<MaterializedImage>({
    queryKey:
      kind === "pointer"
        ? queryKeys.codexConversationImageAssets.resolve(identity)
        : spaceQueryKey(["imageAsset", kind, identity] as const),
    async queryFn(context) {
      if (kind === "pointer") return readCodexConversationImageAsset(value, context);
      trackContentImageCache(context.client);
      if (kind === "local" && localPath) {
        const result = await invokeRendererQuery("read-file-binary", {
          hostId: DEFAULT_CODEX_HOST_ID,
          path: localPath,
        });
        if (!result.contentsBase64) throw new Error("Local image could not be read");
        return { dataUrl: buildImageDataUrl(result.contentsBase64, result.mimeType) };
      }
      if (kind === "managed") return { dataUrl: await readManagedImageDataUrl(value) };
      return {
        dataUrl: await fetchImageSourceAsDataUrl(value, undefined, { signal: context.signal }),
      };
    },
    meta: CONTENT_IMAGE_CACHE_META,
    ...(kind === "pointer"
      ? codexImageAssetRetryOptions
      : {
          retry: false,
          staleTime: Infinity,
          gcTime: CONTENT_IMAGE_GC_TIME_MS,
        }),
  });
  return { identity: `${kind}:${identity}`, options };
}

export function useResolvedImageAsset(
  rawSource: string,
  options: UseResolvedImageAssetOptions = {},
): ResolvedImageAsset {
  const client = useQueryClient();
  const { kind, source, localPath } = useMemo(
    () => classifyImageAssetSource(rawSource),
    [rawSource],
  );
  const isLocalHost = (options.hostId ?? DEFAULT_CODEX_HOST_ID) === DEFAULT_CODEX_HOST_ID;
  const allowLocalPath = options.allowLocalPath === true && isLocalHost;
  const request = useMemo(
    () => requestImage(source, allowLocalPath, isLocalHost),
    [source, allowLocalPath, isLocalHost],
  );
  const [requestedIdentity, setRequestedIdentity] = useState<string>();
  const eager = kind === "pointer" || options.materialize === true;
  const observe = request && (eager || requestedIdentity === request.identity);
  const query = useQuery<MaterializedImage>(
    observe
      ? { ...request.options, retryOnMount: eager }
      : {
          queryKey: ["imageAsset", "unrequested"],
          queryFn: skipToken,
          gcTime: CONTENT_IMAGE_GC_TIME_MS,
        },
  );
  const dataUrl = kind === "data" ? source : (query.data?.dataUrl ?? null);
  const previewSrc =
    query.data?.objectUrl ?? dataUrl ?? resolveImageDisplaySource(source, { allowLocalPath });
  const downloadSrc =
    dataUrl ?? (kind === "managed" || kind === "remote" || kind === "direct" ? source : previewSrc);
  const read = (force: boolean) => {
    if (!request) throw new Error("Image data is unavailable");
    setRequestedIdentity(request.identity);
    const options = request.options;
    return fetchContentImage(client, {
      ...options,
      staleTime: force ? 0 : options.staleTime,
    });
  };
  const error = query.error;

  return {
    previewSrc,
    downloadSrc,
    dataUrl,
    localPath: allowLocalPath ? localPath : null,
    isLoading: query.isPending && query.fetchStatus !== "idle",
    isError:
      kind === "invalid" ||
      (kind === "pointer" && !isLocalHost) ||
      (kind === "local" && !allowLocalPath) ||
      error !== null,
    error,
    async refetch() {
      if (request) await read(true).catch(() => undefined);
    },
    async materialize() {
      return dataUrl ?? (await read(false)).dataUrl;
    },
  };
}
