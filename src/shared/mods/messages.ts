import { MOD_NOTE_CONTEXT_KIND } from "@nodex/agent-runtime/message-words";
import type { AgentMessageMods, AgentModRef } from "../agent-runtime-api";

export { writtenWords } from "@nodex/agent-runtime/message-words";

/** Why a message was not sent: a guard stopped it, or could not check it. Nothing was stored. */
export interface HeldMessage {
  /** The reason for the person, one line for each Mod. A line names its Mod, so it stands alone. */
  readonly message: string;
  readonly heldBy: readonly AgentModRef[];
}

/**
 * What an Agent reads when its own message is held. The Mod's reason is for the person, and can
 * describe exactly what the Mod looks for.
 */
export const heldMessageForAgent = (heldBy: HeldMessage["heldBy"]): string =>
  `Nodex did not send this. ${heldBy.length > 1 ? "Mods" : "A Mod"} the person uses held it: ${heldBy
    .map(({ name }) => `“${name}”`)
    .join(", ")}.`;

/** What an Agent reads in place of a part a Mod hid. */
export const hiddenPart = (label: string): string => `[${label} hidden]`;

/** A note a Mod added beside the words. */
export interface ModNote {
  readonly name: string;
  readonly text: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export function readModNotes(context: unknown): readonly ModNote[] {
  if (!isRecord(context) || !Array.isArray(context.records)) return [];
  return context.records.flatMap((record: unknown) => {
    if (!isRecord(record) || record.kind !== MOD_NOTE_CONTEXT_KIND) return [];
    const { label: name, payload } = record;
    if (!isRecord(payload)) return [];
    return typeof name === "string" && typeof payload.text === "string"
      ? [{ name, text: payload.text }]
      : [];
  });
}

/** What Mods did to one message, for the person looking at it. */
export interface SentMessageMods extends Omit<AgentMessageMods, "written"> {
  readonly messageId: string;
  /** Exactly what the Agent reads. */
  readonly text: string;
  readonly notes: readonly ModNote[];
}

/** A Mod that takes part in the messages a person sends from one Project. */
export interface MessageModEntry {
  readonly id: string;
  readonly name: string;
  readonly glyphUrl: string | null;
  readonly logoUrl: string | null;
  /** What it hides, by label. Empty when it only rewrites. */
  readonly hides: readonly string[];
  readonly rewrites: boolean;
}

export interface MessagePreviewInput {
  /** Cancels an earlier preview with the same id. Empty text cancels it and starts none. */
  readonly requestId: string;
  readonly projectId: string | null;
  readonly text: string;
  readonly withoutMods: readonly string[];
  /** Stops after the checks, without a rewrite that could ask a model. */
  readonly checksOnly?: boolean;
}

/** What the Agent would receive if the person sent the words now. */
export type MessagePreview =
  | {
      readonly status: "ready";
      readonly text: string;
      readonly notes: readonly ModNote[];
      readonly changes: AgentMessageMods["changes"];
    }
  /** A guard stopped the message, or could not check it. */
  | ({ readonly status: "held" } & HeldMessage);
