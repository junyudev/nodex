import type { ThreadRevertResponse, TurnStartParams } from "@nodex/codex-app-server-protocol/v2";
import { codexImageInputSource } from "../codex-image-input";
import { projectMessageText } from "../message-agent-input";
import {
  prepareCodexPrompt,
  type PrepareCodexPromptOptions,
  type PreparedCodexPrompt,
} from "../codex-prompt-preparation";
import {
  pastedTextAttachment,
  pastedTextNotes,
  splitPastedTextNotes,
} from "../pasted-text-attachments";
import type { CodexPromptImageInput } from "../types";
import {
  mergeCodexCanonicalTurnStates,
  type CodexCanonicalConversationState,
  type CodexCanonicalTurnState,
} from "./codex-conversation-state";
import { residentConversationTurns } from "./codex-turn-mutation";

export interface CanonicalEditOptions {
  readonly turnId: string;
  readonly message: string;
  readonly images: readonly CodexPromptImageInput[];
  /** Written images in occurrence order, with Library Files materialized before owner dispatch. */
  readonly writtenImages?: readonly CodexPromptImageInput[];
  /** The files of the pasted texts the message keeps. */
  readonly pastedTexts?: readonly string[];

  readonly serviceTier?: TurnStartParams["serviceTier"];
  readonly additionalContext?: TurnStartParams["additionalContext"];
  readonly writingBlockContextPrepared?: boolean;
}
export interface CanonicalEditClient {
  readonly getConversation: (id: string) => CodexCanonicalConversationState | undefined;
  readonly awaitSettings: (id: string) => Promise<void>;
  readonly supportsRevert: () => boolean;
  readonly resolveImageInput: PrepareCodexPromptOptions["resolveImageInput"];
  readonly revert: (id: string, beforeTurnId: string) => Promise<ThreadRevertResponse>;
  readonly applyRevert: (
    id: string,
    response: ThreadRevertResponse,
    turns: readonly CodexCanonicalTurnState[],
  ) => void;
  /** Capture bytes and validate before revert; clean up locally if preparation rejects. */
  readonly prepareStart: (
    request: TurnStartParams,
    original: CodexCanonicalTurnState,
    preparedPrompt: PreparedCodexPrompt,
  ) => Promise<{
    readonly start: () => Promise<unknown>;
    readonly release: () => void | Promise<void>;
  }>;
}

export function replaceCanonicalEditedPrompt(original: string, message: string): string {
  const marker = Array.from(original.matchAll(/## My request(?: for Codex)?:/g)).at(-1);
  return marker === undefined
    ? message
    : `${original.slice(0, marker.index).trimEnd()}\n## My request:\n${message}\n`;
}

/**
 * Rewrites any settled user Turn: the conversation reverts to just before it, so that Turn and
 * every later Turn leave history, then the rewritten message starts a new Turn. Runs on the owner
 * after follower dispatch, preserving non-image inputs before the authoritative replacement images.
 */
export async function editCanonicalUserTurn(
  client: CanonicalEditClient,
  id: string,
  options: CanonicalEditOptions,
): Promise<void> {
  const initial = client.getConversation(id);
  const original =
    initial &&
    mergeCodexCanonicalTurnStates(residentConversationTurns(initial), initial.turns).find(
      (turn) => turn.turnId === options.turnId,
    );
  if (!original) throw new Error("Turn not found for edit.");
  await client.awaitSettings(id);
  const state = client.getConversation(id);
  if (!state) throw new Error("Conversation state not found.");
  if (state.ephemeral || state.historyMode !== "paginated" || !client.supportsRevert())
    throw new Error("Editing messages requires a host with paginated history and message revert.");
  const turns = mergeCodexCanonicalTurnStates(residentConversationTurns(state), state.turns);
  const index = turns.findIndex((turn) => turn.turnId === original.turnId);
  if (original.turnId === null || index === -1) throw new Error("Turn not found for edit.");
  const removed = turns.slice(index);
  if (removed.some((turn) => turn.status === "inProgress"))
    throw new Error("Cannot edit a message while a turn is in progress.");
  const written = projectMessageText(options.message, {
    precedingImageCount: options.images.length,
  });
  const originals = original.params.input.filter(
    (item) => item.type === "image" || item.type === "localImage",
  );
  const findOriginal = (source: string) =>
    originals.find((item) => codexImageInputSource(item) === source);
  const { input: sentInput, pastedTexts } = splitPastedTextNotes(original.params.input);
  const keptTexts = pastedTexts.filter(({ source }) => options.pastedTexts?.includes(source));
  // Resolve the entire replacement before reverting, retaining exact native image fields.
  const prepared = await prepareCodexPrompt(
    written.text,
    { ...written, images: [...options.images, ...(options.writtenImages ?? written.images ?? [])] },
    {
      resolveImageInput: (source) => findOriginal(source) ?? client.resolveImageInput(source),
      allowEmptyTextPlaceholder: true,
    },
  );
  const textIndex = sentInput.findIndex((item) => item.type === "text");
  const input: TurnStartParams["input"] = (
    textIndex < 0
      ? [{ type: "text" as const, text: written.text, text_elements: [] }, ...sentInput]
      : sentInput.map((item, index) =>
          item.type === "text" && index === textIndex
            ? {
                ...item,
                text: replaceCanonicalEditedPrompt(item.text, written.text),
                text_elements: [],
              }
            : item,
        )
  ).filter((item) => item.type !== "image" && item.type !== "localImage");
  input.push(
    ...pastedTextNotes(
      keptTexts.map((pasted) => pastedTextAttachment(pasted.source, pasted)),
      !written.text.trim(),
    ).map((text) => ({ type: "text" as const, text, text_elements: [] })),
    ...prepared.inputItems
      .filter((item) => item.type === "image" || item.type === "localImage")
      .map(
        // Hosted file IDs bypass the prompt resolver; restore their native detail here too.
        (item) => findOriginal(codexImageInputSource(item)) ?? item,
      ),
  );
  // Freeze the current execution workspace with the retained bytes before changing history.
  const start = await client.prepareStart(
    {
      threadId: id,
      turnTrigger: "edit_user_message",
      input,
      cwd: state.cwd || undefined,
      serviceTier: options.serviceTier,
      additionalContext: options.additionalContext,
    },
    original,
    { ...prepared, inputItems: input, pendingInputItems: input },
  );
  try {
    const response = await client.revert(id, original.turnId);
    client.applyRevert(id, response, removed);
    await start.start();
  } finally {
    await start.release();
  }
}
