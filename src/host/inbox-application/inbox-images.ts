import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { CodexPromptImageInput } from "../../shared/types";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import {
  MAX_LIBRARY_READ_LIMIT,
  type LibraryModuleReadResult,
  type LibraryReadValue,
} from "../../shared/library-module";
import type { LibraryFileVersion } from "../../shared/library-files";
import { parseFileSource } from "../../shared/file-resources";
import {
  AGENT_IMAGE_LIMITS,
  type PromptImageBytes,
} from "../../main/agent-backend/AgentImageFitting";
import { NativePromptImages } from "../../main/agent-backend/NativePromptImages";
import { isNativePromptImageType } from "../../main/agent-backend/PromptImageSource";
import type { MessageResources } from "../../main/agent-runtime/AgentRuntimeMessageResources";
import type { CoreInboxMessageImage } from "../../main/core-client/inbox-adapter";
import { FileExportRuntime } from "../../main/library-application/FileExportRuntime";
import { LibraryModule } from "../../main/library-application/LibraryModule";

export interface LoadedInboxImages {
  readonly images: readonly AgentPromptImage[];
  /** One-based positions in the supplied references, even when earlier images are unavailable. */
  readonly attachedMarkers: readonly number[];
}

const imageMarker = (marker: number) => `[Image #${marker}]`;
const libraryRoute = { kind: "library" } as const;
const versionInput = (image: CoreInboxMessageImage, version: LibraryFileVersion) => ({
  fileId: image.file_id,
  source: { kind: "direct" } as const,
  version: version.version,
});

export const inboxPromptImages = (loaded: LoadedInboxImages): CodexPromptImageInput[] =>
  loaded.images.map((image, index) => ({
    source: `data:${image.mediaType};base64,${image.data}`,
    caption: imageMarker(loaded.attachedMarkers[index]!),
  }));

/** File heads are mutable. Read only immutable versions of the bytes the person reviewed. */
const makeReviewedImages = Effect.gen(function* () {
  const library = yield* LibraryModule;
  const readReviewedImage = Effect.fnUntraced(function* <A>(
    image: CoreInboxMessageImage,
    readVersion: (
      image: CoreInboxMessageImage,
      version: LibraryFileVersion,
    ) => Effect.Effect<A | null>,
  ) {
    let cursor: string | null = null;
    while (true) {
      const result: Option.Option<LibraryModuleReadResult> = yield* library
        .read(libraryRoute, {
          read: {
            mode: "file_versions",
            file_id: image.file_id,
            limit: MAX_LIBRARY_READ_LIMIT,
            cursor,
          },
        })
        .pipe(Effect.option);
      if (Option.isNone(result) || !result.value.ok) return null;
      const snapshot: LibraryReadValue = result.value.value.value;
      if (snapshot.kind !== "file_versions") return null;
      for (const version of snapshot.value.items) {
        if (version.blob_etag !== image.content_hash) continue;
        const loaded = yield* readVersion(image, version);
        if (loaded !== null) return loaded;
      }
      if (
        !snapshot.value.has_more ||
        !snapshot.value.next_cursor ||
        snapshot.value.next_cursor === cursor
      )
        return null;
      cursor = snapshot.value.next_cursor;
    }
  });
  return Effect.fnUntraced(function* <A>(
    references: readonly CoreInboxMessageImage[],
    readVersion: (
      image: CoreInboxMessageImage,
      version: LibraryFileVersion,
    ) => Effect.Effect<A | null>,
  ) {
    const images: A[] = [];
    const attachedMarkers: number[] = [];
    for (const [index, reference] of references.entries()) {
      if (images.length >= AGENT_IMAGE_LIMITS.count) break;
      if (parseFileSource(reference.source) !== reference.file_id) continue;
      const image = yield* readReviewedImage(reference, readVersion);
      if (image === null) continue;
      images.push(image);
      attachedMarkers.push(index + 1);
    }
    return { images, attachedMarkers };
  });
});

const makeReadImageBytes = Effect.gen(function* () {
  const library = yield* LibraryModule;
  return Effect.fnUntraced(function* (
    image: CoreInboxMessageImage,
    version: LibraryFileVersion,
  ): Effect.fn.Return<PromptImageBytes | null> {
    const file = yield* library
      .readFileBlob(libraryRoute, versionInput(image, version))
      .pipe(Effect.option);
    if (Option.isNone(file)) return null;
    const { mimeType, bytes } = file.value;
    if (
      !isNativePromptImageType(mimeType) ||
      !bytes.byteLength ||
      bytes.byteLength > AGENT_IMAGE_LIMITS.sourceBytes ||
      createHash("sha256").update(bytes).digest("hex") !== image.content_hash
    )
      return null;
    return { mediaType: mimeType, bytes };
  });
});

export const makeInboxImageLoader = Effect.gen(function* () {
  const load = yield* makeReviewedImages;
  const read = yield* makeReadImageBytes;
  const promptImages = yield* NativePromptImages;
  return Effect.fn("InboxImages.load")(function* (
    references: readonly CoreInboxMessageImage[],
  ): Effect.fn.Return<LoadedInboxImages> {
    const { images, attachedMarkers } = yield* load(references, (image, version) =>
      Effect.gen(function* () {
        const bytes = yield* read(image, version);
        if (!bytes) return null;
        return (yield* promptImages.validate(bytes).pipe(Effect.option))._tag === "Some"
          ? bytes
          : null;
      }),
    );
    if (images.length === 0) return { images: [], attachedMarkers: [] };
    const fitted = yield* promptImages.fit(images).pipe(Effect.option);
    if (Option.isNone(fitted)) return { images: [], attachedMarkers: [] };
    return { images: fitted.value, attachedMarkers };
  });
});

/** Pass reviewed Library images to the Runtime chat’s shared image preparation. */
export const makeInboxImageResources = Effect.gen(function* () {
  const load = yield* makeReviewedImages;
  const exports = yield* FileExportRuntime;
  return Effect.fn("InboxImages.resources")(function* (
    references: readonly CoreInboxMessageImage[],
  ) {
    const { images, attachedMarkers } = yield* load(references, (image, version) =>
      Effect.gen(function* () {
        const { mime_type: mimeType, byte_length: sizeBytes } = version;
        if (
          !isNativePromptImageType(mimeType) ||
          sizeBytes < 1 ||
          sizeBytes > AGENT_IMAGE_LIMITS.sourceBytes
        )
          return null;
        const result = yield* exports
          .materialize(libraryRoute, versionInput(image, version))
          .pipe(Effect.option);
        return Option.isSome(result) ? { source: result.value, mimeType, sizeBytes } : null;
      }),
    );
    return {
      resources: images.map((image, index) => ({
        ...image,
        name: imageMarker(attachedMarkers[index]!),
      })) satisfies MessageResources,
      attachedMarkers,
    };
  });
});
