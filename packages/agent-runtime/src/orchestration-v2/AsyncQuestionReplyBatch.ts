import type {
  OrchestrationV2QuestionReplies,
  OrchestrationV2UserInputQuestion,
  ProviderUserInputAnswers,
} from "@nodex/runtime-contracts";

export type AsyncQuestionReply = OrchestrationV2QuestionReplies["replies"][number];

type AnswerAttachments = {
  readonly [questionId: string]: ReadonlyArray<{ readonly id: string }>;
};

const quoted = (text: string) =>
  text
    .trim()
    .split(/\r?\n/u)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");

/**
 * The words of a message that answers questions: each question quoted, with its answer beneath.
 * Whoever reads the message anywhere, a person or another Agent, sees what was answered and which
 * words are the author's own.
 */
export const questionRepliesText = (
  replies: ReadonlyArray<Pick<AsyncQuestionReply, "question" | "answer">>,
): string => replies.map(({ question, answer }) => `${quoted(question)}\n\n${answer}`).join("\n\n");

/** A new submission sends only changed answers; omitted siblings retain their own lifetime. */
export function selectAsyncQuestionReplyBatch(input: {
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  readonly answers: ProviderUserInputAnswers | undefined;
  readonly attachmentsByQuestionId: AnswerAttachments | undefined;
  readonly previous:
    | {
        readonly answers: ProviderUserInputAnswers;
        readonly attachmentsByQuestionId: AnswerAttachments;
      }
    | undefined;
}):
  | { readonly type: "answers"; readonly replies: Array<AsyncQuestionReply> }
  | { readonly type: "unchanged" }
  | { readonly type: "invalid"; readonly message: string } {
  const questionIds = new Set(input.questions.map((question) => question.id));
  if (Object.keys(input.answers ?? {}).some((id) => !questionIds.has(id)))
    return { type: "invalid", message: "An answer does not belong to this question request." };

  const replies: Array<AsyncQuestionReply> = [];
  for (const question of input.questions) {
    const submitted = input.answers?.[question.id];
    const answer =
      typeof submitted === "string"
        ? question.initialAnswer === undefined
          ? submitted.trim()
          : submitted
        : undefined;
    const previous = input.previous?.answers[question.id];
    if (answer === undefined || (question.initialAnswer === undefined && answer.length === 0)) {
      if (question.required !== false && previous === undefined)
        return { type: "invalid", message: "Answer each required question before sending." };
      continue;
    }
    const previousAttachments = input.previous?.attachmentsByQuestionId[question.id] ?? [];
    const attachments = input.attachmentsByQuestionId?.[question.id] ?? [];
    if (
      previous === answer &&
      previousAttachments.length === attachments.length &&
      previousAttachments.every((attachment, index) => attachment.id === attachments[index]?.id)
    )
      continue;
    replies.push({ questionId: question.id, question: question.question, answer });
  }
  if (replies.length > 0) return { type: "answers", replies };
  if (
    input.questions.some((question) => {
      const answer = input.answers?.[question.id];
      return (
        typeof answer === "string" &&
        (question.initialAnswer === undefined ? answer.trim() : answer) ===
          input.previous?.answers[question.id]
      );
    })
  )
    return { type: "unchanged" };
  return { type: "invalid", message: "Enter an answer before sending." };
}
