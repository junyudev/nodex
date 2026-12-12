import { derive } from "@nodex/provider-core/server/IdAllocator";
import type { MessageId, ThreadId, TurnItemId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "../config.ts";
import { resolveAttachmentPath, resolveSeparateOriginalPath } from "../attachmentStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { toolResultMediaDataUrl } from "../orchestration-v2/toolResultMedia.ts";

/** Resolve one attachment from the target's visible native history or captured fork prefix. */
export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  return Effect.fn("AgentRuntime.readThreadAttachment")(function* (
    input: {
      readonly threadId: ThreadId;
      readonly attachmentId: string;
    } & (
      | { readonly itemId: TurnItemId; readonly sourceThreadId?: ThreadId }
      | { readonly messageId: MessageId }
    ),
  ) {
    const message =
      "messageId" in input
        ? (yield* projections
            .getThreadRecords(input.threadId, ["messages"], {
              messageIds: [input.messageId],
              messageRoles: ["user"],
            })
            .pipe(
              Effect.catchTag("ProjectionStoreThreadNotFoundError", () =>
                Effect.succeed({ messages: [] }),
              ),
            )).messages[0]
        : undefined;
    const item =
      message === undefined
        ? yield* projections.getVisibleTurnItem({
            threadId: input.threadId,
            itemId:
              "itemId" in input
                ? input.itemId
                : derive.userTurnItem({ messageId: input.messageId }),
            ...("sourceThreadId" in input ? { sourceThreadId: input.sourceThreadId } : {}),
          })
        : null;
    const attachments =
      message?.attachments ??
      (item?.type === "user_message" ||
      item?.type === "assistant_message" ||
      item?.type === "dynamic_tool"
        ? item.attachments
        : undefined);
    const attachment = attachments?.find(
      (entry) =>
        (entry.type === "image" || entry.type === "file") && entry.id === input.attachmentId,
    );
    if (attachment?.type === "image" || attachment?.type === "file") {
      const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      if (path === null || !(yield* fs.exists(path))) return null;
      const originalPath = resolveSeparateOriginalPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      return { path, attachment, ...(originalPath === null ? {} : { originalPath }) };
    }
    if (item?.type === "dynamic_tool") {
      const dataUrl = toolResultMediaDataUrl(item, input.attachmentId);
      return dataUrl === null ? null : { dataUrl };
    }
    return null;
  });
});
