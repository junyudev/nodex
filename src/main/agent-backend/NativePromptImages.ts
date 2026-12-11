import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import { TemporaryAssets } from "../local-store/TemporaryAssets";
import {
  AGENT_IMAGE_LIMITS,
  AgentImageFitting,
  fitPromptImages,
  type PromptImageBytes,
} from "./AgentImageFitting";
import { agentRuntimeError } from "./AgentRuntimeError";
import type { AgentRuntimeError } from "./AgentRuntimeError";

import { imageExtensions, isNativePromptImageType } from "./PromptImageSource";

const toPromptImage = ({ mediaType, bytes }: PromptImageBytes): AgentPromptImage => ({
  mediaType,
  data: Buffer.from(bytes).toString("base64"),
});

export class NativePromptImages extends Context.Service<
  NativePromptImages,
  {
    /** Proves that the native codec can decode an image with positive dimensions. */
    readonly validate: (image: PromptImageBytes) => Effect.Effect<void, AgentRuntimeError>;
    /** Fits images already read to what an Agent takes with one message. */
    readonly fit: (
      images: readonly PromptImageBytes[],
    ) => Effect.Effect<readonly AgentPromptImage[], AgentRuntimeError>;
    readonly materialize: (image: AgentPromptImage) => Effect.Effect<string, AgentRuntimeError>;
  }
>()("nodex/main/agent-backend/NativePromptImages") {}

export const layer = Layer.effect(
  NativePromptImages,
  Effect.gen(function* () {
    const assets = yield* TemporaryAssets;
    const { fit, validate } = yield* AgentImageFitting;
    const failure = (cause: unknown) =>
      agentRuntimeError({
        operation: "Claude image input",
        reason: "request",
        retryable: true,
        cause,
      });
    return NativePromptImages.of({
      materialize: (image) =>
        Effect.tryPromise({
          try: async () => {
            if (image.data.length > AGENT_IMAGE_LIMITS.imageBytes * 1.4)
              throw new Error("The native image exceeds its size limit");
            const bytes = Buffer.from(image.data, "base64");
            if (
              !bytes.byteLength ||
              bytes.byteLength > AGENT_IMAGE_LIMITS.imageBytes ||
              !isNativePromptImageType(image.mediaType)
            )
              throw new Error("The native image is invalid");
            const result = await assets.saveUploadedImage({
              name: `claude-image${imageExtensions[image.mediaType]}`,
              mimeType: image.mediaType,
              bytes,
            });
            return result.source;
          },
          catch: (cause) =>
            agentRuntimeError({
              operation: "Claude history image",
              reason: "request",
              retryable: false,
              cause,
            }),
        }),
      validate: (image) =>
        Effect.tryPromise({
          try: () => validate(image.bytes),
          catch: failure,
        }).pipe(Effect.asVoid),
      fit: (images) =>
        Effect.tryPromise({
          try: async () => (await fitPromptImages(images, fit)).map(toPromptImage),
          catch: failure,
        }),
    });
  }),
);
