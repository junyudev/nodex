import { describe, expect, it } from "vitest";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  newTextInstruction,
} from "../../../shared/agent-instructions-settings";
import {
  createInstructionSaveQueue,
  type AgentGuidance,
  type GuidanceChange,
} from "./instruction-save-queue";

const INITIAL: AgentGuidance = {
  instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  systemPrompts: [],
  projectSystemPrompts: {},
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const titled =
  (title: string): GuidanceChange =>
  ({ instructions: { instructions }, ...guidance }) => ({
    ...guidance,
    instructions: {
      instructions: [...instructions, { ...newTextInstruction(title), title }],
    },
  });
const titles = (guidance: AgentGuidance | undefined) =>
  guidance?.instructions.instructions.flatMap((instruction) =>
    instruction.kind === "text" ? [instruction.title] : [],
  );

/** Main's copy, the page's copy, and writes that settle when the test says so. */
function harness(initial: AgentGuidance | undefined) {
  let main = INITIAL;
  let screen = initial;
  const writes: {
    settings: AgentGuidance;
    settle: ReturnType<typeof deferred<void>>;
  }[] = [];
  const queue = createInstructionSaveQueue({
    current: () => screen,
    show: (settings) => {
      screen = settings;
    },
    read: async () => main,
    write: async (settings) => {
      const settle = deferred<void>();
      writes.push({ settings, settle });
      await settle.promise;
      main = settings;
      return settings;
    },
    fail: () => undefined,
  });
  return {
    queue,
    writes,
    screen: () => screen,
    main: () => main,
    setMain: (settings: AgentGuidance) => {
      main = settings;
    },
  };
}

/** Lets the queue's awaited reads and writes run to their next wait. */
async function flush() {
  for (let step = 0; step < 10; step += 1) await Promise.resolve();
}

describe("instruction save queue", () => {
  it("refuses edits until the instructions have loaded", async () => {
    const run = harness(undefined);
    await expect(run.queue.apply(titled("early"))).resolves.toBe(false);
    expect(run.writes).toHaveLength(0);
  });

  it("saves edits made during a save next, over what Main holds then", async () => {
    const run = harness(INITIAL);
    const first = run.queue.apply(titled("a"));
    await flush();
    const second = run.queue.apply(titled("b"));
    expect(titles(run.screen())).toEqual(["a", "b"]);
    run.writes[0]!.settle.resolve();
    await flush();
    run.writes[1]!.settle.resolve();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(titles(run.main())).toEqual(["a", "b"]);
    // Another window adds an instruction; the next edit keeps it.
    run.setMain(titled("other window")(run.main()));
    const third = run.queue.apply(titled("c"));
    await flush();
    run.writes[2]!.settle.resolve();
    await expect(third).resolves.toBe(true);
    expect(titles(run.main())).toEqual(["a", "b", "other window", "c"]);
    expect(titles(run.screen())).toEqual(["a", "b", "other window", "c"]);
  });

  it("still saves later edits when an earlier save fails", async () => {
    const run = harness(INITIAL);
    const first = run.queue.apply(titled("a"));
    await flush();
    const second = run.queue.apply(titled("b"));
    run.writes[0]!.settle.reject(new Error("disk full"));
    await flush();
    run.writes[1]!.settle.resolve();
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(titles(run.main())).toEqual(["b"]);
    expect(titles(run.screen())).toEqual(["b"]);
  });
});
