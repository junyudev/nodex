import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  type AgentRuntimeOperations,
} from "@nodex/agent-runtime/contracts";
import { inferImageExtension, parseBase64DataUrl } from "@nodex/agent-runtime/image-mime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { lookup as lookupMimeType } from "mime-types";
import type {
  AgentRuntimeMessage,
  AgentRuntimeMessageUpload,
} from "../../shared/agent-runtime-api";
import {
  AUDIO_INPUT_MAX_BYTES,
  audioInputMebibytes,
  audioInputMimeType,
  storedAudioInput,
} from "../../shared/audio-input";
import { describePastedText, storedPastedText } from "../../shared/pasted-text-attachments";
import {
  AGENT_IMAGE_LIMITS,
  imageCountRefusal,
  imageTooLargeToSend,
  promptImageBudget,
  unreadableImage,
  type FitPromptImage,
} from "../agent-backend/AgentImageFitting";
import { isPersonImageFile, resolvePromptImage } from "../agent-backend/PromptImageSource";
import { readLocalFile } from "../ipc/handlers/file-local-import";

export type MessageResources = AgentRuntimeOperations["attachments.import"]["input"]["attachments"];
type Resource = MessageResources[number];

type StoredAttachment = Extract<
  AgentRuntimeOperations["thread.attachment"]["output"],
  { readonly path: string }
>;

/** A read's original path and its metadata describe the same bytes. */
export function attachmentFileResource({
  attachment,
  path,
  originalPath,
}: StoredAttachment): Resource {
  const { name } = attachment;
  const original =
    attachment.type === "image" && "original" in attachment ? attachment.original : undefined;
  const audioInput = storedAudioInput(attachment);
  const pastedText = storedPastedText(attachment);
  if (!original || !originalPath)
    return {
      name,
      source: path,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      ...(audioInput ? { audioInput } : {}),
      ...(pastedText ? { pastedText } : {}),
    };
  return {
    name,
    source: originalPath,
    mimeType: original.mimeType,
    sizeBytes: original.sizeBytes,
    ...(original.kind === "file" ? { original } : {}),
  };
}

export const isImageResource = (resource: Resource): boolean =>
  resource.mimeType.toLowerCase().startsWith("image/");

export class MessageResourceError extends Schema.TaggedError<MessageResourceError>()(
  "MessageResourceError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

/** Inline media crosses the process boundary as private files, never aggregated base64. */
export const make = Effect.fn("AgentRuntimeMessageResources.make")(function* (options: {
  readonly fitImage?: FitPromptImage;
  readonly resolveImageAsset?: (fileName: string) => string;
  readonly ownedImageRoots?: readonly string[];
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unreadableResource = (cause?: unknown) =>
    new MessageResourceError({ message: unreadableImage().message, cause });
  const imageFailure = (cause: unknown) =>
    new MessageResourceError({
      message:
        cause instanceof Error && !("code" in cause) ? cause.message : unreadableImage().message,
      cause,
    });
  const stageImage = Effect.fn("AgentRuntimeMessageResources.stageImage")(function* (
    mimeType: string,
    bytes: Uint8Array,
  ) {
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-image-" });
    const source = path.join(directory, "image" + inferImageExtension({ mimeType }));
    yield* fs.writeFile(source, bytes, { flag: "wx", mode: 0o400 });
    return source;
  }, Effect.mapError(unreadableResource));
  const prepareImage = Effect.fn("AgentRuntimeMessageResources.prepareImage")(function* (
    source: string,
    name: string,
    budget: number,
    resource?: Resource,
  ) {
    const forwarded = resource?.original;
    const image = yield* Effect.tryPromise({
      try: async () => {
        const input = forwarded?.kind === "file" ? forwarded.path : (forwarded?.source ?? source);
        const expected = forwarded ?? resource;
        const image = await resolvePromptImage(
          input,
          resource ? undefined : options.resolveImageAsset,
          expected && { mimeType: expected.mimeType.toLowerCase(), sizeBytes: expected.sizeBytes },
        );
        const personFile =
          "path" in image &&
          (forwarded?.kind === "file" ||
            (!resource &&
              (path.isAbsolute(source) || source.startsWith("file:")) &&
              (await isPersonImageFile(image.path, options.ownedImageRoots ?? []))));
        return { ...image, personFile };
      },
      catch: imageFailure,
    });
    const { mimeType, sizeBytes } = image;
    const originalSource =
      "path" in image
        ? image.path
        : yield* stageImage(mimeType, Buffer.from(image.base64, "base64"));
    const fileOriginal = image.personFile
      ? { kind: "file" as const, path: originalSource, mimeType, sizeBytes }
      : undefined;
    if (sizeBytes <= budget)
      return {
        name,
        mimeType,
        sizeBytes,
        source: originalSource,
        ...(fileOriginal ? { original: fileOriginal } : {}),
      } satisfies Resource;
    const { fitImage } = options;
    if (!fitImage)
      return yield* new MessageResourceError({ message: "Image preparation is unavailable" });
    const fitted = yield* Effect.tryPromise({
      try: () => fitImage(originalSource, budget),
      catch: imageFailure,
    });
    if (fitted.bytes.byteLength < 1 || fitted.bytes.byteLength > budget)
      return yield* imageFailure(imageTooLargeToSend());
    return {
      name,
      source: yield* stageImage(fitted.mediaType, fitted.bytes),
      mimeType: fitted.mediaType,
      sizeBytes: fitted.bytes.byteLength,
      width: fitted.width,
      height: fitted.height,
      original: fileOriginal ?? { kind: "kept", source: originalSource, mimeType, sizeBytes },
    } satisfies Resource;
  });
  return {
    prepareImages: Effect.fn("AgentRuntimeMessageResources.prepareImages")(function* (
      resources: MessageResources,
      images: NonNullable<AgentRuntimeMessage["images"]>,
    ) {
      const count = resources.filter(isImageResource).length + images.length;
      if (!count) return { resources, images: [] };
      if (count > AGENT_IMAGE_LIMITS.count)
        return yield* new MessageResourceError({ message: imageCountRefusal });
      const budget = promptImageBudget(count);
      const prepared = yield* Effect.forEach(resources, (resource) =>
        isImageResource(resource)
          ? prepareImage(resource.source, resource.name, budget, resource)
          : Effect.succeed(resource),
      );
      const composer = yield* Effect.forEach(images, ({ caption, source }, index) =>
        prepareImage(source, caption?.slice(0, 255) || `Image ${index + 1}`, budget),
      );
      return { resources: prepared, images: composer };
    }),
    localFiles: Effect.fn("AgentRuntimeMessageResources.localFiles")(function* (
      uploads: readonly AgentRuntimeMessageUpload[],
    ) {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-files-" });
      const unique = [...new Map(uploads.map((upload) => [upload.path, upload])).values()];
      const resources: MessageResources[number][] = [];
      for (const [index, upload] of unique.entries()) {
        if (!path.isAbsolute(upload.path)) continue;
        const { audio, pastedText } = upload;
        // The Agent would answer as if it had taken in a clip or a text that never reached it.
        const essential = audio !== undefined || pastedText !== undefined;
        const mimeType = audio
          ? audioInputMimeType(upload.path)
          : pastedText
            ? "text/plain"
            : lookupMimeType(upload.path);
        if (
          !mimeType ||
          !(
            mimeType.startsWith("audio/") ||
            mimeType.startsWith("text/") ||
            mimeType === "application/pdf" ||
            mimeType === "application/json" ||
            mimeType === "application/xml"
          )
        )
          continue;
        // A clip is read through a link, as the Agent would read the path in the message.
        const file = audio
          ? yield* fs.realPath(upload.path).pipe(Effect.orElseSucceed(() => upload.path))
          : upload.path;
        const info = yield* fs.lstat(file).pipe(Effect.option);
        if (
          info._tag === "None" ||
          info.value.type !== "File" ||
          (essential && Number(info.value.size) < 1)
        ) {
          if (!essential) continue;
          return yield* new MessageResourceError({
            message: `Couldn’t read ${upload.name}. Attach it again.`,
          });
        }
        const sizeBytes = Number(info.value.size);
        if (audio && sizeBytes > AUDIO_INPUT_MAX_BYTES)
          return yield* new MessageResourceError({
            message: `This audio clip is too large to send (about ${audioInputMebibytes(sizeBytes)} MiB). Trim or compress it to under ${audioInputMebibytes(AUDIO_INPUT_MAX_BYTES)} MiB and try again.`,
          });
        if (sizeBytes < 1 || sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) continue;
        const source = path.join(directory, String(index));
        const name = path.basename(upload.name).slice(0, 255);
        const limit = getProviderAttachmentLimitError(
          [...resources, { name, mimeType, sizeBytes, source }].map((resource) => ({
            ...resource,
            type: "file" as const,
          })),
        );
        if (limit) return yield* new MessageResourceError({ message: limit });
        const bytes = yield* Effect.tryPromise({
          try: () => readLocalFile(file),
          catch: (cause) => new MessageResourceError({ message: `Couldn’t read ${name}`, cause }),
        });
        if (bytes.byteLength !== sizeBytes)
          return yield* new MessageResourceError({ message: `Attachment changed: ${name}` });
        yield* fs.writeFile(source, bytes, { flag: "wx", mode: 0o400 });
        resources.push({
          name,
          mimeType,
          sizeBytes,
          source,
          ...(audio ? { audioInput: audio } : {}),
          ...(pastedText ? { pastedText } : {}),
        });
      }
      return resources;
    }),
    /** Each text pasted into a message, in the order of its files. */
    pastedTexts: Effect.fn("AgentRuntimeMessageResources.pastedTexts")(function* (
      resources: MessageResources,
    ) {
      return yield* Effect.forEach(
        resources.filter(({ pastedText }) => pastedText !== undefined),
        ({ name, source }) =>
          fs.readFileString(source).pipe(
            Effect.mapError(
              (cause) =>
                new MessageResourceError({
                  message: `Couldn’t read ${name}. Attach it again.`,
                  cause,
                }),
            ),
          ),
      );
    }),
    /** Puts other words in the place of each pasted text. A text without words is left out. */
    replacePastedTexts: Effect.fn("AgentRuntimeMessageResources.replacePastedTexts")(function* (
      resources: MessageResources,
      texts: readonly string[],
    ) {
      if (texts.length === 0) return resources;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-texts-" });
      const replaced: MessageResources[number][] = [];
      let next = 0;
      for (const resource of resources) {
        if (resource.pastedText === undefined) {
          replaced.push(resource);
          continue;
        }
        const source = path.join(directory, String(next));
        const text = texts[next++] ?? "";
        if (text === "") continue;
        yield* fs.writeFileString(source, text, { flag: "wx", mode: 0o400 });
        replaced.push({
          ...resource,
          source,
          sizeBytes: Buffer.byteLength(text),
          pastedText: describePastedText(text),
        });
      }
      return replaced;
    }),
    materializeFiles: Effect.fn("AgentRuntimeMessageResources.materializeFiles")(function* (
      resources: MessageResources,
    ) {
      if (!resources.some((resource) => resource.source.startsWith("data:"))) return resources;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-" });
      return yield* Effect.forEach(resources, (resource, index) =>
        Effect.gen(function* () {
          if (!resource.source.startsWith("data:")) return resource;
          const maximumBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
          if (resource.sizeBytes < 1 || resource.sizeBytes > maximumBytes)
            return yield* new MessageResourceError({
              message: "Attachment exceeds its byte budget",
            });
          const parsed = parseBase64DataUrl(resource.source);
          if (
            !parsed ||
            parsed.mimeType !== resource.mimeType.toLowerCase() ||
            parsed.base64.length > 4 * Math.ceil(maximumBytes / 3)
          )
            return yield* new MessageResourceError({
              message: "Attachment media payload is invalid",
            });
          // The canonical parser checks alphabet and padding before Buffer's permissive decoder.
          const bytes = Buffer.from(parsed.base64, "base64");
          if (bytes.byteLength !== resource.sizeBytes)
            return yield* new MessageResourceError({
              message: "Attachment resource changed",
            });
          const source = path.join(directory, String(index));
          yield* fs.writeFile(source, bytes, { flag: "wx", mode: 0o400 });
          return { ...resource, source };
        }),
      );
    }),
  };
});
