import type { QueryClient } from "@tanstack/react-query";
import { parseAgentHistoryImageSource } from "../../../shared/agent-history-images";
import { parseToolResultAudioDataUrl } from "@nodex/agent-runtime/tool-result-audio";
import {
  isAgentRuntimeToolResultAttachmentId,
  parseAgentRuntimeAttachmentSource,
  type AgentRuntimeAttachmentReference,
} from "../../../shared/agent-runtime-attachments";
import { parseAssetSource } from "../../../shared/assets";
import { readManagedImageDataUrl } from "../assets";
import { queryKeys } from "../query-keys";
import { invokeRendererQuery } from "../renderer-command";
import { conversationMediaDataUrl } from "./media-target";
import { classifyImageAssetSource } from "./image-source";
import { isHostedChat } from "../hosted-chat";
import type { ContentImageScope } from "./content-image-scope";

import {
  CONTENT_IMAGE_CACHE_META,
  CONTENT_IMAGE_GC_TIME_MS,
  fetchContentImage,
} from "./content-image-cache";

export { CONTENT_IMAGE_GC_TIME_MS };

export function requiresContentImageRead(source: string): boolean {
  const kind = classifyImageAssetSource(source).kind;
  return (
    kind === "local" ||
    kind === "managed" ||
    parseAgentHistoryImageSource(source) !== null ||
    parseAgentRuntimeAttachmentSource(source) !== null
  );
}

/** A read stops when the content's owner no longer holds its source, before and after it runs. */
export function admit(scope: ContentImageScope, kind: "image" | "audio" | "text"): void {
  if (!scope.isResourceCurrent()) throw new Error(`The ${kind}'s source has moved on`);
}

function attachmentRead(
  resolve: NonNullable<ContentImageScope["resolveRuntimeAttachment"]>,
  reference: AgentRuntimeAttachmentReference,
) {
  // Imperative attachment reads get a fresh resolver on each fetch. A settled
  // Query must not keep its conversation presentation alive through that port.
  let read: typeof resolve | null = resolve;
  return async () => {
    if (!read) throw new Error("Conversation attachment is unavailable");
    try {
      return await read(reference);
    } finally {
      read = null;
    }
  };
}

export function resolveRuntimeAttachment(
  queryClient: QueryClient,
  reference: AgentRuntimeAttachmentReference,
  context: ContentImageScope,
  force = false,
): Promise<string> {
  const resolve = context.resolveRuntimeAttachment;
  if (!resolve) throw new Error("Conversation attachment is unavailable");
  return fetchContentImage(queryClient, {
    queryKey: queryKeys.conversationImages.attachment(
      context.hostId,
      context.conversationId,
      context.sourceIdentity,
      reference,
    ),
    queryFn: attachmentRead(resolve, reference),
    meta: CONTENT_IMAGE_CACHE_META,
    retry: false,
    staleTime: force ? 0 : Infinity,
    gcTime: CONTENT_IMAGE_GC_TIME_MS,
  });
}

/** Load the audio bytes for one authorized tool-result attachment. */
export async function readContentAudio(
  queryClient: QueryClient,
  source: string,
  scope: ContentImageScope,
): Promise<string> {
  admit(scope, "audio");
  const reference = parseAgentRuntimeAttachmentSource(source);
  if (!reference || !isAgentRuntimeToolResultAttachmentId(reference.attachmentId))
    throw new Error("Invalid audio attachment source");
  const url = await resolveRuntimeAttachment(queryClient, reference, scope);
  admit(scope, "audio");
  if (!parseToolResultAudioDataUrl(url)) throw new Error("Invalid audio attachment");
  return url;
}

/**
 * Reads an image's bytes where its content lives. The mounted image owns its resolved bytes; the
 * shared read cache has no observers.
 */
export async function readContentImage(
  queryClient: QueryClient,
  rawSource: string,
  context: ContentImageScope,
  force = false,
): Promise<string> {
  admit(context, "image");
  const image = await readAdmittedContentImage(queryClient, rawSource, context, force);
  admit(context, "image");
  return image;
}

/** A loaded copy stays usable if a separate original disappears or cannot be read. */
export async function readOriginalImageOrCopy(
  queryClient: QueryClient,
  originalSource: string,
  scope: ContentImageScope,
  copyDataUrl: string,
): Promise<string> {
  try {
    return await readContentImage(queryClient, originalSource, scope);
  } catch {
    admit(scope, "image");
    return copyDataUrl;
  }
}

async function readAdmittedContentImage(
  queryClient: QueryClient,
  rawSource: string,
  context: ContentImageScope,
  force: boolean,
): Promise<string> {
  let source = rawSource;
  const runtime = parseAgentRuntimeAttachmentSource(source);
  // A referenced file can move or change while the stored copy and its cache stay valid.
  const refresh = force || runtime?.variant === "original";
  const history = parseAgentHistoryImageSource(source);
  if (runtime) {
    source = await resolveRuntimeAttachment(queryClient, runtime, context, refresh);
    const kind = classifyImageAssetSource(source).kind;
    if (kind !== "local" && !/^data:image\/(?:png|jpeg|gif|webp);base64,/iu.test(source))
      throw new Error("Invalid image attachment");
  }
  if (history) {
    if (!context.resolveHistoryImage) throw new Error("Image history is unavailable");
    source = await context.resolveHistoryImage(history);
    if (!parseAssetSource(source)) throw new Error("Invalid history image attachment");
  }

  const classified = classifyImageAssetSource(source);
  if (classified.kind === "data") return classified.source;
  if (classified.kind === "managed")
    return fetchContentImage(queryClient, {
      queryKey: queryKeys.conversationImages.managed(
        context.hostId,
        context.conversationId,
        classified.source,
      ),
      queryFn: managedImageRead(classified.source),
      meta: CONTENT_IMAGE_CACHE_META,
      retry: false,
      staleTime: force ? 0 : Infinity,
      gcTime: CONTENT_IMAGE_GC_TIME_MS,
    });
  if (classified.kind !== "local" || !classified.localPath)
    throw new Error("Image file is unavailable");
  // A hosted chat's file is on its Space's host, read only as one of the chat's attachments.
  if (isHostedChat()) throw new Error("Image file is unavailable");

  const path = classified.localPath.replaceAll("\\", "/");
  return fetchContentImage(queryClient, {
    queryKey: queryKeys.conversationImages.file(
      context.hostId,
      context.conversationId,
      context.sourceIdentity,
      path,
    ),
    queryFn: workspaceImageRead({ hostId: context.hostId, path }),
    meta: CONTENT_IMAGE_CACHE_META,
    retry: false,
    staleTime: refresh ? 0 : Infinity,
    gcTime: CONTENT_IMAGE_GC_TIME_MS,
  });
}

function managedImageRead(source: string) {
  return () => readManagedImageDataUrl(source);
}

function workspaceImageRead(input: { hostId: string; path: string }) {
  return async () => {
    const result = await invokeRendererQuery("read-file-binary", input);
    if (!result.contentsBase64) throw new Error("Image file is unavailable");
    return conversationMediaDataUrl(result.contentsBase64, result.mimeType, input.path);
  };
}
