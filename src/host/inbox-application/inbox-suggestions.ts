import type { InboxRoutingOriginChat } from "./InboxRoutingContext";
import { inboxSkillTokens, type InboxSkillOffer } from "./inbox-skills";
import { createHash } from "node:crypto";
import { countWords } from "../../shared/word-count";

/** A chat prompt routes messages the chat receives whole, so it stays a short note. */
const MAX_ROUTING_NOTE_WORDS = 30;
import {
  MAX_INBOX_ADDITION_CHARS,
  MAX_INBOX_ADDITIONS,
  MAX_INBOX_BATCH_PAGES,
  isSettleableTurnReason,
  type InboxAgentChoice,
  type InboxBatchAction,
  type InboxDispatchAction,
  type InboxEntryKind,
  type InboxTurnAdviceAction,
} from "../../shared/inbox";
import {
  inboxAssignedAgentLabel,
  isOfferedInboxChoice,
  type InboxAgentCandidate,
} from "./inbox-agent-candidates";
import { inboxAssignedAgentFromCore } from "../../main/core-client/inbox-adapter";
import type { AgentSelection } from "../../shared/work-graph";
import type {
  CoreInboxDispatchContext,
  CoreInboxSuggestionInput,
  CoreInboxSuggestionRequest,
} from "../../main/core-client/inbox-adapter";
import type { components } from "@nodex/core-protocol";

/** Identity depends only on the request fence, never on mutable routing context. */
export const inboxRoutingIdentity = (
  request: Pick<CoreInboxSuggestionRequest, "request_id" | "generation">,
  followup = false,
) => {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "inbox-routing",
        request.request_id,
        request.generation,
        ...(followup ? ["followup"] : []),
      ]),
    )
    .digest("hex");
  return { messageId: `inbox-routing:${fingerprint}`, fingerprint };
};

/** The Runtime retains this message's admission and carrying Run across Host restarts. */
export const renderInboxRoutingFollowup = (request: CoreInboxSuggestionRequest) =>
  `Routing request ${request.request_id} (generation ${request.generation}) is still unanswered.${
    request.delivery?.last_refusal ? ` Last refusal: ${request.delivery.last_refusal}` : ""
  } Answer it with inbox_suggest using the original request's data and offered choices.`;

export const INBOX_SUGGESTION_BATCH = 8;
export const INBOX_SUGGESTION_MAX_OUTPUT_BYTES = 48 * 1024;
export const INBOX_SUGGESTION_MAX_INPUT_BYTES = 240 * 1024;
/** Looking things up can take as long as any utility request may run. */
export const INBOX_SUGGESTION_TIMEOUT_MS = 180_000;
export const INBOX_ROUTING_DEADLINE_MS = INBOX_SUGGESTION_TIMEOUT_MS + 120_000;
export const INBOX_ROUTING_HANDOVER_CAP_MS = 30 * 60_000;
export const inboxRoutingDeadline = (
  delivery: NonNullable<CoreInboxSuggestionRequest["delivery"]>,
) =>
  delivery.run_started_at_ms == null
    ? delivery.handed_over_at_ms + INBOX_ROUTING_HANDOVER_CAP_MS + (delivery.paused_ms ?? 0)
    : delivery.run_started_at_ms + INBOX_ROUTING_DEADLINE_MS + (delivery.paused_ms ?? 0);
export const INBOX_PROMPT_VERSION = "inbox-routing-v19";
export const INBOX_SCHEMA_VERSION = "inbox-routing-v14";
const MAX_PROMPT_CHARS = 2_000;
const MAX_SUMMARY_CHARS = 200;
const MAX_RATIONALE_CHARS = 600;
const MAX_TITLE_CHARS = 80;

export interface InboxSuggestionRequestIdentity {
  readonly requestId: string;
  readonly generation: number;
  readonly mode: CoreInboxSuggestionRequest["mode"];
  readonly instruction?: string | null;
  readonly turns?: CoreInboxSuggestionRequest["turns"];
  readonly correction?: string | null;
}

export { InboxSuggestionOutput } from "../../shared/nodex-app-tools/decision-run-schemas";
import { InboxSuggestionOutput } from "../../shared/nodex-app-tools/decision-run-schemas";

const clip = (text: string, maximum: number) =>
  text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;

/**
 * What a suggestion may run new chats on. Absent when the user keeps one Agent for every chat,
 * so the suggestion only routes.
 */
export interface InboxSuggestionAgents {
  readonly candidates: readonly InboxAgentCandidate[];
  /** What a new chat runs on when the suggestion leaves its Agent null. */
  readonly defaultChat: {
    readonly instance_id: string;
    readonly model: string;
    readonly effort: string | null;
  } | null;
}

/** Follow-ups are grouped or finished; when to come back to one is the person's own decision. */
const allowedInboxActions = (
  context: CoreInboxDispatchContext,
  request: InboxSuggestionRequestIdentity,
): readonly InboxDispatchAction["type"][] => [
  "keep",
  "mark_done",
  "save_to_notes",
  "new_chat",
  "send_to_chat",
  "fork_chat",
  ...(context.scope.kind === "project" ? [] : (["move_to_project"] as const)),
  ...(request.mode === "batch" ? [] : (["snooze", "plan"] as const)),
];

const BATCH_CONTRACT = `These messages are follow-ups Agents left while doing other work. Put every message in exactly one entry of batches or in suggestions by itself; suggestions may be [].
batches: {batch_id,page_ids} adds messages to a supplied batch, at most its room. {name,page_ids,action,project_id,session_id,prompt,chat_instance_id,chat_model,chat_effort,rationale} creates one from 2 to ${MAX_INBOX_BATCH_PAGES} messages. action is new_chat (project_id, nullable; optional offered chat Agent) or send_to_chat (session_id); the unused target and Agent fields are null. name is at most 80 characters. rationale says in one sentence why one change can finish them together. A batch carries no additions, skills or explicit_request.
In suggestions each message stands alone: one page_id, explicit_request false. A message whose scope is a Project stays in that Project.
`;

/** JSON data cannot escape a fabricated XML message wrapper; the prompt is not a permissions boundary. */
export const renderInboxRoutingRequest = (input: {
  readonly context: CoreInboxDispatchContext;
  readonly originChats?: ReadonlyMap<string, InboxRoutingOriginChat>;
  readonly instructions: string;
  readonly request: InboxSuggestionRequestIdentity;
  readonly agents: InboxSuggestionAgents | null;
  readonly assignedAgentLabel?: (selection: AgentSelection) => string;
  readonly skillOffers?: readonly InboxSkillOffer[];
  readonly attachedImageMarkers?: readonly number[];
}): string => {
  const { context, request, agents } = input;
  const attached = new Set(input.attachedImageMarkers);
  let imageNumber = 0;
  const messages = context.entries.flatMap((entry) => {
    const markers = entry.images.map(() => ++imageNumber);
    if (entry.source.kind === "automation" || entry.source.kind === "nodex") return [];
    return [
      {
        page_id: entry.page_id,
        page_key: entry.page_key,
        reply_to: entry.reply_to ?? null,
        handback: entry.handback ?? null,
        body: entry.body,
        source: entry.source,
        ...(entry.agent
          ? {
              assigned_agent: {
                instance_id: entry.agent.instanceId,
                label:
                  input.assignedAgentLabel?.(entry.agent) ??
                  inboxAssignedAgentLabel([], entry.agent),
              },
            }
          : {}),
        ...(entry.source.kind === "agent" && entry.source.session_id
          ? { origin_chat: input.originChats?.get(entry.source.session_id) ?? null }
          : {}),
        kind: entry.kind,
        submitted_at: entry.submitted_at,
        scope: entry.scope,
        basis: entry.basis,
        title_provisional: entry.title_provisional,
        attached_images: markers
          .filter((marker) => attached.has(marker))
          .map((marker) => `[Image #${marker}]`),
        unavailable_images: markers
          .filter((marker) => !attached.has(marker))
          .map((marker) => `[Image #${marker}]`),
      },
    ];
  });
  const now = new Date();
  const data = {
    request: {
      schema_version: INBOX_SCHEMA_VERSION,
      request_id: request.requestId,
      generation: request.generation,
      mode: request.mode,
      scope: context.scope,
      current_time: now.toISOString(),
      current_local_time: now.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" }),
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      allowed_actions: allowedInboxActions(context, request),
      budgets: {
        prompt: MAX_PROMPT_CHARS,
        summary: MAX_SUMMARY_CHARS,
        rationale: MAX_RATIONALE_CHARS,
        additions: { count: MAX_INBOX_ADDITIONS, chars: MAX_INBOX_ADDITION_CHARS },
      },
    },
    ...(request.mode === "tidy"
      ? {
          instruction: request.instruction ?? null,
          turns: (context.turns ?? []).map((row) => ({
            page_id: row.page_id,
            page_key: row.page_key ?? null,
            title: row.title,
            reason: row.turn.reason ?? null,
            episode: row.turn.episode,
            body: row.body,
            options: row.options,
            active_chat: row.active_chat
              ? {
                  session_id: row.active_chat.session_id,
                  title: row.active_chat.display_title,
                  status: row.active_chat.status ?? null,
                }
              : null,
            pull_request_url: row.pull_request_url ?? null,
            scope: row.scope,
          })),
        }
      : {}),
    ...(request.mode === "batch" ? { batches: context.batches ?? [] } : {}),
    preferences: input.instructions,
    ...(agents ? { agents: agents.candidates, default_chat_agent: agents.defaultChat } : {}),
    projects: context.projects.map((project) => ({
      ...project,
      description: clip(project.description, 200),
    })),
    sessions: context.sessions.map((session) => ({
      ...session,
      title: clip(session.title, 120),
      preview: clip(session.preview, 600),
    })),
    messages,
    notes_outline: context.notes_outline,
    current_proposals: context.open_proposals.filter(
      (proposal) => proposal.action.type !== "execute_decision",
    ),
    correction: request.correction ?? null,
    skill_offers: input.skillOffers ?? [],
  };
  const prompt = (routingData: typeof data) => `Routing request
Submit with inbox_suggest; echo request_id and generation exactly. Cover all messages exactly once in ${request.mode === "batch" ? "batches or suggestions" : "suggestions"}, using only the supplied actions and target IDs. grouped/refine requires one action; a correction revises only its supplied proposal and members.
${request.mode === "tidy" ? "Include turn_advice with every Turn exactly once, using its episode. Use [] for suggestions or turn_advice if that set has no members. Set body only for reply (at most 4000 characters) and snoozed_until only for snooze (a future ISO instant with offset). Set unused fields to null. Every Turn needs a short summary; rationale may be null.\n" : ""}${request.mode === "batch" ? BATCH_CONTRACT : ""}save_to_notes: use for notes, references and fragments that ask for no work. Set parent_page_id to a fitting Page in notes_outline or null for the Inbox’s Notes page. Never create sections. Use null Project, chat and prompt fields and explicit_request false. keep means Add to Todo: hold work without a time, with null targets/prompt. mark_done: no targets or prompt, explicit_request false. snooze: null targets/prompt, explicit_request false, and required snoozed_until as a future offset-bearing ISO 8601 instant. Propose snooze only when the message says to wait until a resolvable time. Use keep with kind todo for someday or when no time can be resolved. Use the request clock and time zone to resolve relative dates. new_chat: project_id (nullable in Library) and prompt; send_to_chat: session_id and prompt; fork_chat: the origin session_id, prompt, and optional new_worktree (true when the origin has Git, false for the same directory, null to choose at delivery). Forks use the source Agent and always have explicit_request false. move_to_project: only project_id. Only new_chat sets chat_instance_id/chat_model/chat_effort, using an offered choice; otherwise these are null. Only chat actions have additions; otherwise []. explicit_request is a required boolean on every suggestion. plan: null targets/prompt/chat fields, no additions, explicit_request false, and steps [{key,project_id,title,body,agent:{instance_id,model,effort}|null,blocked_by:[key]}]. Plans have 2–8 unique step keys, only eligible Projects (a Project Inbox stays in its Project), offered Agent choices or null, and acyclic prerequisites naming other steps. Step titles are at most 120 characters and bodies at most 4000. Only plans carry steps. Plans always wait for the user.
${messages.some((message) => message.assigned_agent) ? "A message’s assigned_agent shows who does its work (Agent · model · effort). You still choose where the work goes. If any member is assigned, leave chat_instance_id, chat_model and chat_effort null for a new chat and leave every plan step agent null. For new-chat skills, use the newest assigned member’s instance_id.\n" : ""}${agents === null ? "No Agent choices are offered for this request. chat_instance_id, chat_model and chat_effort must all be null, including for new_chat; every plan step agent must also be null. Choices from earlier requests or list_agent_models do not apply.\n" : ""}Each chat prompt is a routing note of at most 30 words, since the chat receives the messages unchanged. For explicit_request true, use no additions or skills.
For other chat actions, propose at most three useful skills as {name,reason}. Match an exact name in skill_offers for that project_id and chat_instance_id (null uses the Inbox default when no member is assigned), or for that session_id. Keep dollar invocations from the user in the prompt; for explicit requests the unchanged original carries them. Never repeat them as optional skills. Put all skill advice in skills, never as dollar or slash invocations in prompt or additions. Use [] for other actions or when no skill fits.
Budgets: at most 16 suggestions/titles/members; prompt 2000, summary 200, rationale 600, provisional message title 80 characters; at most 12 additions of 600 characters. summary is nonempty; rationale may be null. Titles name only provisional messages. The whole response is at most 48 KiB.
Bodies use Nodex Markdown. [Image #N] marks its position. Attached images follow attached_images in message order; unavailable_images have no attachment. This request's data and scope supersede historical routing data.
JSON data:
${JSON.stringify(routingData)}`;
  const withSkills = prompt(data);
  if (Buffer.byteLength(withSkills) <= INBOX_SUGGESTION_MAX_INPUT_BYTES) return withSkills;
  const withoutSkills = prompt({ ...data, skill_offers: [] });
  if (Buffer.byteLength(withoutSkills, "utf8") > INBOX_SUGGESTION_MAX_INPUT_BYTES)
    throw new Error("These messages exceed the suggestion input budget; select fewer messages");
  return withoutSkills;
};

export interface ValidatedInboxSuggestion {
  readonly pageIds: readonly string[];
  readonly explicitRequest: boolean;
  readonly kind: InboxEntryKind;
  readonly action: InboxDispatchAction;
  readonly summary: string;
  readonly rationale: string | null;
}
/** Messages one change can finish together: added to a batch that exists, or a new one. */
export interface ValidatedInboxBatch {
  readonly batchId: string | null;
  readonly pageIds: readonly string[];
  readonly create: {
    readonly name: string;
    readonly action: InboxBatchAction;
    readonly rationale: string;
  } | null;
}
export interface InboxSuggestionValidation {
  readonly suggestions: readonly ValidatedInboxSuggestion[];
  readonly batches: readonly ValidatedInboxBatch[];
  readonly titles: ReadonlyMap<string, string>;
  readonly turnAdvice: readonly Omit<
    components["schemas"]["InboxSettledTurnAdvice"],
    "advice_id"
  >[];
}

const TRAILING_TITLE_PUNCTUATION = /[\s.,;:!?。，；：！？、…]+$/u;
const WRAPPING_QUOTES = /^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/gu;
export const cleanInboxTitle = (raw: string): string | null => {
  const title = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(WRAPPING_QUOTES, "")
    .replace(TRAILING_TITLE_PUNCTUATION, "")
    .trim();
  return title && title.length <= MAX_TITLE_CHARS ? title : null;
};

/**
 * A malformed decision invalidates the whole request; never silently repair authorization.
 * The Agent, model and effort a new chat names must be one it was offered, since Nodex starts
 * it exactly; how it chooses among them is its own judgment.
 */
export const validateInboxSuggestions = (
  supplied: unknown,
  context: CoreInboxDispatchContext,
  entries: readonly CoreInboxSuggestionInput[],
  request: InboxSuggestionRequestIdentity,
  candidates: readonly InboxAgentCandidate[] = [],
  skillOffers: readonly InboxSkillOffer[] = [],
  originChats: ReadonlyMap<string, InboxRoutingOriginChat> = new Map(),
): InboxSuggestionValidation => {
  if (Buffer.byteLength(JSON.stringify(supplied) ?? "", "utf8") > INBOX_SUGGESTION_MAX_OUTPUT_BYTES)
    throw new Error("Invalid Inbox suggestion: output exceeds the 48 KiB budget");
  const output = InboxSuggestionOutput.parse(supplied);
  const reject = (reason: string): never => {
    throw new Error(`Invalid Inbox suggestion: ${reason}`);
  };
  if (entries.some((entry) => entry.source.kind === "automation" || entry.source.kind === "nodex"))
    reject("Automations already have a run decision");
  if (output.request_id !== request.requestId || output.generation !== request.generation)
    reject("request identity changed");
  if (request.mode !== "tidy") {
    if (output.turn_advice !== undefined) reject("Turn advice is only available in a tidy");
    if (!output.suggestions.length && !output.batches?.length) reject("missing suggestions");
  }
  if (request.mode !== "batch" && output.batches !== undefined)
    reject("batches are only available when grouping follow-ups");
  if (request.mode === "tidy" && output.turn_advice === undefined)
    reject("a tidy needs turn_advice");
  if ((request.mode === "grouped" || request.mode === "refine") && output.suggestions.length !== 1)
    reject("a selected group needs one decision");
  const entriesById = new Map(entries.map((entry) => [entry.page_id, entry]));
  const projectIds = new Set(context.projects.map((project) => project.project_id));
  const sessionProjects = new Map(
    context.sessions.map((session) => [session.session_id, session.project_id ?? null]),
  );
  const allowed = new Set(allowedInboxActions(context, request));
  const claimed = new Set<string>();
  const claim = (id: string) => {
    if (!entriesById.has(id) || claimed.has(id)) reject("unknown or duplicate member");
    claimed.add(id);
  };
  const routingNote = (prompt: string | undefined) => {
    const count = countWords(prompt ?? "");
    if (count > MAX_ROUTING_NOTE_WORDS)
      reject(
        `the prompt is a ${count}-word routing note; use at most ${MAX_ROUTING_NOTE_WORDS} words and never restate the messages, which the chat receives unchanged`,
      );
  };
  const suggestions: ValidatedInboxSuggestion[] = [];
  const offered = (instanceId: string, model: string | null, effort: string | null) => {
    const agent: InboxAgentChoice = {
      instanceId,
      model,
      reasoningEffort: effort,
      serviceTier: null,
    };
    if (!isOfferedInboxChoice(candidates, agent))
      reject("an Agent, model or effort was not offered");
    return agent;
  };
  for (const raw of output.suggestions) {
    raw.page_ids.forEach(claim);
    if (!allowed.has(raw.action)) reject(`${raw.action} is not an allowed action`);
    if (request.mode === "batch" && (raw.page_ids.length !== 1 || raw.explicit_request))
      reject("a follow-up outside a batch is one message with explicit_request false");
    // A grouping run crosses Projects, so each message's own Inbox limits where it goes.
    const scope =
      request.mode === "batch" ? entriesById.get(raw.page_ids[0]!)!.scope : context.scope;
    const projectId = scope.kind === "project" ? scope.project_id : null;
    if (!raw.summary.trim()) reject("missing summary");
    const prompt = raw.prompt?.trim();
    // The chat receives the messages themselves beneath the prompt, so a prompt only routes them.
    const chat =
      raw.action === "new_chat" || raw.action === "send_to_chat" || raw.action === "fork_chat";
    if (chat) {
      routingNote(prompt);
      if (raw.explicit_request && raw.additions.length > 0)
        reject(`an explicit request has ${raw.additions.length} additions; use none`);
    }
    const chooses =
      raw.chat_instance_id !== null || raw.chat_model !== null || raw.chat_effort !== null;
    if (raw.action !== "new_chat" && chooses) reject("only a new chat chooses Agents");
    const members = raw.page_ids.map((id) => entriesById.get(id)!);
    const assigned = inboxAssignedAgentFromCore(members);
    if (assigned && (chooses || raw.steps?.some((step) => step.agent !== null)))
      reject(
        "a member already has an Agent Assignee; leave chat_instance_id, chat_model and chat_effort null and use null for every plan step agent",
      );
    if (
      raw.explicit_request &&
      (raw.action === "fork_chat" || members.some((entry) => entry.source.kind === "agent"))
    )
      reject("an Agent's follow-up or a fork requires the person's confirmation");
    const origin =
      raw.session_id &&
      members.some(({ source }) => source.kind === "agent" && source.session_id === raw.session_id)
        ? originChats.get(raw.session_id)
        : undefined;
    const eligibleOrigin =
      origin?.exists && !origin.archived && (projectId === null || origin.project_id === projectId)
        ? origin
        : undefined;
    const additions = raw.additions.map((addition) => addition.trim());
    if (additions.some((addition) => !addition)) reject("an empty addition");
    if (!chat && additions.length) reject("only a chat prompt has additions");
    if ((!chat || raw.explicit_request) && raw.skills.length)
      reject("this decision cannot suggest skills");
    if (chat) {
      const required = new Set(
        entries
          .filter((entry) => raw.page_ids.includes(entry.page_id))
          .flatMap((entry) => inboxSkillTokens(entry.body, "$")),
      );
      const promptNames = new Set(inboxSkillTokens(prompt ?? "", "$"));
      const offered = skillOffers.find((offer) =>
        raw.action !== "new_chat"
          ? offer.session_id === raw.session_id
          : offer.session_id == null &&
            offer.project_id === raw.project_id &&
            offer.instance_id === (assigned?.instanceId ?? raw.chat_instance_id),
      );
      const offeredNames = new Set(offered?.skills.map((skill) => skill.name));
      if (
        new Set(raw.skills.map((skill) => skill.name)).size !== raw.skills.length ||
        raw.skills.some(
          ({ name }) => !offeredNames.has(name) || required.has(name) || promptNames.has(name),
        )
      )
        reject("a skill is duplicated, already requested, or was not offered for this chat");
      if (
        [...promptNames].some((name) => !required.has(name)) ||
        inboxSkillTokens(prompt ?? "", "/").length ||
        additions.some(
          (addition) =>
            inboxSkillTokens(addition, "$").length || inboxSkillTokens(addition, "/").length,
        )
      )
        reject("put optional skill invocations only in skills");
      if (!raw.explicit_request && [...required].some((name) => !promptNames.has(name)))
        reject("keep the user's skill invocations in the prompt");
    }
    if (raw.action !== "plan" && raw.steps !== undefined) reject("only plans carry steps");
    let action: InboxDispatchAction;
    switch (raw.action) {
      case "plan": {
        if (
          raw.explicit_request ||
          raw.project_id !== null ||
          raw.session_id !== null ||
          raw.prompt !== null ||
          !raw.steps
        )
          reject("plans require user confirmation and only step destinations");
        const steps = raw.steps!;
        const keys = new Set(steps.map((step) => step.key));
        if (keys.size !== steps.length) reject("duplicate plan step keys");
        for (const step of steps) {
          if (
            !projectIds.has(step.project_id) ||
            (projectId !== null && step.project_id !== projectId)
          )
            reject("invalid plan Project");
          if (step.agent) offered(step.agent.instance_id, step.agent.model, step.agent.effort);
          if (
            new Set(step.blocked_by).size !== step.blocked_by.length ||
            step.blocked_by.some((key) => !keys.has(key) || key === step.key)
          )
            reject("invalid plan prerequisite key");
        }
        const complete = new Set<string>();
        const visit = (key: string, visiting: Set<string>): void => {
          if (visiting.has(key)) reject("plan prerequisites contain a cycle");
          if (complete.has(key)) return;
          const next = new Set(visiting).add(key);
          for (const blocker of steps.find((step) => step.key === key)!.blocked_by)
            visit(blocker, next);
          complete.add(key);
        };
        for (const key of keys) visit(key, new Set());
        action = {
          type: "plan",
          summary: raw.summary.trim(),
          steps: steps.map((step) => ({
            key: step.key,
            projectId: step.project_id,
            title: step.title,
            body: step.body,
            agent: step.agent
              ? {
                  instanceId: step.agent.instance_id,
                  model: step.agent.model,
                  effort: step.agent.effort,
                }
              : null,
            blockedBy: step.blocked_by,
          })),
        };
        break;
      }
      case "snooze":
        if (
          raw.explicit_request ||
          raw.project_id !== null ||
          raw.session_id !== null ||
          raw.prompt !== null ||
          Date.parse(raw.snoozed_until) <= Date.now()
        )
          reject("Snooze needs a future return time, with no execution fields or consent");
        action = { type: "snooze", snoozedUntil: raw.snoozed_until };
        break;
      case "save_to_notes":
        if (
          raw.explicit_request ||
          raw.project_id !== null ||
          raw.session_id !== null ||
          raw.prompt !== null ||
          (raw.parent_page_id !== null &&
            !context.notes_outline.some((page) => page.page_id === raw.parent_page_id))
        )
          reject("Save to Notes needs a section from the Notes outline and no execution fields");
        action = { type: "save_to_notes", parentPageId: raw.parent_page_id };
        break;
      case "mark_done":
        if (
          raw.explicit_request ||
          raw.project_id !== null ||
          raw.session_id !== null ||
          raw.prompt !== null
        )
          reject("Mark done cannot carry a request for work or execution fields");
        action = { type: "mark_done" };
        break;
      case "keep":
        if (raw.project_id !== null || raw.session_id !== null || raw.prompt !== null)
          reject("keep has execution fields");
        action = { type: "keep" };
        break;
      case "new_chat":
        if (
          !prompt ||
          raw.session_id !== null ||
          (raw.project_id !== null && !projectIds.has(raw.project_id)) ||
          (projectId !== null && raw.project_id !== projectId)
        )
          reject("invalid new chat destination or prompt");
        if (raw.chat_instance_id === null && (raw.chat_model !== null || raw.chat_effort !== null))
          reject("a chat model needs its Agent");
        action = {
          type: "new_chat",
          projectId: raw.project_id,
          prompt: prompt!,
          agent:
            raw.chat_instance_id === null
              ? null
              : offered(raw.chat_instance_id, raw.chat_model, raw.chat_effort),
          additions,
          ...(raw.skills.length ? { skills: raw.skills } : {}),
        };
        break;
      case "send_to_chat":
        if (
          !prompt ||
          raw.project_id !== null ||
          raw.session_id === null ||
          (!eligibleOrigin &&
            (!sessionProjects.has(raw.session_id) ||
              (projectId !== null && sessionProjects.get(raw.session_id) !== projectId)))
        )
          reject("invalid existing chat destination or prompt");
        action = {
          type: "send_to_chat",
          sessionId: raw.session_id!,
          prompt: prompt!,
          additions,
          ...(raw.skills.length ? { skills: raw.skills } : {}),
        };
        break;
      case "fork_chat":
        if (
          !prompt ||
          raw.project_id !== null ||
          !eligibleOrigin?.can_fork ||
          (raw.new_worktree === true && eligibleOrigin.has_git !== true)
        )
          reject("fork_chat needs a forkable origin chat and a prompt; a new worktree needs Git");
        action = {
          type: "fork_chat",
          sessionId: raw.session_id!,
          newWorktree: raw.new_worktree ?? null,
          prompt: prompt!,
          additions,
          ...(raw.skills.length ? { skills: raw.skills } : {}),
        };
        break;
      case "move_to_project":
        if (
          projectId !== null ||
          raw.project_id === null ||
          !projectIds.has(raw.project_id) ||
          raw.session_id !== null ||
          raw.prompt !== null
        )
          reject("invalid move destination");
        action = { type: "move_to_project", projectId: raw.project_id! };
        break;
    }
    suggestions.push({
      explicitRequest: raw.explicit_request,
      pageIds: raw.page_ids,
      kind: raw.kind,
      action,
      summary: raw.summary.trim(),
      rationale: raw.rationale?.trim() || null,
    });
  }
  const batches = (output.batches ?? []).map((raw): ValidatedInboxBatch => {
    raw.page_ids.forEach(claim);
    if ("batch_id" in raw) {
      const batch = context.batches?.find((candidate) => candidate.batch_id === raw.batch_id);
      if (!batch) return reject("unknown batch");
      if (raw.page_ids.length > batch.room)
        reject(`the batch “${batch.name}” has room for ${batch.room}`);
      return { batchId: raw.batch_id, pageIds: raw.page_ids, create: null };
    }
    const prompt = raw.prompt.trim();
    if (!raw.name.trim() || !prompt || !raw.rationale.trim())
      reject("a batch needs a name, prompt and rationale");
    routingNote(prompt);
    if (inboxSkillTokens(prompt, "$").length || inboxSkillTokens(prompt, "/").length)
      reject("a batch prompt has no skill invocations");
    const chooses =
      raw.chat_instance_id !== null || raw.chat_model !== null || raw.chat_effort !== null;
    let action: InboxBatchAction;
    if (raw.action === "new_chat") {
      if (raw.session_id !== null || (raw.project_id !== null && !projectIds.has(raw.project_id)))
        reject("invalid batch destination");
      if (chooses && raw.chat_instance_id === null) reject("a chat model needs its Agent");
      action = {
        type: "new_chat",
        projectId: raw.project_id,
        prompt,
        agent:
          raw.chat_instance_id === null
            ? null
            : offered(raw.chat_instance_id, raw.chat_model, raw.chat_effort),
        additions: [],
      };
    } else {
      const origin = raw.session_id === null ? undefined : originChats.get(raw.session_id);
      if (
        raw.project_id !== null ||
        chooses ||
        raw.session_id === null ||
        !(sessionProjects.has(raw.session_id) || (origin?.exists && !origin.archived))
      )
        reject("invalid batch chat");
      action = { type: "send_to_chat", sessionId: raw.session_id!, prompt, additions: [] };
    }
    return {
      batchId: null,
      pageIds: raw.page_ids,
      create: { name: raw.name.trim(), action, rationale: raw.rationale.trim() },
    };
  });
  if (
    new Set(batches.flatMap(({ batchId }) => batchId ?? [])).size !==
    batches.filter(({ batchId }) => batchId).length
  )
    reject("name each batch once");
  if (claimed.size !== entriesById.size) reject("missing members");
  const provisional = new Set(
    entries.filter((entry) => entry.title_provisional).map((entry) => entry.page_id),
  );
  const titles = new Map<string, string>();
  for (const raw of output.titles) {
    const title = cleanInboxTitle(raw.title);
    if (!provisional.has(raw.page_id) || titles.has(raw.page_id) || !title)
      reject("invalid title member or title");
    titles.set(raw.page_id, title!);
  }
  const turnAdvice = validateTurnAdvice(output.turn_advice ?? [], context, request, reject);
  return { suggestions, batches, titles, turnAdvice };
};

const replyReasons: ReadonlySet<components["schemas"]["TurnReason"]> = new Set([
  "review",
  "reply",
  "question",
  "blocked",
  "failed",
  "stalled",
]);

function validateTurnAdvice(
  advice: NonNullable<InboxSuggestionOutput["turn_advice"]>,
  context: CoreInboxDispatchContext,
  request: InboxSuggestionRequestIdentity,
  reject: (reason: string) => never,
): InboxSuggestionValidation["turnAdvice"] {
  if (request.mode !== "tidy") return [];
  const episodes = new Map((request.turns ?? []).map((turn) => [turn.page_id, turn.episode]));
  const turns = new Map((context.turns ?? []).map((turn) => [turn.page_id, turn]));
  const claimed = new Set<string>();
  const validated = advice.map((raw) => {
    const turn = turns.get(raw.page_id);
    const reason = turn?.turn.reason;
    if (
      !turn ||
      !reason ||
      (!replyReasons.has(reason) && reason !== "ready_to_start") ||
      episodes.get(raw.page_id) !== raw.episode ||
      turn.turn.episode !== raw.episode ||
      claimed.has(raw.page_id)
    )
      return reject("unknown, duplicate or changed Turn member");
    claimed.add(raw.page_id);
    if (!raw.summary.trim()) reject("missing Turn summary");
    if (raw.action !== "reply" && raw.body !== null) reject("only a reply has a body");
    if (raw.action !== "snooze" && raw.snoozed_until !== null)
      reject("only snooze has a return time");
    let action: InboxTurnAdviceAction | null = null;
    switch (raw.action) {
      case "reply": {
        const body = raw.body?.trim();
        if (!body || !replyReasons.has(reason) || !turn.active_chat || turn.active_chat.archived)
          return reject("a reply needs a body and a Turn that can reply to its active chat");
        if (reason === "question" && turn.options.length && !turn.options.includes(body))
          reject("a question answer must name one option exactly");
        action = { type: "reply", body };
        break;
      }
      case "accept":
        if (reason !== "review" && reason !== "reply")
          reject("only a review or reply can be accepted");
        action = { type: "accept" };
        break;
      case "start":
        if (reason !== "ready_to_start") reject("only ready work can be started");
        action = { type: "start" };
        break;
      case "settle":
        if (!isSettleableTurnReason(reason) || !turn.active_chat || turn.active_chat.archived)
          reject("only a reply or failed Turn with an active chat can be settled");
        action = { type: "settle" };
        break;
      case "snooze":
        if (!raw.snoozed_until || Date.parse(raw.snoozed_until) <= Date.now())
          return reject("a Turn snooze needs a future return time");
        action = { type: "snooze", snoozed_until: raw.snoozed_until };
        break;
      case "none":
        break;
    }
    return {
      page_id: raw.page_id,
      episode: raw.episode,
      action,
      summary: raw.summary.trim(),
      rationale: raw.rationale?.trim() || null,
    };
  });
  if (claimed.size !== episodes.size) reject("missing Turn members");
  return validated;
}

const MAX_FAILURE_CHARS = 160;
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const GENERATION_FAILURE_PREFIX = /^Text generation failed in [^:]+: /;
const CLI_FAILURE = /^(.*?CLI command failed): ([\s\S]*)$/;

/**
 * A runtime failure reduced to what may be logged or shown. A CLI's own output can echo the
 * captured text it was given, so only its final line is kept, and only when it reads as an error.
 */
export const loggableInboxRuntimeFailure = (reason: string): string => {
  const stripped = reason.replace(GENERATION_FAILURE_PREFIX, "");
  const cli = CLI_FAILURE.exec(stripped);
  if (!cli) return (stripped.split("\n")[0] ?? "").trim().slice(0, 500);
  const last =
    cli[2]!
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? "";
  return /error|fail|status|denied|refused|unauthori[sz]ed|disconnect/i.test(last)
    ? `${cli[1]}: ${last.slice(0, 300)}`
    : cli[1]!;
};

/** Turns runtime failures into one short reason the stream can show beside a message. */
export const describeInboxRuntimeFailure = (
  message: string,
  subject: "suggestion" | "dispatch",
): string => {
  const agent = subject === "suggestion" ? "the suggestion agent" : "the chat runtime";
  if (/\b401\b|unauthori[sz]ed|not (?:logged|signed) in|missing bearer|api key/i.test(message)) {
    return `Sign in to ${agent} first`;
  }
  if (/timed? ?out|deadline/i.test(message)) return `${capitalize(agent)} timed out`;
  if (/rate.?limit|\b429\b/i.test(message)) return `${capitalize(agent)} is rate limited`;
  if (/exceeded (?:its|their) .*budget/i.test(message)) {
    return `${capitalize(agent)} answered at more length than Nodex reads`;
  }
  if (/invalid (?:structured output|suggestion)|without a structured answer/i.test(message)) {
    return `${capitalize(agent)} answered in a form Nodex couldn’t read`;
  }
  const firstLine = loggableInboxRuntimeFailure(message);
  if (!firstLine) return subject === "suggestion" ? "The suggestion failed" : "The chat failed";
  return firstLine.length <= MAX_FAILURE_CHARS
    ? firstLine
    : `${firstLine.slice(0, MAX_FAILURE_CHARS - 1).trimEnd()}…`;
};
