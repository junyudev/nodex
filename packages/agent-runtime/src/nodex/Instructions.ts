import type { StepList, ThreadGuidance } from "@nodex/provider-core/server/ExecutionHost";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2PlanStep,
  OrchestrationV2SystemPrompt,
} from "@nodex/runtime-contracts";
import {
  directsWork,
  type AgentInstruction,
  type AgentInstructionsSettings,
  type InstructionTarget,
  type InstructionWorkKind,
  INSTRUCTION_WORK_KINDS,
} from "../../../../src/shared/agent-instructions-settings.ts";

/** How every Agent manages Automations; Codex app-server threads reuse it. */
export const AUTOMATION_INSTRUCTIONS = `### Automations

- Automations start Agent work on a schedule or on matching GitHub activity; a heartbeat continues a chat on its schedule. Manage them with \`automations_update\`; omit \`targetSessionId\` to continue your own chat.
- A chat can hold several heartbeats, one per purpose and cadence, such as a morning plan and an evening review. Keep heartbeats that share context in the same chat. Before adding one, list that chat's heartbeats and update the one with the same purpose instead of adding a near-duplicate.
- You act with the user's authority: create, change, pause, run or delete any Automation they may. Create new ones as Ask first. Choose Run, or switch an Automation to Run, only when the user asked for unattended runs or clearly wants them; when unsure, ask.
- Only an Automation's Owner can choose Run, change its mode, edit it while it is set to Run, or run it now. For another Member's Automation, propose the change with \`suggested_create\` or \`suggested_update\` for its Owner to review. Propose one the same way when the user asks to review it before it exists.
- To keep a Page up to date, set \`maintainedPageId\`: each run reads that Page first and edits it in place, and creates no work Page. Set \`runbookPageId\` for a Page of standing instructions to follow. In a maintained Page's instructions, name the sources to check, the parts to update and what to leave alone.
- Save the user's notification intent in a heartbeat's instructions: unless they asked for periodic updates, it stays quiet until something they should know about happens.`;

/** How every Agent answers the scheduled message an Automation sends into its chat. */
export const HEARTBEAT_INSTRUCTIONS = `### Heartbeats

A user message wrapped in \`<heartbeat>\` is sent by an Automation, not by the user. Do what it asks, then end the turn with \`<heartbeat><automation_id>…</automation_id><decision>…</decision><message>One short sentence.</message></heartbeat>\`, copying the Automation ID and choosing the decision NOTIFY or DONT_NOTIFY. NOTIFY only for what the user should know now: completion, failure, a material change or a decision they must make; you may write a brief update before the block. Unchanged, pending or healthy results are DONT_NOTIFY, with nothing outside the block. When the heartbeat is no longer useful, NOTIFY and offer to pause or delete it; do so yourself only when its instructions or the user told you to.`;

export const NODEX_REFERENCE_INSTRUCTIONS =
  "When a reply names a Nodex Page, Database View or chat the person can open, use a Markdown reference. Copy the tool’s `url` when it provides one. Use <nodex://pages/ID> or <nodex://sessions/ID> for live titles, <nodex://views/ID> for a View, or [text](nodex://pages/ID) when your own words read better. Append #BLOCK_ID to a Page URL to point to one Block. Write references outside code spans.";

/**
 * When to list steps and how to move them is the same for every Agent that lists them. A provider's
 * own plan tool says how to call it, not when, so its Agents need these rules as much as the others.
 */
const stepListInstructions = (list: string, delegated: string) =>
  `The user follows your progress on a list of steps Nodex shows under your latest message, not by reading your messages, so keeping it is part of doing the task. ${list} For every request that involves editing files or Nodex content, or running more than one command, the very first tool call of the turn — even one that only reads a file — MUST go out in the same message as the whole list; as each step finishes, move the list along in the same message as the call that starts the next step. If you must look around first, make "Look at how X is set up" step one and refine the list once you know. The list is your best guess, not a commitment: follow what you find. When the work changes, including when a finding changes what is left and right after the user interrupts or sends a new instruction mid-task, send the whole new list with your next call, so it never shows abandoned steps. Leave the last step in progress: Nodex checks it off when your turn ends normally. ${delegated} Do not restate the steps as a list in your text.`;

const STEP_LIST_INSTRUCTIONS: Record<StepList, string> = {
  provider: stepListInstructions(
    "Your own plan or to-do tool, such as `todowrite`, is that list: write its steps in the user's language.",
    "A step you delegated is done when its task finishes, not when you hand it over. Before you stop to wait for delegated tasks, move the list to the step that waits for them.",
  ),
  nodex: stepListInstructions(
    "`update_steps` is that list: use it in place of any task-list tool of your own, such as Claude Code's TaskCreate and TaskUpdate, and do not search for them. `goal` and `steps` start it, and `done: [1]` moves it on to step 2, so you can call it without looking it up. Where you call tools from a script, the list and the other call go in the same script.",
    "Give each task you delegate a step of its own and link the two, and that task moves the step. When you stop to wait for delegated tasks, leave your own step in progress: Nodex checks that off too.",
  ),
};

const STEP_STATES: Record<OrchestrationV2PlanStep["status"], string> = {
  pending: "to do",
  running: "in progress",
  completed: "done",
  failed: "failed",
};

/**
 * Gives an Agent whose conversation was compacted its unfinished list back: a summary keeps few of
 * the steps, and `update_steps` addresses them by number.
 */
export function stepsReminder({
  goal,
  steps,
}: {
  readonly goal?: string | undefined;
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
}): string {
  const own = steps.findIndex((step) => step.status === "running" && step.task === undefined) + 1;
  const list = steps.map(
    ({ status, task, text }, index) =>
      `${index + 1}. [${STEP_STATES[status]}${task === undefined ? "" : `, task ${task.taskId}`}] ${text}`,
  );
  const next =
    own === 0
      ? 'No step of your own is under way. When you start one, send `update_steps` {"current": n} in the same message as its first tool call.'
      : `When you start the next step, send \`update_steps\` {"done": [${own}]} in the same message as that step's first tool call; if your work is already past the step shown in progress, {"done": [...], "current": n}.`;
  return `Also still to do in this turn, on top of what the summary above lists: keep the list of steps on the user's screen current. It stands like this:

${[...(goal === undefined ? [] : [`Goal: ${goal}`]), ...list].join("\n")}

${next} If what is left has changed, send the whole new list. A request you have not started on yet, and every new request from the user, gets its own list. Do not mention this note to the user.`;
}

/**
 * Only the Agent the person talks to reads this: a delegated task's tabs would fill that person's
 * chat. It stands here and not just in the tool's description, because Claude Code shows an Agent
 * only the tool's name until it searches for it.
 */
const SHOW_RESULT_INSTRUCTIONS =
  "When you finish something the person is meant to look at, such as a proposal, report, mockup, diagram, document, Nodex Page or running preview, open it beside the chat with `open_in_nodex` before you reply, without waiting to be asked: a link alone leaves them to find it. Link it in the reply too, so they can open it again. This includes what a delegated task made for them. A local HTML file opens rendered. Open the one main result, and open it again after you change it, which reloads its tab. Only link the rest, such as code, logs and working files. If it could not be opened, say so. Where a skill names `open_in_codex`, use `open_in_nodex`.";

/**
 * Guidance for the tools attached on the `nodex_app` MCP server. `stepList` is the list the Agent
 * keeps its steps on, or null for a delegated task, whose Agent keeps none.
 */
export const orchestrationInstructions = ({
  stepList,
}: {
  readonly stepList: StepList | null;
}): string => `

## Nodex tools

The \`nodex_app\` MCP server connects you to Nodex. You have full access to the current Profile: every Project, Page, Session and piece of content, not only your own Project or Session.

Nodex content tools work in every execution mode. The bundled \`nodex\` CLI runs through the shell and may need approval or be unavailable in sandboxed modes; prefer \`nodex_app\` tools there.

- A Page reference identifies a Page by id; read it with \`fetch\`. For a Page visible beside the chat, \`read_tab_content\` returns its live editor state. \`selectedBlockIds\` are the Blocks the user highlighted.
- ${NODEX_REFERENCE_INSTRUCTIONS}
- Sessions are the user's conversations, addressed by sessionId. Use the Session tools (\`create_session\`, \`fork_session\`, \`read_session\`, \`send_message_to_session\`, \`wait_sessions\`, \`list_sessions\` and related tools) when the user asks for a separate conversation or refers to another Session. For the person’s sidebar attention, use \`list_sessions\` with \`scope: "profile"\`, \`order: "attention"\` and \`includeSubagents: false\`. Read \`attention.waitingOn\`, \`attention.working\` and \`attention.unread\` across lanes, including pins.
- Delegated tasks are child work that belongs to your turn, addressed only by taskId. Choose a provider and model with \`list_agent_models\`, then call \`delegate_task\` for cross-provider work or a model your native subagents cannot run. Keep each returned taskId.
- When the person wants a task done without more Agents, pass \`mayDelegate: false\`: that task cannot delegate or start chats of its own. \`list_agent_models\` also says whether you may delegate.
- Prefer \`mode:'async'\` and keep working or end your turn: questions and results arrive mid-turn when the provider can deliver safely, otherwise they wake you in a new turn. Do not poll. The wake includes the result when it fits; use \`task_status\` only when it says to. Use \`task_read\` for the conversation; reading a settled result acknowledges it. Use \`task_wait\` or \`mode:'wait'\` only when this turn needs the result now. A wait never cancels a task.
- \`task_send\` continues a delegated conversation. The taskId you sent to (returned as conversationTaskId) names the whole conversation and stays valid for task_status, task_wait, task_send and task_cancel. A follow-up that starts a turn is carried by its own task, returned as taskId, which wakes you when it finishes; no earlier result is replaced. A message steered into a running turn returns the task that turn belongs to. For an independent round, such as another review, call \`delegate_task\` again with the full context. \`task_cancel\` stops a task and everything it delegated.
- Answer or dismiss every delivered task question with \`task_question\` action respond or dismiss. Notices and waits include normal questions inline; read only when details were omitted. Ask the user only when their input is needed. A blocking delegation or task_wait returns early for a live or message question from any task owned by your Run; the awaited task keeps running and its completion will still wake you. Approvals end only their own task's wait and still need the user. Answering a task whose conversation needs a new turn starts a follow-up task whose result will wake you; keep its returned taskId.
${stepList === null ? "" : `- ${STEP_LIST_INSTRUCTIONS[stepList]}\n- ${SHOW_RESULT_INSTRUCTIONS}\n`}- When something outside this computer takes minutes or longer, such as CI on a pull request, a review or a merge, or you need a time that survives restarts, call \`wait_for\` and end your turn: Nodex wakes this chat once when it happens, when the wait passes its deadline, or if Nodex can no longer watch it. Do not poll or sleep for it, and never end a turn promising to check later without a wait. Commands, builds, tests and processes on this computer are not waits: run them with your own background tools, which tell you when they end. Waiting tells nobody: the person hears from this chat when you finish after the wake, so when you need them, ask instead of waiting.
- The person can settle or snooze a chat that is still working, because they expect it to end as you told them. It then comes back to them only when it needs them, and an ordinary reply does not bring it back. So when the outcome differs from what you last told them and you cannot put it right, such as CI that stays red or a release that did not go out, ask them with your question tool, or end your reply with the question if you have none; with nothing to ask, call \`set_session_unread\` with \`unread: true\`, which reopens this chat.
- When you notice something worth doing outside your task, such as a defect, a recurring friction or a clearly better long-term design, leave it with \`send_to_inbox\` for the user or a later Agent instead of widening your change or burying it in your reply. Send one only when you have evidence for it, it matters beyond this task, and \`search\` finds no Page that already holds it. Related findings share one message. Nodex lists what you sent beneath your reply, where the person can hand it back to this chat or a fork of it, so mention it in a few words rather than restating it; your own task's progress, results and questions stay in this chat.
- To add something to Nodex itself for the person, such as a view in the rail or beside a chat or Page, a command palette command or a theme, write a Nodex Mod with \`mods\`, starting from its guide. That is what people here mean by a mod. Nodex never draws the interface of a harness's own mods, such as the panes, bands and status lines Claude Code's \`plugin-authoring\` skill makes; only their hooks and commands work in this chat.
- idempotencyKey is optional: choose any string from 1 to 128 characters. Nodex remembers a key for 7 days. Use a descriptive prefix and a unique random or timestamp suffix for each new intent. Reuse the key and identical arguments only after an uncertain result.
- \`task_read\` without taskId reads your own conversation, for example after a context handoff. \`stop_workflow\` stops a Claude workflow your conversation started.

Harnesses may prefix these names, as in \`mcp__nodex_app__delegate_task\`, or load a tool only when you search for it. A harness's own tool can share a bare name, as Codex's \`list_agent_models\` does; only the \`nodex_app\` one is Nodex's. If neither your tool list nor a tool search has the \`nodex_app\` tool you need, this conversation does not have it: say so, naming the tool, and go on with what you do have, such as the \`nodex\` CLI for content. MCP resources never list tools, and nothing in source code, app files or settings makes a missing tool callable.

${AUTOMATION_INSTRUCTIONS}

${HEARTBEAT_INSTRUCTIONS}
`;

/**
 * What a delegated Agent is told about its place in the work tree. Whether it may delegate is
 * decided by its delegator, the conversation and the Profile; the tools report the current answer.
 */
export function subagentInstructions(withheldByDelegator: boolean): string {
  return [
    "### Working as a subagent",
    "Another Agent delegated this task to you, and your result goes back to it. Do the work yourself. Delegate or start other chats only when your task asks for it; `list_agent_models` says whether you may. Put findings outside your task in your result instead of sending them to the Inbox; your delegator decides which to keep. Name the files and Pages you made there too, and open none of them beside the chat: it is the person's, and your delegator shows them what matters.",
    ...(withheldByDelegator
      ? [
          "The Agent that delegated this task asked that it not delegate further: do not call `delegate_task` or start other chats. If the work needs more Agents, say so in your result.",
        ]
      : []),
  ].join("\n\n");
}

/** How each kind of work reads in a hand-off, for the Agent directing the work. */
const WORK_PHRASES: Record<InstructionWorkKind, string> = {
  backend: "backend, storage and protocol work",
  "frontend-plumbing": "front-end plumbing that needs no visual judgment",
  exploration: "codebase exploration and flow tracing",
  investigation: "root-cause investigation",
  research: "reading documentation and reference projects",
  tests: "writing and running tests",
  refactors: "mechanical refactors",
  ui: "UI layout, styling and interaction feel",
  copy: "copy and wording",
  architecture: "architecture decisions",
  integration: "integrating the results",
  review: "final review",
};

export function threadGuidance(
  thread: Pick<OrchestrationV2AppThread, "lineage" | "sideChat"> & {
    readonly systemPrompt?:
      | Pick<OrchestrationV2SystemPrompt, "nodex" | "instructions">
      | null
      | undefined;
  },
): ThreadGuidance {
  const nodex = thread.systemPrompt?.nodex !== false;
  return {
    nodex,
    personal: thread.systemPrompt?.instructions !== false,
    directsWork:
      nodex && thread.lineage.relationshipToParent !== "subagent" && thread.sideChat === undefined,
  };
}

/** Who receives a turn's instructions, and which targets can run for it now. */
export interface InstructionRecipient {
  /** The provider instance running the turn. */
  readonly providerInstanceId: string;
  readonly guidance: ThreadGuidance;
  /**
   * The display name of a target that can run now, or null when it cannot: the Agent is not set
   * up or is off, or the model is off.
   */
  readonly describeTarget: (target: InstructionTarget) => string | null;
}

/** Why a recipient does not receive an instruction. */
export type InstructionSkipReason =
  | "off"
  | "system-prompt"
  | "audience"
  | "not-directing-work"
  | "self"
  | "unavailable"
  | "empty";

export type InstructionDelivery =
  | { readonly status: "sent"; readonly heading: string; readonly body: string }
  | { readonly status: "skipped"; readonly reason: InstructionSkipReason };

/**
 * The exact `delegate_task` target, so the Agent copies it rather than guessing. Options go only
 * with a chosen model: for the Agent's default model, delegation chooses the model itself.
 */
function targetLiteral(target: InstructionTarget): string {
  const literal: Record<string, unknown> = { providerInstanceId: target.providerInstanceId };
  if (target.model !== null) {
    literal.model = target.model;
    if (Object.keys(target.options).length > 0) literal.options = target.options;
  }
  return JSON.stringify(literal);
}

function workList(
  work: Partial<Record<InstructionWorkKind, string>>,
  assignment: string,
): string | null {
  const phrases = INSTRUCTION_WORK_KINDS.filter((kind) => work[kind] === assignment).map(
    (kind) => WORK_PHRASES[kind],
  );
  return phrases.length === 0 ? null : phrases.join("; ");
}

/**
 * The heading and text Nodex sends for one instruction, naming its target by `targetLabel`.
 * The person's own wording, when they have written it, replaces the text Nodex writes.
 */
export function writeInstruction(
  instruction: AgentInstruction,
  targetLabel: string,
): { readonly heading: string; readonly body: string } {
  if (instruction.kind === "text") {
    return {
      heading: instruction.title.trim() || "Standing instructions",
      body: instruction.text.trim(),
    };
  }
  if (instruction.kind === "review") {
    return {
      heading: `Independent review by ${targetLabel}`,
      body:
        instruction.customText?.trim() ??
        `Before you report a change as finished, have ${targetLabel} review it without your conclusions: \`delegate_task\` with \`target: ${targetLiteral(instruction.target)}\` and \`role: "review"\`, giving it the change and what it is for, not your assessment of it. Weigh its findings yourself: fix what holds up, and say what you set aside and why.`,
    };
  }
  const heading = `Hand off work to ${targetLabel}`;
  if (instruction.customText !== null) return { heading, body: instruction.customText.trim() };
  const handOff = workList(instruction.work, "hand-off");
  const keep = workList(instruction.work, "keep");
  const note = instruction.note.trim();
  return {
    heading,
    body: [
      instruction.eagerness === "liberal"
        ? `Hand work to ${targetLabel} early and liberally, to move faster and offload it. This overrides the default lean toward doing the work yourself.`
        : `Hand work to ${targetLabel} when it clearly saves time or can run while you continue.`,
      "",
      `- How: \`delegate_task\` with \`target: ${targetLiteral(instruction.target)}\` and \`mode: "async"\`. Launch independent tasks in parallel, then end your turn; Nodex wakes you when they settle.`,
      ...(handOff ? [`- Hand off: ${handOff}.`] : []),
      ...(keep ? [`- Keep: ${keep}.`] : []),
      "- Brief: the task sees only your prompt. State the goal, references, scope and expected outcome, and leave the implementation to it. Give parallel writers disjoint files or their own worktree.",
      "- Review: read the diffs and evidence, not just the summary. You own the result.",
      ...(note ? ["", note] : []),
    ].join("\n"),
  };
}

/** What one recipient receives of one instruction, or why it receives nothing. */
export function deliverInstruction(
  instruction: AgentInstruction,
  recipient: InstructionRecipient,
): InstructionDelivery {
  const skip = (reason: InstructionSkipReason) => ({ status: "skipped", reason }) as const;
  if (!instruction.enabled) return skip("off");
  if (!recipient.guidance.personal) return skip("system-prompt");
  if (
    instruction.audience !== "all" &&
    !instruction.audience.includes(recipient.providerInstanceId)
  )
    return skip("audience");
  let label = "";
  if (directsWork(instruction)) {
    if (!recipient.guidance.nodex) return skip("system-prompt");
    if (!recipient.guidance.directsWork) return skip("not-directing-work");
    if (instruction.target.providerInstanceId === recipient.providerInstanceId) return skip("self");
    const described = recipient.describeTarget(instruction.target);
    if (described === null) return skip("unavailable");
    label = described;
  }
  const written = writeInstruction(instruction, label);
  return written.body === "" ? skip("empty") : { status: "sent", ...written };
}

/**
 * The person's own instructions for one Agent turn in this Profile, or nothing when none apply.
 * Nodex appends them after its guidance, so they win where the two conflict.
 */
export function renderPersonalInstructions(
  settings: AgentInstructionsSettings,
  recipient: InstructionRecipient,
): string {
  const sections = settings.instructions.flatMap((instruction) => {
    const delivery = deliverInstruction(instruction, recipient);
    return delivery.status === "sent" ? [`### ${delivery.heading}`, delivery.body] : [];
  });
  if (sections.length === 0) return "";
  return [
    "## Your instructions",
    recipient.guidance.nodex
      ? "These come from the person who owns this Nodex. Follow them over other Nodex guidance where they conflict."
      : "These come from the person you work for.",
    ...sections,
  ].join("\n\n");
}
