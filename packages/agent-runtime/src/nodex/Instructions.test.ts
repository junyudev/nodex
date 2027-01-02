import { expect, it } from "@effect/vitest";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  newHandOffInstruction,
  newReviewInstruction,
  newTextInstruction,
} from "../../../../src/shared/agent-instructions-settings.ts";
import {
  deliverInstruction,
  orchestrationInstructions,
  renderPersonalInstructions,
  stepsReminder,
  threadGuidance,
  type InstructionRecipient,
} from "./Instructions.ts";

const target = { providerInstanceId: "deepseek", model: "deepseek-v4", options: {} };
const recipient = {
  providerInstanceId: "codex",
  guidance: { nodex: true, personal: true, directsWork: true },
  describeTarget: () => "DeepSeek",
} satisfies InstructionRecipient;
const handOff = newHandOffInstruction(target, "handoff");
const review = newReviewInstruction(target, "review");
const freeText = newTextInstruction("free-text");

it("asks only the Agent a person talks to to open results, since a delegated task's tabs fill that person's chat", () => {
  for (const stepList of ["nodex", "provider"] as const)
    expect(orchestrationInstructions({ stepList })).toContain("`open_in_nodex` before you reply");
  expect(orchestrationInstructions({ stepList: null })).not.toContain("open_in_nodex");
});

it("sends nothing when no instruction applies, so an Agent never reads Nodex's default as the person's", () => {
  expect(renderPersonalInstructions(DEFAULT_AGENT_INSTRUCTIONS_SETTINGS, recipient)).toBe("");
});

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
  const recipientWithoutWork = {
    ...recipient,
    guidance: { ...recipient.guidance, directsWork: false },
  };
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

it("leaves out what the chat's own system prompt turns off", () => {
  const lineage = { relationshipToParent: null } as never;
  const guidanceOf = (nodex: boolean, instructions: boolean) =>
    threadGuidance({ lineage, systemPrompt: { nodex, instructions } });
  const settings = { instructions: [handOff, { ...freeText, text: "Keep answers short." }] };
  expect(
    renderPersonalInstructions(settings, { ...recipient, guidance: guidanceOf(true, false) }),
  ).toBe("");
  // Without Nodex's tools there is nothing to hand work off with.
  const withoutNodex = renderPersonalInstructions(settings, {
    ...recipient,
    guidance: guidanceOf(false, true),
  });
  expect(withoutNodex).toContain("Keep answers short.");
  expect(withoutNodex).not.toMatch(/delegate_task|Nodex/u);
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

it("preserves the person's instruction order", () => {
  const text = renderPersonalInstructions(
    {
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

it("hands a compacted Agent its list back under the numbers its next call needs", () => {
  const look = { id: "step-1", text: "Look", status: "completed" } as const;
  const build = { id: "step-2", text: "Build", status: "running" } as const;
  const check = { id: "step-3", text: "Check", status: "pending" } as const;
  const own = stepsReminder({ goal: "Tabs are remembered", steps: [look, build, check] });
  expect(own).toContain(
    "Goal: Tabs are remembered\n1. [done] Look\n2. [in progress] Build\n3. [to do] Check",
  );
  expect(own).toContain('{"done": [2]}');
  // A delegated task moves its own step, so the Agent must not be told to finish it.
  const waiting = stepsReminder({
    steps: [
      look,
      { ...build, task: { taskId: "task-1" as never, threadId: "child" as never } },
      check,
    ],
  });
  expect(waiting).toContain("2. [in progress, task task-1] Build");
  expect(waiting).not.toContain('"done"');
});
