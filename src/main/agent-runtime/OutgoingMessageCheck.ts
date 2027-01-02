import {
  guardMods,
  isRewritableText,
  mapContextWords,
  withoutModNotes,
} from "@nodex/agent-runtime/message-words";
import { describePastedText } from "@nodex/agent-runtime/pasted-text";
import * as Effect from "effect/Effect";
import type { ModMessageCheckInput, ModMessages } from "../../host/mods/ModMessages";
import type { AgentMessageMods, AgentRuntimeMessage } from "../../shared/agent-runtime-api";
import { chatTitleFromWords, type ChatNaming } from "../../shared/session-title";

/** What guards left of a message and of the words that name its chat. */
export interface OutgoingWords extends Pick<AgentRuntimeMessage, "text" | "context"> {
  readonly title: string;
  readonly pastedTexts: readonly string[];
  /** What the message keeps about its Mods, or undefined when none took part. */
  readonly mods: AgentMessageMods | undefined;
}

/** Without Mods every word stays as it is. */
const unchecked: ModMessages["Service"]["check"] = ({ text, parts }) =>
  Effect.succeed({ text, parts });

/**
 * Shows a message to Mods before the Runtime, Core or a branch and folder name has any of it. A
 * chat is named here as well: words are cut to a title only once they were checked in full.
 */
export const checkOutgoingWords = Effect.fn("OutgoingMessageCheck.check")(function* (
  mods: Pick<ModMessages["Service"], "check"> | undefined,
  input: Pick<ModMessageCheckInput, "projectId" | "from" | "without"> & {
    /** Absent when the chat already has its name. */
    readonly title?: ChatNaming;
    readonly message: Pick<AgentRuntimeMessage, "text" | "context">;
    readonly pastedTexts: readonly string[];
    /** False for words Nodex put together itself, which stay as they are unless a guard objects. */
    readonly rewritable?: boolean;
  },
) {
  const { title = { words: "" }, message, pastedTexts, rewritable = true, ...sender } = input;
  const check = mods?.check ?? unchecked;
  // A message that is sent again leaves the notes of its earlier hand-over behind.
  const context = message.context && withoutModNotes(message.context);
  const contextWords: string[] = [];
  if (context)
    mapContextWords(context, (words) => {
      contextWords.push(words);
      return words;
    });
  const checked = yield* check({
    ...sender,
    rewritable: rewritable && isRewritableText(message.text),
    text: message.text,
    parts: [...contextWords, ...pastedTexts],
  });
  const checkedPastes = checked.parts.slice(contextWords.length);

  const naming = typeof title === "string" ? title : title.words;
  const checkedNaming =
    naming.trim() === ""
      ? describePastedText(checkedPastes[0] ?? "").preview
      : naming === message.text
        ? checked.text
        : (yield* check({ ...sender, rewritable: false, text: naming, parts: [] })).text;
  let next = 0;
  return {
    title: (typeof title === "string" && checkedNaming.trim()) || chatTitleFromWords(checkedNaming),
    text: checked.text,
    ...(context ? { context: mapContextWords(context, () => checked.parts[next++] ?? "") } : {}),
    pastedTexts: checkedPastes,
    mods: guardMods({ ...checked.mods, from: sender.from, without: sender.without }),
  } satisfies OutgoingWords;
});
