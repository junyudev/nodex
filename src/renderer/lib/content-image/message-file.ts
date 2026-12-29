import type { QueryClient } from "@tanstack/react-query";
import { parseAgentRuntimeAttachmentSource } from "../../../shared/agent-runtime-attachments";
import { buildAppFilesystemUrl } from "../../../shared/app-protocol";
import { isHostedChat, isLocalPath } from "../hosted-chat";
import { admit, resolveRuntimeAttachment } from "./content-image-read";
import type { ContentImageScope } from "./content-image-scope";

/**
 * Where a message's own file is: its message's stored copy, or the file itself before it is sent.
 * A chat on its Space's host answers with the content as a data URL instead of a path.
 */
export async function resolveMessageFile(
  queryClient: QueryClient,
  source: string,
  scope: ContentImageScope,
  kind: "audio" | "text",
): Promise<string> {
  const reference = parseAgentRuntimeAttachmentSource(source);
  admit(scope, kind);
  const file = reference ? await resolveRuntimeAttachment(queryClient, reference, scope) : source;
  admit(scope, kind);
  return file;
}

/** The address a recording plays from. */
export async function readRecordingUrl(
  queryClient: QueryClient,
  source: string,
  scope: ContentImageScope,
): Promise<string> {
  const path = await resolveMessageFile(queryClient, source, scope, "audio");
  if (isHostedChat() || !isLocalPath(path)) throw new Error("Recording is unavailable");
  return buildAppFilesystemUrl(path);
}
