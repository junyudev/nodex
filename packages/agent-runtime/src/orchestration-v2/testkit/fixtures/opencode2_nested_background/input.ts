import { OPENCODE2_NESTED_BACKGROUND_PROMPT, type OrchestratorFixtureInput } from "../shared.ts";

/**
 * The thread's turn ends while a foreground subagent's own background
 * subagent still runs. That one then reports back to the subagent that
 * started it, which answers in a second turn: three subagent turns in all.
 */
export function openCode2NestedBackgroundInput(): OrchestratorFixtureInput {
  return {
    steps: [
      { type: "message", text: OPENCODE2_NESTED_BACKGROUND_PROMPT },
      { type: "await_subagent_turns", count: 3 },
    ],
  };
}
