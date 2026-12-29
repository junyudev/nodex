import { closeHistory } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";
import { Step, StepMap, StepResult } from "@tiptap/pm/transform";

/**
 * Pasted text joining or leaving a message beside its words. The words stay as they are; the step
 * gives the change a place in the editor's undo history, among the edits made around it.
 */
export class PastedTextStep extends Step {
  constructor(
    readonly id: string,
    readonly attached: boolean,
  ) {
    super();
  }

  apply(doc: Parameters<Step["apply"]>[0]): StepResult {
    return StepResult.ok(doc);
  }

  override getMap(): StepMap {
    return StepMap.empty;
  }

  invert(): PastedTextStep {
    return new PastedTextStep(this.id, !this.attached);
  }

  map(): PastedTextStep {
    return this;
  }

  toJSON() {
    return { stepType: "pasted-text", id: this.id, attached: this.attached };
  }
}

/** Undone on its own, however soon it follows typing. */
export const changePastedText = (
  transaction: Transaction,
  id: string,
  attached: boolean,
): Transaction => closeHistory(transaction.step(new PastedTextStep(id, attached)));

export const readPastedTextChanges = (transaction: Transaction): readonly PastedTextStep[] =>
  transaction.steps.filter((step) => step instanceof PastedTextStep);
