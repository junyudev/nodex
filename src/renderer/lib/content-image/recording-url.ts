import type { QueryClient } from "@tanstack/react-query";
import { parseAgentRuntimeAttachmentSource } from "../../../shared/agent-runtime-attachments";
import { buildAppFilesystemUrl } from "../../../shared/app-protocol";
import { isHostedChat, isLocalPath } from "../hosted-chat";
import { admit, resolveRuntimeAttachment } from "./content-image-read";
import type { ContentImageScope } from "./content-image-scope";

/** The address a recording plays from: its message's stored copy, or its file before it is sent. */
export async function readRecordingUrl(
  queryClient: QueryClient,
  source: string,
  scope: ContentImageScope,
): Promise<string> {
  const reference = parseAgentRuntimeAttachmentSource(source);
  admit(scope, "audio");
  const path = reference ? await resolveRuntimeAttachment(queryClient, reference, scope) : source;
  admit(scope, "audio");
  if (isHostedChat() || !isLocalPath(path)) throw new Error("Recording is unavailable");
  return buildAppFilesystemUrl(path);
}
