import { createHash } from "node:crypto";
import {
  AudioInputAttachmentSource,
  CHAT_IMAGE_MAX_BYTES,
  ChatAttachmentId,
  ChatAudioInput,
  ChatFileAttachment,
  ChatFileImageOriginal,
  ChatImageAttachment,
  ChatKeptImageOriginal,
  ChatPastedText,
  MessageId,
  PastedTextAttachmentSource,
  PersistChatAttachmentsError,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ThreadId,
  getProviderAttachmentLimitError,
  type ChatAttachment,
  type ChatImageOriginal,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  createDeterministicAttachmentId,
  resolveAttachmentPath,
  resolveKeptOriginalPath,
} from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";

const ImportChatAttachmentResource = Schema.Struct({
  name: ChatFileAttachment.fields.name,
  mimeType: ChatFileAttachment.fields.mimeType,
  sizeBytes: Schema.Int,
  source: Schema.String,
  audioInput: Schema.optionalKey(ChatAudioInput),
  pastedText: Schema.optionalKey(ChatPastedText),
  width: ChatImageAttachment.fields.width,
  height: ChatImageAttachment.fields.height,
  original: Schema.optionalKey(
    Schema.Union([
      ChatFileImageOriginal,
      Schema.Struct({ ...ChatKeptImageOriginal.fields, source: Schema.String }),
    ]),
  ),
});

export const ImportChatAttachmentsInput = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  attachments: Schema.Array(ImportChatAttachmentResource).check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
  ),
});
export type ImportChatAttachmentsInput = typeof ImportChatAttachmentsInput.Type;

type AttachmentSource = { readonly source: string; readonly sizeBytes: number };

const hashAttachmentFile = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  resource: AttachmentSource,
  staged?: string,
) {
  if (!path.isAbsolute(resource.source))
    return yield* new PersistChatAttachmentsError({
      message: "Attachment source must be an absolute local file path.",
    });

  const matchesResource = (info: FileSystem.File.Info) =>
    info.type === "File" && Number(info.size) === resource.sizeBytes;
  if (!matchesResource(yield* fs.stat(resource.source)))
    return yield* new PersistChatAttachmentsError({ message: "Attachment resource changed" });

  const source = yield* fs.open(resource.source, { flag: "r" });
  if (!matchesResource(yield* source.stat))
    return yield* new PersistChatAttachmentsError({ message: "Attachment resource changed" });

  const destination = staged === undefined ? undefined : yield* fs.open(staged, { flag: "w" });
  const buffer = new Uint8Array(Math.min(resource.sizeBytes, 256 * 1024));
  const hash = createHash("sha256");
  let remaining = resource.sizeBytes;
  while (remaining > 0) {
    const count = yield* source.read(buffer.subarray(0, remaining));
    if (count === 0)
      return yield* new PersistChatAttachmentsError({ message: "Attachment bytes changed" });
    const bytes = buffer.subarray(0, count);
    hash.update(bytes);
    if (destination !== undefined) yield* destination.writeAll(bytes);
    remaining -= count;
  }

  if ((yield* source.read(buffer.subarray(0, 1))) !== 0)
    return yield* new PersistChatAttachmentsError({ message: "Attachment bytes changed" });
  return hash.digest("hex");
});

const stageAttachmentFile = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  attachmentsDir: string,
  resource: AttachmentSource,
) {
  const staged = yield* fs.makeTempFileScoped({
    directory: attachmentsDir,
    prefix: "import-",
    suffix: ".part",
  });
  const digest = yield* Effect.scoped(hashAttachmentFile(fs, path, resource, staged));
  return { staged, digest };
});

// A retry can reuse a complete copy without overwriting files already visible in history.
const publishAttachmentFile = (fs: FileSystem.FileSystem, staged: string, destination: string) =>
  fs
    .link(staged, destination)
    .pipe(
      Effect.catch((cause) =>
        cause.reason._tag === "AlreadyExists" ? Effect.void : Effect.fail(cause),
      ),
    );

/** Trusted Host resource resolution supplies sources; public callers cannot submit local paths. */
export const importChatAttachments = Effect.fn("Runtime.importChatAttachments")(function* (
  input: ImportChatAttachmentsInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig;
  const resources = input.attachments.map((attachment) => ({
    ...attachment,
    type: attachment.mimeType.toLowerCase().startsWith("image/")
      ? ("image" as const)
      : ("file" as const),
  }));
  for (const { type, name, sizeBytes, original, width, height } of resources) {
    const maximumBytes =
      type === "image" ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
    if (sizeBytes < 1 || sizeBytes > maximumBytes)
      return yield* new PersistChatAttachmentsError({
        message: `Attachment '${name}' must be between 1 byte and ${maximumBytes / (1024 * 1024)} MiB.`,
      });
    if (type !== "image" && (original !== undefined || width !== undefined || height !== undefined))
      return yield* new PersistChatAttachmentsError({
        message: `Only images can have an original or dimensions. Attachment '${name}' is a file.`,
      });
    if (
      original !== undefined &&
      (original.sizeBytes < 1 || original.sizeBytes > CHAT_IMAGE_MAX_BYTES)
    )
      return yield* new PersistChatAttachmentsError({
        message: `Original for '${name}' must be between 1 byte and 64 MiB.`,
      });
  }
  const limit = getProviderAttachmentLimitError(resources);
  if (limit) return yield* new PersistChatAttachmentsError({ message: limit });

  return yield* Effect.forEach(
    resources,
    (resource, index) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { type, name, mimeType, sizeBytes, width, height, original } = resource;
          const { audioInput, pastedText } = resource;
          const copy = yield* stageAttachmentFile(fs, path, attachmentsDir, resource);
          const kept =
            original?.kind === "kept"
              ? yield* stageAttachmentFile(fs, path, attachmentsDir, original)
              : undefined;
          const originalDigest =
            original?.kind === "file"
              ? yield* Effect.scoped(
                  hashAttachmentFile(fs, path, {
                    source: original.path,
                    sizeBytes: original.sizeBytes,
                  }),
                )
              : kept?.digest;
          const originalDescriptor: ChatImageOriginal | undefined =
            original?.kind === "kept"
              ? { kind: "kept", mimeType: original.mimeType, sizeBytes: original.sizeBytes }
              : original;
          // Keep the identity of images with only one file. A separate original contributes
          // its descriptor (including the person's path, if present) and a bounded content hash.
          const contentKey = `${input.messageId}:${index}:${type === "image" ? "0:" : ""}${copy.digest}`;
          const id = createDeterministicAttachmentId(
            input.threadId,
            originalDescriptor === undefined
              ? contentKey
              : JSON.stringify([contentKey, mimeType, originalDescriptor, originalDigest]),
          );
          if (id === null)
            return yield* new PersistChatAttachmentsError({
              message: "Attachment identity is invalid",
            });

          const descriptor = { id: ChatAttachmentId.make(id), name, mimeType, sizeBytes };
          const attachment = (
            type === "image"
              ? {
                  ...descriptor,
                  type,
                  ...(width === undefined ? {} : { width }),
                  ...(height === undefined ? {} : { height }),
                  ...(originalDescriptor === undefined ? {} : { original: originalDescriptor }),
                }
              : {
                  ...descriptor,
                  type,
                  ...(audioInput === undefined
                    ? {}
                    : { source: AudioInputAttachmentSource.make(audioInput) }),
                  ...(pastedText === undefined
                    ? {}
                    : { source: PastedTextAttachmentSource.make(pastedText) }),
                }
          ) satisfies ChatAttachment;
          const copyPath = resolveAttachmentPath({ attachmentsDir, attachment })!;
          if (kept !== undefined && attachment.type === "image") {
            const keptPath = resolveKeptOriginalPath({ attachmentsDir, attachment })!;
            yield* fs.makeDirectory(path.dirname(keptPath), { recursive: true });
            yield* publishAttachmentFile(fs, kept.staged, keptPath);
          }
          yield* publishAttachmentFile(fs, copy.staged, copyPath);
          return attachment;
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof PersistChatAttachmentsError
              ? cause
              : new PersistChatAttachmentsError({
                  message: `Could not import attachment ${resource.name}`,
                  cause,
                }),
          ),
        ),
      ),
    { concurrency: 1 },
  );
});
