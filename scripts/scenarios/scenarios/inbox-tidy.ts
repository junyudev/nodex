import { createUuidV7 } from "../../../src/shared/uuid-v7";
import type { InboxTurnAdviceAction } from "../../../src/shared/inbox";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioSeedPort,
} from "../contracts";

export const INBOX_TIDY_SCENARIO_ID = "inbox/tidy" as const;
export const INBOX_TIDY_SCENARIO_REVISION = 2 as const;

const WORK_AGENT = { instanceId: "codex", model: "gpt-5.5", effort: "medium" } as const;

type TurnRecipe = {
  readonly title: string;
  readonly status: "plan" | "doing" | "review";
  readonly body: string;
  /** How the chat stands: reported, waiting on a question, or finished without a report. */
  readonly state:
    | { readonly kind: "report"; readonly outcome: "ready" | "failed"; readonly summary: string }
    | { readonly kind: "question"; readonly question: string; readonly options: readonly string[] }
    | { readonly kind: "reply"; readonly excerpt: string };
  /** Nodex's advice for the Turn; absent leaves it unadvised. */
  readonly advice?: {
    readonly action: InboxTurnAdviceAction | null;
    readonly summary: string;
    readonly rationale: string;
  };
};

/**
 * Work whose move is the reader's: a review, a question, a finished reply, an answer that asks
 * nothing more, a failure.
 */
const TURNS = {
  review: {
    title: "Fix README install typo",
    status: "doing",
    body: "The install command in the README has a typo.",
    state: {
      kind: "report",
      outcome: "ready",
      summary: "Fixed the README install typo; checked all docs and found no other occurrences.",
    },
    advice: {
      action: { type: "accept" },
      summary: "A one-line fix with nothing else affected.",
      rationale: "The report covers the whole change and names the check that was run.",
    },
  },
  question: {
    title: "Choose session retention",
    status: "doing",
    body: "Decide how long completed sessions stay.",
    state: {
      kind: "question",
      question: "How long should completed sessions stay?",
      options: ["Keep 30 days", "Keep 90 days", "Keep until I delete them"],
    },
    advice: {
      action: { type: "reply", body: "Keep 90 days" },
      summary: "Answers with 90 days, as your preferences ask for longer retention.",
      rationale: "Your routing preferences say to keep history for at least a quarter.",
    },
  },
  reply: {
    title: "Land the docs pass",
    status: "doing",
    body: "Comments and visual pass over the docs.",
    state: {
      kind: "reply",
      excerpt:
        "CI on PR #176 is all green: 24 checks pass, including `required`. No new review comments, and GitHub reports it mergeable. Should I land it?",
    },
    advice: {
      action: {
        type: "reply",
        body: "Yes, land it: rebase onto main, merge once required passes, then watch Main CI.",
      },
      summary: "Tells the chat to land the pull request.",
      rationale:
        "Every check passed and nothing is left for review, as you asked for CI-green work.",
    },
  },
  answered: {
    title: "Check the CI Node version",
    status: "doing",
    body: "Which Node version does CI run?",
    state: {
      kind: "reply",
      excerpt:
        "CI runs Node 24.22.1 on macOS, Linux and Windows, pinned by `.node-version`; the release jobs read the same file.",
    },
    advice: {
      action: { type: "settle" },
      summary: "It answered your question and asks nothing more.",
      rationale: "The reply settles what you asked, and the chat has nothing pending.",
    },
  },
  failed: {
    title: "Restore search indexing",
    status: "doing",
    body: "Search stopped returning new Pages.",
    state: {
      kind: "report",
      outcome: "failed",
      summary:
        "The index rebuild failed: the search service rejected its credentials. No documents changed.",
    },
    advice: {
      action: null,
      summary: "It needs new search credentials from you before it can try again.",
      rationale: "Only you can issue the credentials the service rejected.",
    },
  },
} as const satisfies Readonly<Record<string, TurnRecipe>>;

/** Messages waiting in Triage, each with the suggestion a tidy would leave on it. */
const MESSAGES = {
  report: {
    body: "Growth weekly · Dec 7\n\nLanding visits rose to 693, 5.6 times the week before; download clicks fell; outside installs and use both grew.",
    action: { type: "mark_done" },
    kind: "note",
    summary: "A report with nothing to act on.",
    rationale: "You asked for weekly reports to be marked done once read.",
  },
  quirk: {
    body: "Fix the small UI quirk: the Read tool row wraps its path onto a second line.",
    action: {
      type: "new_chat",
      projectId: "project",
      prompt: "Keep the Read tool row's path on one line, truncating it like other tool rows.",
      agent: null,
      additions: [],
    },
    kind: "todo",
    summary: "A small fix in the chat transcript.",
    rationale: "Tool rows live in Nodex's conversation view.",
  },
  idea: {
    body: "Idea: show each chat's token spend in Activity.",
    action: { type: "save_to_notes", parentPageId: null },
    kind: "note",
    summary: "An idea to keep, with no work asked for yet.",
    rationale: "It reads as a thought for later rather than a request.",
  },
} as const;

export interface InboxTidyScenarioFacts extends ScenarioFacts {
  readonly turnCount: number;
  readonly advisedTurnCount: number;
  readonly suggestedMessageCount: number;
}

const requireInboxTidyFacts = (value: unknown): InboxTidyScenarioFacts => {
  const envelope = parseScenarioFacts(value);
  const candidate = value as Partial<InboxTidyScenarioFacts>;
  if (
    envelope.scenarioId !== INBOX_TIDY_SCENARIO_ID ||
    envelope.scenarioRevision !== INBOX_TIDY_SCENARIO_REVISION ||
    ![candidate.turnCount, candidate.advisedTurnCount, candidate.suggestedMessageCount].every(
      (count) => typeof count === "number" && Number.isInteger(count) && count >= 0,
    )
  )
    throw new Error("inbox/tidy facts are invalid");
  return value as InboxTidyScenarioFacts;
};

/**
 * An Inbox right after a tidy: Turns whose moves Nodex advised, one it left for the reader, and
 * messages with their suggestions, so the selection bar can confirm them together.
 */
const materialize = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  const project = await port.createProject({ name: "Nodex", sources: [workspace] });
  if (!project.defaultDatabaseViewId) throw new Error("inbox/tidy Project has no Board");
  const pages: Record<string, string> = {};
  const entities: Record<string, string> = {};

  for (const [key, message] of Object.entries(MESSAGES)) {
    const { pageId } = await port.sendInboxMessage(message.body);
    pages[key] = pageId;
    await port.settleRoutingSuggestion({
      pageIds: [pageId],
      action:
        message.action.type === "new_chat"
          ? { ...message.action, projectId: project.id }
          : message.action,
      kind: message.kind,
      summary: message.summary,
      rationale: message.rationale,
    });
  }

  for (const [key, recipe] of Object.entries<TurnRecipe>(TURNS)) {
    const pageId = createUuidV7();
    pages[key] = pageId;
    await port.createPage({
      key,
      pageId,
      operationId: createUuidV7(),
      projectId: project.id,
      status: recipe.status,
      title: recipe.title,
      markdown: recipe.body,
    });
    await port.setPageWork(project.id, pageId, {
      assignee: {
        kind: "agent",
        instance_id: WORK_AGENT.instanceId,
        model: WORK_AGENT.model,
        effort: WORK_AGENT.effort,
      },
      auto_start: false,
    });
    const state = recipe.state;
    const chat = await port.createWorkChat({
      projectId: project.id,
      pageId,
      title: recipe.title,
      selection: WORK_AGENT,
      ...(state.kind === "reply"
        ? {}
        : {
            thread: {
              threadId: createUuidV7(),
              threadName: recipe.title,
              threadPreview: state.kind === "report" ? state.summary : state.question,
              statusType: state.kind === "question" ? "active" : "idle",
              statusActiveFlags: state.kind === "question" ? ["waitingOnUserInput"] : [],
              unread: false,
            },
          }),
    });
    entities[`${key}Session`] = chat.sessionId;
    if (state.kind === "report")
      await port.reportPageWork({
        sessionId: chat.sessionId,
        pageId,
        outcome: state.outcome,
        summary: state.summary,
      });
    else
      await port.recordSessionExecution(chat.sessionId, {
        state: state.kind === "question" ? "waiting" : "idle",
        runId: `scenario:${key}`,
        runStartedAt: state.kind === "reply" ? Date.now() + 1 : 0,
        pendingRequestIds: state.kind === "question" ? ["scenario:question"] : [],
        pendingRequests:
          state.kind === "question"
            ? [
                {
                  id: "scenario:question",
                  kind: "question",
                  question: state.question,
                  options: [...state.options],
                },
              ]
            : [],
        queue: null,
        terminalStatus: state.kind === "reply" ? "completed" : null,
        ...(state.kind === "reply" ? { lastReplyExcerpt: state.excerpt } : {}),
        personStopped: false,
        stalled: false,
        progressFingerprint: `scenario:${key}`,
        progressSince: 0,
      });
    if (recipe.advice)
      await port.settleTurnAdvice({
        pageId,
        action: recipe.advice.action,
        summary: recipe.advice.summary,
        rationale: recipe.advice.rationale,
      });
  }

  return {
    version: 1,
    scenarioId: INBOX_TIDY_SCENARIO_ID,
    scenarioRevision: INBOX_TIDY_SCENARIO_REVISION,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey: pages,
    entityIdsByKey: entities,
    minimumCommitSeq: 0,
    materializedAt: new Date().toISOString(),
  };
};

const inspect = async (port: ScenarioSeedPort): Promise<InboxTidyScenarioFacts> => {
  const items = (await port.readInbox()).items;
  const turns = items.filter((item) => item.rowKind === "turn");
  const facts: InboxTidyScenarioFacts = {
    scenarioId: INBOX_TIDY_SCENARIO_ID,
    scenarioRevision: INBOX_TIDY_SCENARIO_REVISION,
    turnCount: turns.length,
    advisedTurnCount: turns.filter((item) => item.turn?.advice?.episode === item.turn?.turn.episode)
      .length,
    suggestedMessageCount: items.filter(
      (item) => item.rowKind === "intake" && item.proposal?.state === "open",
    ).length,
  };
  if (
    facts.turnCount !== Object.keys(TURNS).length ||
    facts.advisedTurnCount !== Object.keys(TURNS).length ||
    facts.suggestedMessageCount !== Object.keys(MESSAGES).length
  )
    throw new Error(`inbox/tidy facts do not match revision ${INBOX_TIDY_SCENARIO_REVISION}`);
  return facts;
};

export const inboxTidyScenario: ScenarioDomainRecipe = {
  id: INBOX_TIDY_SCENARIO_ID,
  revision: INBOX_TIDY_SCENARIO_REVISION,
  materialize,
  inspect,
  parseFacts: requireInboxTidyFacts,
};
