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

/** Decodes one image to check readability and re-encodes it if it exceeds its byte budget. */
export type FitPromptImage = (
  image: PromptImageBytes,
  budgetBytes: number,
) => Promise<PromptImageBytes>;

/** The Host codec used to validate images and fit them for Agents. */
export class AgentImageFitting extends Context.Service<
  AgentImageFitting,
  { readonly fit: FitPromptImage }
>()("nodex/main/agent-backend/AgentImageFitting") {}

/** Keep decoder and filesystem details available in the cause. */
export const unreadableImage = (cause?: unknown): Error =>
  new Error("An image can’t be read. Remove it or add it again.", { cause });

export const imageTooLargeToSend = (): Error =>
  new Error("An image is too large to send to the Agent. Resize it and try again.");

/**
 * Sends every image an Agent can take instead of failing or dropping the large ones: each gets
 * an equal share of what one message may carry, and only an image over its share is fitted.
 */
export async function fitPromptImages(
  images: readonly PromptImageBytes[],
  fit: FitPromptImage,
): Promise<readonly PromptImageBytes[]> {
  if (images.length > AGENT_IMAGE_LIMITS.count) throw new Error("Attach at most 20 images");
  const budget = Math.min(
    AGENT_IMAGE_LIMITS.imageBytes,
    Math.floor(AGENT_IMAGE_LIMITS.totalBytes / Math.max(1, images.length)),
  );
  const fitted: PromptImageBytes[] = [];
  for (const image of images) {
    if (image.bytes.byteLength <= budget) {
      fitted.push(image);
      continue;
    }
    const smaller = await fit(image, budget);
    if (smaller.bytes.byteLength > budget) throw imageTooLargeToSend();
    fitted.push(smaller);
  }
  return fitted;
}
