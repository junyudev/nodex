import type { ProviderAdapterV2 } from "@nodex/provider-core/server/ProviderAdapter";
import type { OrchestrationV2ProviderCapabilities } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * A chat keeps its own system prompt for good, so an Agent that would ignore it is refused instead
 * of quietly answering with its standard one.
 */
export class SystemPromptUnsupportedError extends Schema.TaggedError<SystemPromptUnsupportedError>()(
  "SystemPromptUnsupportedError",
  { message: Schema.String },
) {}

export const systemPromptUnsupported = () =>
  new SystemPromptUnsupportedError({
    message:
      "This Agent can’t use a chat’s own system prompt. Choose another Agent, or start a new chat with the standard one.",
  });

export const replacesSystemPrompt = ({ context }: OrchestrationV2ProviderCapabilities): boolean =>
  context.replacesSystemPrompt === true;

export const requireSystemPromptSupport = Effect.fn("requireSystemPromptSupport")(function* (
  adapter: ProviderAdapterV2["Service"],
) {
  if (!replacesSystemPrompt(yield* adapter.getCapabilities()))
    return yield* systemPromptUnsupported();
});
