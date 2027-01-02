import type {
  CheckedMessage,
  MessageWords,
  RewrittenMessage,
} from "@nodex/agent-runtime/contracts";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { AgentMessageMods } from "../../shared/agent-runtime-api";
import type {
  MessageModEntry,
  MessagePreview,
  MessagePreviewInput,
} from "../../shared/mods/messages";

import type { BackgroundMod, ModTrialRun } from "./ModBackground";

/** A guard stopped a message or could not check it. `message` is for the person. */
export class MessageHeld extends Data.TaggedError("MessageHeld")<{
  readonly message: string;
  readonly heldBy: readonly { readonly modId: string; readonly name: string }[];
}> {}

export interface ModMessageCheckInput extends MessageWords {
  readonly projectId: string | null;
  readonly from: "person" | "automation" | "agent";
  readonly without: readonly string[];
  readonly rewritable: boolean;
}

/**
 * Runs the Mods that take part in messages. Guards run first and finish in well under a second,
 * because nothing they are given can wait. Rewrites run when a message is handed to its Agent, and
 * guards check what they produced.
 */
export class ModMessages extends Context.Service<
  ModMessages,
  {
    /** The Mods that take part in what the person sends from this Project. */
    readonly list: (
      projectId: string | null,
    ) => Effect.Effect<readonly Omit<MessageModEntry, "glyphUrl" | "logoUrl">[]>;
    readonly check: (input: ModMessageCheckInput) => Effect.Effect<CheckedMessage, MessageHeld>;
    readonly rewrite: (
      input: Pick<ModMessageCheckInput, "projectId" | "from" | "without"> & {
        readonly messageId: string;
        readonly text: string;
        readonly rewriting: NonNullable<AgentMessageMods["rewriting"]>;
      },
    ) => Effect.Effect<RewrittenMessage>;
    /** Sends a message that is being rewritten as it was checked. */
    readonly skipRewrite: (messageId: string) => Effect.Effect<void>;
    /** What the Agent would receive. Nothing the Mods keep changes. */
    readonly preview: (
      input: Omit<MessagePreviewInput, "requestId">,
    ) => Effect.Effect<MessagePreview>;
    /** The same for one Mod alone, for its author. */
    readonly trial: (
      mod: BackgroundMod,
      text: string,
      run: ModTrialRun,
    ) => Effect.Effect<MessagePreview>;
  }
>()("nodex/host/mods/ModMessages") {}
