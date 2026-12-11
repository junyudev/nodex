import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type AgentRuntimeOperations,
} from "@nodex/agent-runtime/contracts";
import { inferImageExtension, parseBase64DataUrl } from "@nodex/agent-runtime/image-mime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { lookup as lookupMimeType } from "mime-types";
import type { AgentRuntimeMessageUpload } from "../../shared/agent-runtime-api";
import { IMAGE_SIZE_LIMIT_MESSAGE, MAX_IMAGE_DATA_URL_LENGTH } from "../../shared/managed-assets";
import { AGENT_IMAGE_LIMITS, unreadableImage } from "../agent-backend/AgentImageFitting";
import { readLocalFile } from "../ipc/handlers/file-local-import";

export type MessageResources = AgentRuntimeOperations["attachments.import"]["input"]["attachments"];

class MessageResourceError extends Schema.TaggedError<MessageResourceError>()(
  "MessageResourceError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

/** Inline media crosses the process boundary as private files, never aggregated base64. */
export const make = Effect.fn("AgentRuntimeMessageResources.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unreadableResource = (cause?: unknown) =>
    new MessageResourceError({ message: unreadableImage().message, cause });
  const readImageSource = Effect.fn("AgentRuntimeMessageResources.readImageSource")(function* (
    resource: MessageResources[number],
  ) {
    if (resource.sizeBytes > AGENT_IMAGE_LIMITS.sourceBytes)
      return yield* new MessageResourceError({
        message: IMAGE_SIZE_LIMIT_MESSAGE,
      });
    if (!Number.isSafeInteger(resource.sizeBytes) || resource.sizeBytes < 1)
      return yield* unreadableResource();
    if (resource.source.startsWith("data:")) {
      if (resource.source.length > MAX_IMAGE_DATA_URL_LENGTH)
        return yield* new MessageResourceError({
          message: IMAGE_SIZE_LIMIT_MESSAGE,
        });
      const parsed = parseBase64DataUrl(resource.source);
      if (
        !parsed ||
        parsed.mimeType !== resource.mimeType ||
        Buffer.byteLength(parsed.base64, "base64") !== resource.sizeBytes
      )
        return yield* unreadableResource();
      return Buffer.from(parsed.base64, "base64");
    }
    if (!path.isAbsolute(resource.source)) return yield* unreadableResource();
    const bytes = yield* Effect.tryPromise({
      try: () => readLocalFile(resource.source),
      catch: unreadableResource,
    });
    if (bytes.byteLength !== resource.sizeBytes) return yield* unreadableResource();
    return bytes;
  });
  return {
    /** Give the shared Composer fitter stable, privately scoped sources named for their MIME. */
    imageSources: Effect.fn("AgentRuntimeMessageResources.imageSources")(function* (
      images: MessageResources,
    ) {
      if (images.length === 0) return [];
      const directory = yield* fs
        .makeTempDirectoryScoped({ prefix: "nodex-message-images-" })
        .pipe(Effect.mapError(unreadableResource));
      return yield* Effect.forEach(images, (image, index) =>
        Effect.gen(function* () {
          const bytes = yield* readImageSource(image);
          const source = path.join(directory, `${index}${inferImageExtension(image)}`);
          yield* fs
            .writeFile(source, bytes, { flag: "wx", mode: 0o400 })
            .pipe(Effect.mapError(unreadableResource));
          return { source };
        }),
      );
    }),
    localFiles: Effect.fn("AgentRuntimeMessageResources.localFiles")(function* (
      uploads: readonly AgentRuntimeMessageUpload[],
    ) {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-files-" });
      const unique = [...new Map(uploads.map((upload) => [upload.path, upload])).values()];
      const resources: MessageResources[number][] = [];
      for (const [index, upload] of unique.entries()) {
        if (!path.isAbsolute(upload.path)) continue;
        const mimeType = lookupMimeType(upload.path);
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
        const info = yield* fs.lstat(upload.path).pipe(Effect.option);
        if (info._tag === "None" || info.value.type !== "File") continue;
        const sizeBytes = Number(info.value.size);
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
          try: () => readLocalFile(upload.path),
          catch: (cause) => new MessageResourceError({ message: `Couldn’t read ${name}`, cause }),
        });
        if (bytes.byteLength !== sizeBytes)
          return yield* new MessageResourceError({ message: `Attachment changed: ${name}` });
        yield* fs.writeFile(source, bytes, { flag: "wx", mode: 0o400 });
        resources.push({ name, mimeType, sizeBytes, source });
      }
      return resources;
    }),
    materialize: Effect.fn("AgentRuntimeMessageResources.materialize")(function* (
      resources: MessageResources,
    ) {
      if (!resources.some((resource) => resource.source.startsWith("data:"))) return resources;
      const limit = getProviderAttachmentLimitError(
        resources.map((resource) => ({
          ...resource,
          type: resource.mimeType.startsWith("image/") ? ("image" as const) : ("file" as const),
        })),
      );
      if (limit) return yield* new MessageResourceError({ message: limit });
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-message-" });
      return yield* Effect.forEach(resources, (resource, index) =>
        Effect.gen(function* () {
          if (!resource.source.startsWith("data:")) return resource;
          const maximumBytes = resource.mimeType.startsWith("image/")
            ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
            : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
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
