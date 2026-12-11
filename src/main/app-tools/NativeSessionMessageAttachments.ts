import { nativeSessionAttachmentResource } from "@nodex/agent-runtime/native-attachment-resource";
import { parseBase64DataUrl } from "@nodex/agent-runtime/image-mime";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { getThreadGoalAttachmentsRoot } from "../thread-goal-attachments";
import { isPersonImageFile, resolvePromptImage } from "../agent-backend/PromptImageSource";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { ExecutionHostRuntime } from "../codex-application/ExecutionHostRuntime";
import { TemporaryAssets } from "../local-store/TemporaryAssets";
import { getMimeTypeForAssetFile } from "../local-store/assets";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@nodex/agent-runtime/contracts";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DATA_URL_LENGTH,
  MAX_IMAGE_SIZE_LABEL,
} from "../../shared/managed-assets";
import { makeNativeSessionHistory } from "./NativeSessionHistory";
import { SessionMessageIntakeError } from "./SessionMessageIntakeError";
import type { ResolvedSessionAttachment } from "./SessionMessageAttachments";

/** Runtime chats fit the source image against the receiving message’s budget. */
const byteLimit = (mimeType: string) =>
  mimeType.startsWith("image/") ? MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const TOO_LARGE = `Native attachment is too large: images can be up to ${MAX_IMAGE_SIZE_LABEL} and other files up to 50 MB`;

export { nativeSessionAttachmentResource } from "@nodex/agent-runtime/native-attachment-resource";

/** Resource bytes stay on the original host until its existing filesystem bridge exports them. */
export const make = Effect.gen(function* () {
  const native = yield* makeNativeSessionHistory;
  const gateway = yield* CodexGateway;
  const hosts = yield* ExecutionHostRuntime;
  const assets = yield* TemporaryAssets;
  return Effect.fn("NativeSessionMessageAttachments.resolve")(function* (input: {
    readonly threadId: string;
    readonly hostId: string;
    readonly itemId: string;
    readonly runId: string;
    readonly attachmentId: string;
  }) {
    const owner = yield* native(input.threadId, input.hostId);
    const locator = { itemId: input.itemId, runId: input.runId };
    const { entry } = yield* owner.readItem(locator);
    const resource = nativeSessionAttachmentResource(entry.item, input.attachmentId);
    if (!resource)
      return yield* new SessionMessageIntakeError({
        message: "Native attachment is unavailable; use its input/content index or image resource",
      });
    const sourcePath = resource.source.startsWith("file:")
      ? fileURLToPath(resource.source)
      : resource.source;
    const assertUnchanged = Effect.gen(function* () {
      const check = yield* owner.readItem(locator);
      if (
        JSON.stringify(nativeSessionAttachmentResource(check.entry.item, input.attachmentId)) !==
        JSON.stringify(resource)
      )
        return yield* new SessionMessageIntakeError({
          message: "Native attachment changed during export",
        });
    });
    if (owner.hostId === gateway.localHostId && path.isAbsolute(sourcePath)) {
      const { item } = entry;
      const imageInput =
        item.type === "userMessage" && input.attachmentId.startsWith("input:")
          ? item.content[Number(input.attachmentId.slice("input:".length))]
          : undefined;
      const personFile =
        imageInput?.type === "localImage" &&
        (yield* hosts
          .resolve(owner.hostId)
          .pipe(
            Effect.flatMap(({ descriptor }) =>
              Effect.tryPromise(() =>
                isPersonImageFile(sourcePath, [
                  descriptor.nodexHome,
                  assets.rootPath,
                  getThreadGoalAttachmentsRoot(descriptor.codexHome),
                ]),
              ),
            ),
          ));
      if (personFile) {
        const { mimeType, sizeBytes } = yield* Effect.tryPromise(() =>
          resolvePromptImage(sourcePath),
        );
        yield* assertUnchanged;
        return {
          name: resource.name,
          mimeType,
          sizeBytes,
          source: sourcePath,
          original: { kind: "file", path: sourcePath, mimeType, sizeBytes },
        } satisfies ResolvedSessionAttachment;
      }
      const stored = yield* Effect.tryPromise(() => assets.materializeLocalResource(sourcePath));
      const mimeType = resource.mimeType ?? stored.mimeType;
      const maximum = byteLimit(mimeType);
      if (!stored.bytes || stored.bytes > maximum)
        return yield* new SessionMessageIntakeError({
          message: TOO_LARGE,
        });
      yield* assertUnchanged;
      return {
        name: resource.name,
        mimeType,
        sizeBytes: stored.bytes,
        source: assets.resolveAssetPath(stored.fileName),
      } satisfies ResolvedSessionAttachment;
    }
    let bytes: Buffer;
    let mimeType = resource.mimeType;
    if (resource.source.startsWith("data:")) {
      const parsed =
        resource.source.length <= MAX_IMAGE_DATA_URL_LENGTH
          ? parseBase64DataUrl(resource.source)
          : null;
      if (!parsed)
        return yield* new SessionMessageIntakeError({
          message: "Native attachment data is unavailable or too large",
        });
      mimeType ??= parsed.mimeType;
      if (Buffer.byteLength(parsed.base64, "base64") > byteLimit(mimeType))
        return yield* new SessionMessageIntakeError({ message: TOO_LARGE });
      bytes = Buffer.from(parsed.base64, "base64");
    } else {
      const source = resource.source.startsWith("file:")
        ? fileURLToPath(resource.source)
        : resource.source;
      if (!path.posix.isAbsolute(source) && !path.win32.isAbsolute(source))
        return yield* new SessionMessageIntakeError({
          message: "Native attachment producer does not expose downloadable bytes",
        });
      const host = yield* hosts.resolve(owner.hostId);
      const transfer = host.transfer;
      if (!transfer)
        return yield* new SessionMessageIntakeError({
          message: "Native attachment host transfer is unavailable",
        });
      const metadata = yield* transfer.describe(source);
      mimeType ??= getMimeTypeForAssetFile(source);
      const maximum = byteLimit(mimeType);
      if (!Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.size > maximum)
        return yield* new SessionMessageIntakeError({
          message: TOO_LARGE,
        });
      bytes = yield* Effect.scoped(
        Effect.gen(function* () {
          const temporary = yield* Effect.acquireRelease(
            Effect.tryPromise(() => mkdtemp(path.join(tmpdir(), "nodex-native-attachment-"))),
            (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
          );
          const destinationPath = path.join(temporary, "resource");
          const downloaded = yield* transfer.download({ source: metadata, destinationPath });
          if (downloaded.sha256 !== metadata.sha256 || downloaded.size !== metadata.size)
            return yield* new SessionMessageIntakeError({
              message: "Native attachment changed during export",
            });
          const result = yield* Effect.tryPromise(() => readFile(destinationPath));
          if (result.byteLength !== metadata.size)
            return yield* new SessionMessageIntakeError({
              message: "Native attachment changed during export",
            });
          return result;
        }),
      );
    }
    mimeType ??= "application/octet-stream";
    const maximum = byteLimit(mimeType);
    if (bytes.byteLength === 0 || bytes.byteLength > maximum)
      return yield* new SessionMessageIntakeError({
        message: TOO_LARGE,
      });
    yield* assertUnchanged;
    const stored = yield* Effect.tryPromise(() =>
      assets.saveUploadedResource({ name: resource.name, mimeType, bytes }),
    );
    return {
      name: resource.name,
      mimeType,
      sizeBytes: bytes.byteLength,
      source: assets.resolveAssetPath(stored.fileName),
    } satisfies ResolvedSessionAttachment;
  });
});
