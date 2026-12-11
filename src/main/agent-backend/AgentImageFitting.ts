import * as Context from "effect/Context";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import { MAX_IMAGE_BYTES } from "../../shared/managed-assets";

/** What an Agent takes with one message: each image, all of them together, and their count. */
export const AGENT_IMAGE_LIMITS = {
  imageBytes: 5 * 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
  count: 20,
  /** The largest image read for fitting at all. */
  sourceBytes: MAX_IMAGE_BYTES,
} as const;

export interface PromptImageBytes {
  readonly mediaType: AgentPromptImage["mediaType"];
  readonly bytes: Uint8Array;
}

export interface FittedPromptImage {
  readonly mediaType: "image/png" | "image/jpeg";
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** Re-encodes an image from a local path or in-memory bytes to its inline budget. */
export type FitPromptImage = (
  source: string | Uint8Array,
  budgetBytes: number,
) => Promise<FittedPromptImage>;

/** The Host codec used to validate images and fit them for Agents. */
export class AgentImageFitting extends Context.Service<
  AgentImageFitting,
  { readonly fit: FitPromptImage; readonly validate: (bytes: Uint8Array) => Promise<void> }
>()("nodex/main/agent-backend/AgentImageFitting") {}

/** Keep decoder and filesystem details available in the cause. */
export const unreadableImage = (cause?: unknown): Error =>
  new Error("An image can’t be read. Remove it or add it again.", { cause });

export const imageTooLargeToSend = (): Error =>
  new Error("An image is too large to send to the Agent. Resize it and try again.");

export const imageCountRefusal = `Attach at most ${AGENT_IMAGE_LIMITS.count} images`;
export const promptImageBudget = (count: number): number =>
  Math.min(
    AGENT_IMAGE_LIMITS.imageBytes,
    Math.floor(AGENT_IMAGE_LIMITS.totalBytes / Math.max(1, count)),
  );

/**
 * Sends every image an Agent can take instead of failing or dropping the large ones: each gets
 * an equal share of what one message may carry, and only an image over its share is fitted.
 */
export async function fitPromptImages(
  images: readonly PromptImageBytes[],
  fit: FitPromptImage,
): Promise<readonly PromptImageBytes[]> {
  if (images.length > AGENT_IMAGE_LIMITS.count) throw new Error(imageCountRefusal);
  const budget = promptImageBudget(images.length);
  const fitted: PromptImageBytes[] = [];
  for (const image of images) {
    if (image.bytes.byteLength <= budget) {
      fitted.push(image);
      continue;
    }
    const smaller = await fit(image.bytes, budget);
    if (smaller.bytes.byteLength > budget) throw imageTooLargeToSend();
    fitted.push(smaller);
  }
  return fitted;
}
