import { expect, it } from "@effect/vitest";
import {
  newHandOffInstruction,
  newReviewInstruction,
  newTextInstruction,
} from "../../../../src/shared/agent-instructions-settings.ts";
import {
  deliverInstruction,
  renderPersonalInstructions,
  type InstructionRecipient,
} from "./Instructions.ts";

const target = { providerInstanceId: "deepseek", model: "deepseek-v4", options: {} };
const recipient = {
  providerInstanceId: "codex",
  directsWork: true,
  describeTarget: () => "DeepSeek",
} satisfies InstructionRecipient;
const handOff = newHandOffInstruction(target, "handoff");
const review = newReviewInstruction(target, "review");
const freeText = newTextInstruction("free-text");

it.each([
  ["when-helpful", "After you create or edit an artifact, open it beside the chat"],
  ["ask-first", "ask the person whether they want it opened"],
  ["never", "Do not open artifacts beside the chat"],
] as const)(
  "the %s artifact preference tells the Agent how to open artifacts",
  (artifactOpening, sentence) => {
    expect(
      renderPersonalInstructions(
        { artifactOpening, instructions: [{ ...handOff, enabled: false }] },
        recipient,
      ),
    ).toContain(sentence);
  },
);

it("skips disabled instructions and instructions outside the receiving Agent's audience", () => {
  expect(deliverInstruction({ ...handOff, enabled: false }, recipient)).toEqual({
    status: "skipped",
    reason: "off",
  });
  expect(deliverInstruction({ ...review, audience: ["claude"] }, recipient)).toEqual({
    status: "skipped",
    reason: "audience",
  });
  expect(deliverInstruction({ ...review, audience: ["codex"] }, recipient).status).toBe("sent");
});

it("gives chats that do not direct work text instructions", () => {
  const recipientWithoutWork = { ...recipient, directsWork: false };
  for (const instruction of [handOff, review]) {
    expect(deliverInstruction(instruction, recipientWithoutWork)).toEqual({
      status: "skipped",
      reason: "not-directing-work",
    });
  }
  expect(
    deliverInstruction({ ...freeText, text: "  Keep answers short.  " }, recipientWithoutWork),
  ).toEqual({
    status: "sent",
    heading: "Standing instructions",
    body: "Keep answers short.",
  });
});

it("omits work directed to the receiving Agent or an unavailable target", () => {
  expect(deliverInstruction(handOff, { ...recipient, providerInstanceId: "deepseek" })).toEqual({
    status: "skipped",
    reason: "self",
  });
  expect(deliverInstruction(review, { ...recipient, describeTarget: () => null })).toEqual({
    status: "skipped",
    reason: "unavailable",
  });
});

it("treats blank custom wording and blank standing text as empty", () => {
  for (const instruction of [
    { ...handOff, customText: "" },
    { ...review, customText: " \n " },
    freeText,
  ]) {
    expect(deliverInstruction(instruction, recipient)).toEqual({
      status: "skipped",
      reason: "empty",
    });
  }
});

it("renders artifact guidance first and preserves the person's instruction order", () => {
  const text = renderPersonalInstructions(
    {
      artifactOpening: "never",
      instructions: [
        { ...review, customText: "  Have DeepSeek check the result.  " },
        { ...freeText, title: "  Writing style  ", text: "\n  Keep answers short.  \n" },
        handOff,
      ],
    },
    recipient,
  );
  expect(text).toContain(
    "Have DeepSeek check the result.\n\n### Writing style\n\nKeep answers short.",
  );
  expect(text.match(/^### .+$/gmu)).toEqual([
    "### Preferences",
    "### Independent review by DeepSeek",
    "### Writing style",
    "### Hand off work to DeepSeek",
  ]);
});

it("names model options only with a chosen model, since delegation picks the default itself", () => {
  const options = { reasoningEffort: "xhigh" };
  const chosen = deliverInstruction(
    newHandOffInstruction({ ...target, options }, "chosen"),
    recipient,
  );
  const fallback = deliverInstruction(
    newHandOffInstruction({ ...target, model: null, options }, "fallback"),
    recipient,
  );
  expect(chosen.status === "sent" && chosen.body).toContain(
    '`target: {"providerInstanceId":"deepseek","model":"deepseek-v4","options":{"reasoningEffort":"xhigh"}}`',
  );
  expect(fallback.status === "sent" && fallback.body).toContain(
    '`target: {"providerInstanceId":"deepseek"}`',
  );
});
