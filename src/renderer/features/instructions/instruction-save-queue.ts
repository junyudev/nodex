import type { AgentInstructionsSettings } from "../../../shared/agent-instructions-settings";

/** One edit, written as what it does to whatever the person's instructions are at the time. */
export type InstructionsChange = (current: AgentInstructionsSettings) => AgentInstructionsSettings;

export interface InstructionSavePort {
  /** What the page shows now, or undefined until the first read arrives. */
  readonly current: () => AgentInstructionsSettings | undefined;
  /** Shows instructions on the page ahead of their save. */
  readonly show: (settings: AgentInstructionsSettings) => void;
  /** Reads what Main holds now, which another window may have changed. */
  readonly read: () => Promise<AgentInstructionsSettings>;
  /** Saves the whole group and returns what Main kept. */
  readonly write: (settings: AgentInstructionsSettings) => Promise<AgentInstructionsSettings>;
  readonly fail: (cause: unknown) => void;
}

export interface InstructionSaveQueue {
  /**
   * Shows a change at once and saves it. Resolves false when the instructions have not loaded
   * yet, or when a save covering the change failed.
   */
  readonly apply: (change: InstructionsChange) => Promise<boolean>;
}

const replay = (base: AgentInstructionsSettings, changes: readonly InstructionsChange[]) =>
  changes.reduce((settings, change) => change(settings), base);

/**
 * Saves edits one batch at a time. Each batch is replayed over what Main holds at that moment, so
 * an edit made in another window survives, and edits made during a save stay on screen and are
 * saved next. A failed batch is reported and dropped; the edits after it are still saved.
 */
export function createInstructionSaveQueue(port: InstructionSavePort): InstructionSaveQueue {
  let pending: InstructionsChange[] = [];
  let running: Promise<boolean> | null = null;

  async function drain(): Promise<boolean> {
    let saved = true;
    while (pending.length > 0) {
      const batch = pending;
      pending = [];
      try {
        const kept = await port.write(replay(await port.read(), batch));
        port.show(replay(kept, pending));
      } catch (cause) {
        saved = false;
        port.fail(cause);
        const held = await port.read().catch(() => null);
        if (held) port.show(replay(held, pending));
      }
    }
    return saved;
  }

  function schedule(): Promise<boolean> {
    running ??= drain().then((saved) => {
      running = null;
      // An edit that arrived as the last batch settled is saved by a fresh run.
      return pending.length > 0 ? schedule().then((next) => saved && next) : saved;
    });
    return running;
  }

  return {
    apply(change) {
      const current = port.current();
      if (current === undefined) return Promise.resolve(false);
      const next = change(current);
      if (next === current) return Promise.resolve(true);
      port.show(next);
      pending.push(change);
      return schedule();
    },
  };
}
