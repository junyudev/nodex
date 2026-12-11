import { defineMessage, getIntl } from "@/lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { readAuthorizedImageFile, type FileReadAuthority } from "@/lib/library-file-resources";
import type { ComposerPickedFile } from "../../../../../../shared/ipc-api";
import { DEFAULT_CODEX_HOST_ID } from "../../../../../../shared/codex-host";
import { MAX_IMAGE_BYTES, MAX_IMAGE_SIZE_LABEL } from "../../../../../../shared/managed-assets";
import { fileSource } from "../../../../../../shared/file-resources";
import type { CopiedLibraryImage } from "../../../../../../shared/markdown";
import { uploadImageAsset } from "@/lib/assets";
import {
  clipboardImageName,
  resolveComposerImageMimeType,
} from "../../../../../../shared/composer-image-input";
import { isSupportedComposerImageFile } from "./composer-image-data-transfer";
import {
  createResolvedComposerImageAttachment,
  type ComposerImageAttachment,
  type ComposerImageAttachmentMaterialization,
} from "./composer-image-attachment-model";
import type { ResolvedComposerImageInput } from "@/lib/content-image";

type SetComposerImageAttachments = (
  update: (current: readonly ComposerImageAttachment[]) => readonly ComposerImageAttachment[],
) => void;

export const COMPOSER_IMAGE_INPUT_UNSUPPORTED_MESSAGE = defineMessage({
  id: "conversation.useComposerImageAttachments.unsupportedModel",
  defaultMessage: "This model does not support image inputs. Try a different model.",
});

/**
 * What a person reads when images are over the most Nodex takes. They are refused as they are
 * added, so nothing that cannot be sent waits in the Composer.
 */
export function composerImagesTooLargeMessage(filenames: readonly string[]): string {
  return getIntl().formatMessage(
    {
      id: "conversation.useComposerImageAttachments.imagesTooLarge",
      defaultMessage:
        "{count, plural, one {“{filename}” is} other {# images are}} too large. Images can be up to {limit}.",
    },
    { count: filenames.length, filename: filenames[0] ?? "", limit: MAX_IMAGE_SIZE_LABEL },
  );
}

const readFileFailedMessage = (filename: string): string =>
  getIntl().formatMessage(
    {
      id: "conversation.useComposerImageAttachments.readFileFailed",
      defaultMessage: "Could not read {filename}",
    },
    { filename },
  );

export interface ComposerImageAttachmentAdapters {
  readonly createId: () => string;
  readonly readFileAsDataUrl: (file: File) => Promise<string>;
  readonly materializeFile: (
    file: File,
    origin: "paste" | "drop",
  ) => Promise<ComposerImageAttachmentMaterialization>;
}

export interface ComposerImageAttachmentController {
  addFiles(files: readonly File[], origin: "paste" | "drop"): Promise<void>;
  addPickedFiles(files: readonly ComposerPickedFile[]): void;
  addResolvedImages(images: readonly ResolvedComposerImageInput[]): void;
  syncResolvedImages(
    origin: Extract<ResolvedComposerImageInput["origin"], "image-editor">,
    images: readonly ResolvedComposerImageInput[],
  ): void;
  remove(id: string): void;
  clear(): void;
}

export function readComposerImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const mimeType = resolveComposerImageMimeType({
      filename: file.name,
      mimeType: file.type,
    });
    if (!mimeType) {
      reject(
        new Error(
          getIntl().formatMessage({
            id: "conversation.useComposerImageAttachments.unsupportedImage",
            defaultMessage: "Image type is unsupported",
          }),
        ),
      );
      return;
    }
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        reader.error ??
          new Error(
            getIntl().formatMessage({
              id: "conversation.useComposerImageAttachments.readFailed",
              defaultMessage: "Could not read image",
            }),
          ),
      );
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.startsWith("data:")) {
        resolve(reader.result.replace(/^data:[^;,]*/u, `data:${mimeType}`));
        return;
      }
      reject(
        new Error(
          getIntl().formatMessage({
            id: "conversation.useComposerImageAttachments.invalidImageResult",
            defaultMessage: "Image reader returned an invalid result",
          }),
        ),
      );
    };
    reader.readAsDataURL(file);
  });
}

async function materializeFile(
  file: File,
  origin: "paste" | "drop",
): Promise<ComposerImageAttachmentMaterialization> {
  if (origin === "drop") {
    const droppedPath = window.api?.getPathForFile?.(file).trim() ?? "";
    if (droppedPath) {
      return {
        hostId: DEFAULT_CODEX_HOST_ID,
        managedSource: null,
        localPath: droppedPath,
      };
    }
  }

  const managedSource = await uploadImageAsset(file);
  const localPath = window.api?.resolveManagedAssetPath?.(managedSource)?.trim() ?? "";
  if (!localPath)
    throw new Error(
      getIntl().formatMessage({
        id: "conversation.useComposerImageAttachments.pathUnavailable",
        defaultMessage: "Image was saved but its local path is unavailable",
      }),
    );
  return { hostId: DEFAULT_CODEX_HOST_ID, managedSource, localPath };
}

const DEFAULT_ADAPTERS: ComposerImageAttachmentAdapters = {
  createId: () => `image_${crypto.randomUUID()}`,
  readFileAsDataUrl: readComposerImageFileAsDataUrl,
  materializeFile,
};

function getPickedFilename(file: ComposerPickedFile): string {
  return file.label.trim() || file.path.split(/[\\/]/u).filter(Boolean).at(-1) || "Image";
}

function inferPickedMimeType(file: ComposerPickedFile): string {
  if (file.mimeType?.trim()) return file.mimeType;
  const dataMime = file.imageDataUrl?.match(/^data:([^;,]+)/iu)?.[1];
  return dataMime ?? "image/png";
}

function resolveFileAttachmentName(file: File, origin: "paste" | "drop"): string {
  const filename = origin === "paste" ? clipboardImageName(file.name) : file.name;
  if (filename.trim() && filename !== "Pasted image") return filename;
  const mimeType =
    resolveComposerImageMimeType({
      filename: file.name,
      mimeType: file.type,
    }) ?? "image/png";
  const extension =
    mimeType === "image/jpeg" || mimeType === "image/jpg"
      ? "jpg"
      : mimeType === "image/x-png"
        ? "png"
        : mimeType.slice("image/".length);
  return `${origin === "paste" ? "Pasted image" : "Image"}.${extension}`;
}

/** An image copied from Nodex attaches as the image itself, read from its Library File. */
export function addCopiedLibraryImages(
  controller: Pick<ComposerImageAttachmentController, "addFiles">,
  authority: FileReadAuthority,
  images: readonly CopiedLibraryImage[],
): void {
  void Promise.all(
    images.map(({ fileId }) => readAuthorizedImageFile(authority, fileSource(fileId))),
  ).then(
    (files) => controller.addFiles(files, "paste"),
    () =>
      toast.danger(
        getIntl().formatMessage({
          id: "conversation.useComposerImageAttachments.copiedImageFailed",
          defaultMessage: "Couldn’t attach the copied image",
        }),
        { id: "composer-library-paste" },
      ),
  );
}

export function useComposerImageAttachments(input: {
  readonly attachments: readonly ComposerImageAttachment[];
  readonly setAttachments: SetComposerImageAttachments;
  readonly scopeKey?: string;
  readonly enabled: boolean;
  readonly unavailableReason?: string | null;
  readonly onError: (message: string) => void;
  readonly onRemove?: (id: string) => void;
  readonly adapters?: Partial<ComposerImageAttachmentAdapters>;
}): ComposerImageAttachmentController {
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const latestRef = useRef(input);

  const adaptersRef = useRef<ComposerImageAttachmentAdapters>({
    ...DEFAULT_ADAPTERS,
    ...input.adapters,
  });
  useLayoutEffect(() => {
    latestRef.current = input;
    adaptersRef.current = { ...DEFAULT_ADAPTERS, ...input.adapters };
  }, [input]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);
  const scopeRef = useRef(input.scopeKey);
  useLayoutEffect(() => {
    if (scopeRef.current === input.scopeKey) return;
    scopeRef.current = input.scopeKey;
    generationRef.current += 1;
  }, [input.scopeKey]);

  const isCurrent = (generation: number, scopeKey: string | undefined): boolean =>
    mountedRef.current &&
    generationRef.current === generation &&
    latestRef.current.scopeKey === scopeKey;

  const patchMaterialization = (
    id: string,
    generation: number,
    scopeKey: string | undefined,
    result: ComposerImageAttachmentMaterialization | null,
  ) => {
    if (!isCurrent(generation, scopeKey)) return;
    latestRef.current.setAttachments((current) =>
      current.map((attachment) => {
        if (attachment.id !== id || attachment.generation !== generation) return attachment;
        return {
          ...attachment,
          materialization: result,
          materializationStatus: result ? "ready" : "failed",
        };
      }),
    );
  };

  const addFiles = async (files: readonly File[], origin: "paste" | "drop"): Promise<void> => {
    const imageFiles = files.filter(isSupportedComposerImageFile);
    if (imageFiles.length === 0) return;
    if (!latestRef.current.enabled) {
      latestRef.current.onError(
        latestRef.current.unavailableReason ??
          getIntl().formatMessage(COMPOSER_IMAGE_INPUT_UNSUPPORTED_MESSAGE),
      );
      return;
    }
    const tooLarge = imageFiles.filter((file) => file.size > MAX_IMAGE_BYTES);
    if (tooLarge.length > 0)
      latestRef.current.onError(
        composerImagesTooLargeMessage(
          tooLarge.map((file) => resolveFileAttachmentName(file, origin)),
        ),
      );
    const supportedFiles = imageFiles.filter((file) => file.size <= MAX_IMAGE_BYTES);
    if (supportedFiles.length === 0) return;

    const generation = generationRef.current;
    const scopeKey = latestRef.current.scopeKey;
    const operations = supportedFiles.map((file) => {
      const id = adaptersRef.current.createId();
      const filename = resolveFileAttachmentName(file, origin);
      const mimeType =
        resolveComposerImageMimeType({
          filename,
          mimeType: file.type,
        }) ?? "image/png";
      let materialization: ComposerImageAttachmentMaterialization | null = null;
      let materializationStatus: ComposerImageAttachment["materializationStatus"] = "pending";
      const materializationPromise = adaptersRef.current
        .materializeFile(file, origin)
        .then((result) => {
          materialization = result;
          materializationStatus = "ready";
          patchMaterialization(id, generation, scopeKey, result);
        })
        .catch(() => {
          materializationStatus = "failed";
          patchMaterialization(id, generation, scopeKey, null);
        });
      const readPromise = adaptersRef.current
        .readFileAsDataUrl(file)
        .then((src) => ({ filename, id, mimeType, src }))
        .catch((error: unknown) => {
          latestRef.current.onError(
            error instanceof Error ? error.message : readFileFailedMessage(filename),
          );
          return null;
        });
      return {
        readPromise,
        materializationPromise,
        readMaterialization: () => ({ materialization, materializationStatus }),
      };
    });

    const readResults = await Promise.all(operations.map((operation) => operation.readPromise));
    if (isCurrent(generation, scopeKey)) {
      const next = readResults.flatMap((result, index): ComposerImageAttachment[] => {
        if (!result) return [];
        const state = operations[index]?.readMaterialization();
        return [
          {
            id: result.id,
            filename: result.filename,
            mimeType: result.mimeType,
            src: result.src,
            origin,
            materialization: state?.materialization ?? null,
            materializationStatus: state?.materializationStatus ?? "pending",
            uploadStatus: "idle",
            generation,
          },
        ];
      });
      if (next.length > 0) {
        latestRef.current.setAttachments((current) => [...current, ...next]);
      }
    }

    await Promise.all(operations.map((operation) => operation.materializationPromise));
  };

  const addResolvedImages = (images: readonly ResolvedComposerImageInput[]) => {
    if (images.length === 0) return;
    if (!latestRef.current.enabled) {
      latestRef.current.onError(
        latestRef.current.unavailableReason ??
          getIntl().formatMessage(COMPOSER_IMAGE_INPUT_UNSUPPORTED_MESSAGE),
      );
      return;
    }
    const generation = generationRef.current;
    const next = images.flatMap((value): ComposerImageAttachment[] => {
      const attachment = createResolvedComposerImageAttachment({
        value,
        id: adaptersRef.current.createId(),
        generation,
      });
      return attachment ? [attachment] : [];
    });
    latestRef.current.setAttachments((current) => {
      const byId = new Map(current.map((attachment) => [attachment.id, attachment]));
      for (const attachment of next) byId.set(attachment.id, attachment);
      return [...byId.values()];
    });
  };

  const addPickedFiles = (files: readonly ComposerPickedFile[]) => {
    // Main reads a picked image only within the bound; one it could not read says why.
    const unread = latestRef.current.enabled ? files.filter((file) => !file.imageDataUrl) : [];
    const tooLarge = unread.filter((file) => (file.bytes ?? 0) > MAX_IMAGE_BYTES);
    if (tooLarge.length > 0)
      latestRef.current.onError(composerImagesTooLargeMessage(tooLarge.map(getPickedFilename)));
    for (const file of unread) {
      if (tooLarge.includes(file)) continue;
      latestRef.current.onError(readFileFailedMessage(getPickedFilename(file)));
    }
    const images = files.flatMap((file): ResolvedComposerImageInput[] => {
      if (!file.imageDataUrl) return [];
      return [
        {
          filename: getPickedFilename(file),
          mimeType: inferPickedMimeType(file),
          src: file.imageDataUrl,
          origin: "picker",
          localPath: file.path,
          hostId: DEFAULT_CODEX_HOST_ID,
        },
      ];
    });
    addResolvedImages(images);
  };

  const syncResolvedImages = (
    origin: "image-editor",
    images: readonly ResolvedComposerImageInput[],
  ) => {
    if (images.length > 0 && !latestRef.current.enabled) {
      latestRef.current.onError(
        latestRef.current.unavailableReason ??
          getIntl().formatMessage(COMPOSER_IMAGE_INPUT_UNSUPPORTED_MESSAGE),
      );
      return;
    }
    const generation = generationRef.current;
    const next = images.flatMap((value): ComposerImageAttachment[] => {
      const attachment = createResolvedComposerImageAttachment({
        value: { ...value, origin },
        id: adaptersRef.current.createId(),
        generation,
      });
      return attachment ? [attachment] : [];
    });
    latestRef.current.setAttachments((current) => [
      ...current.filter((attachment) => attachment.origin !== origin),
      ...next.filter(
        (attachment) =>
          !current.some((existing) => existing.origin !== origin && existing.id === attachment.id),
      ),
    ]);
  };

  const [controller] = useState<ComposerImageAttachmentController>(() => ({
    addFiles,
    addPickedFiles,
    addResolvedImages,
    syncResolvedImages,
    remove: (id: string) => {
      latestRef.current.setAttachments((current) =>
        current.filter((attachment) => attachment.id !== id),
      );
      latestRef.current.onRemove?.(id);
    },
    clear: () => {
      generationRef.current += 1;
      latestRef.current.setAttachments(() => []);
    },
  }));
  return controller;
}
