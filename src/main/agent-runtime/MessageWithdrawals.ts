import * as Context from "effect/Context";

/** Messages whose last answer is remembered, far more than can be on their way at once. */
const REMEMBERED_MESSAGES = 1_024;
export const MESSAGE_WITHDRAWN = "This message was taken back before it was sent";

/**
 * Decides, for every message, whether the chat took it or the person took it back first. Main
 * admits a message before the Agent Runtime commits it, and a chat's first message before its
 * Session becomes that chat, so this one answer orders the two however late either side learns of
 * the other: a withdrawn message can no longer start work, and an admitted one can only be stopped.
 */
export const makeMessageWithdrawals = () => {
  const answers = new Map<string, "admitted" | "withdrawn">();
  const settle = (messageId: string, answer: "admitted" | "withdrawn"): boolean => {
    const earlier = answers.get(messageId);
    if (earlier !== undefined) return earlier === answer;
    answers.set(messageId, answer);
    if (answers.size > REMEMBERED_MESSAGES) answers.delete(answers.keys().next().value!);
    return true;
  };
  return {
    withdrawn: (messageId: string): boolean => answers.get(messageId) === "withdrawn",
    /** False when the person took the message back; the chat must not receive it. */
    admit: (messageId: string): boolean => settle(messageId, "admitted"),
    /** False when the chat may already hold the message, so stopping it is what remains. */
    withdraw: (messageId: string): boolean => settle(messageId, "withdrawn"),
  };
};

export class MessageWithdrawals extends Context.Service<
  MessageWithdrawals,
  ReturnType<typeof makeMessageWithdrawals>
>()("nodex/main/agent-runtime/MessageWithdrawals") {}
