import { createUuidV7 } from "../../../src/shared/uuid-v7";
import type { InboxDispatchAction } from "../../../src/shared/inbox";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioSeedPort,
} from "../contracts";

export const INBOX_FOLLOW_UPS_SCENARIO_ID = "inbox/follow-ups" as const;
export const INBOX_FOLLOW_UPS_SCENARIO_REVISION = 1 as const;

/** The chats that noticed things while they did other work. */
const CHATS = {
  release: "Ship the 1.9 release",
  editor: "Speed up large documents",
  sync: "Rework phone sync",
} as const;

interface FollowUp {
  readonly from: keyof typeof CHATS;
  readonly title: string;
  readonly body: string;
}

/** Follow-ups one change can finish, whichever chats noticed them, as a grouping run found them. */
const BATCHES = [
  {
    name: "Release checks that miss failures",
    prompt: "Make each release check fail when the step it guards fails.",
    rationale:
      "Two chats hit these. All three are in the release scripts and share one test harness.",
    followUps: [
      {
        from: "release",
        title: "The notarization check passes when Apple rejects the upload",
        body: "`scripts/release/notarize.ts` reads only the command's exit code. Apple returns 0 for a rejected upload, so the release goes on.\n\nSeen in run 4821; the rejection is only in the log.",
      },
      {
        from: "sync",
        title: "Checksum step skips the Windows installer",
        body: "The glob in `checksums.ts` matches `.dmg` and `.AppImage` only, so the Windows installer ships without a checksum.",
      },
      {
        from: "release",
        title: "A cancelled upload is reported as published",
        body: "Cancelling the job mid-upload still writes the published marker. The next run then skips the version.",
      },
    ],
  },
  {
    name: "Editor keyboard gaps",
    prompt: "Fix these three keyboard gaps in the editor and cover them with browser tests.",
    rationale: "Three chats ran into these. One keymap owns all of them.",
    followUps: [
      {
        from: "editor",
        title: "Shift+Tab does not outdent a toggle's first child",
        body: "Only the first child is affected; later children outdent normally.",
      },
      {
        from: "release",
        title: "Undo after pasting a table also removes the line above it",
        body: "Paste a table below a paragraph, then undo once: the paragraph goes too.",
      },
      {
        from: "sync",
        title: "Arrow keys skip a collapsed heading",
        body: "Moving up from the block below a collapsed heading lands two blocks higher.",
      },
    ],
  },
] as const satisfies readonly {
  readonly name: string;
  readonly prompt: string;
  readonly rationale: string;
  readonly followUps: readonly FollowUp[];
}[];

/** What the same run advised alone. */
const SINGLES = [
  {
    from: "sync",
    title: "Phone sync retries forever after sign-out",
    body: "Signing out leaves the retry timer running, so the phone keeps asking until it restarts.",
    action: { type: "mark_done" },
    summary: "Already fixed.",
    rationale: "Fixed on main in “Stop phone sync when its account signs out”.",
  },
  {
    from: "editor",
    title: "Rejected notarization uploads still count as passed",
    body: "While checking a build: Apple rejected the upload and the release step stayed green.",
    action: { type: "mark_done" },
    summary: "Reported already.",
    rationale: "Same as “The notarization check passes when Apple rejects the upload”.",
  },
  {
    from: "sync",
    title: "Conflict copies pile up in the phone's cache",
    body: "Each resolved conflict leaves its copy behind. A phone used for a month had 340 of them, 1.2 GB in all.",
    action: { type: "new_chat" },
    summary: "Clean up conflict copies once a conflict is resolved.",
    rationale: "It stands alone: nothing else waiting touches the phone's cache.",
  },
] as const satisfies readonly (FollowUp & {
  readonly action: { readonly type: "mark_done" | "new_chat" };
  readonly summary: string;
  readonly rationale: string;
})[];

/** Noticed since that run, so they wait to be grouped. */
const UNGROUPED = [
  {
    from: "editor",
    title: "Image captions lose focus when the image reloads",
    body: "Typing a caption while the image refreshes moves focus to the page body.",
  },
  {
    from: "release",
    title: "Release notes list a change twice when two pull requests share a title",
    body: "The generator groups by title, not by pull request number.",
  },
] as const satisfies readonly FollowUp[];

/** What the reader sent themself, which stays in the Inbox. */
const OWN_MESSAGE = {
  body: "Look into why the first launch takes so long on Intel Macs.",
  prompt: "Profile a first launch on an Intel Mac and report what takes the time.",
} as const;

/** A batch that came back: one chat worked on all four and reported each. */
const RESULTS = {
  chat: "Tidy the settings pages",
  pages: [
    {
      title: "Settings search ignores section names",
      outcome: "ready",
      summary:
        "Search now matches section names as well as settings. Added a test for each section.",
    },
    {
      title: "Theme preview flickers on first open",
      outcome: "ready",
      summary: "The preview waits for its theme before it draws. Checked in light and dark.",
    },
    {
      title: "Shortcut editor accepts duplicates",
      outcome: "ready",
      summary: "A shortcut already in use now names the command that has it and offers to move it.",
    },
    {
      title: "Reset all settings keeps the old font size",
      outcome: "blocked",
      summary:
        "Font size is stored per window, not with the other settings.\n\nShould **Reset all** also change windows that are open, or only new ones?",
    },
  ],
} as const;

export interface InboxFollowUpsScenarioFacts extends ScenarioFacts {
  readonly batchSizes: readonly number[];
  readonly looseCount: number;
  readonly resultCount: number;
}

const requireFacts = (value: unknown): InboxFollowUpsScenarioFacts => {
  const envelope = parseScenarioFacts(value);
  const candidate = value as Partial<InboxFollowUpsScenarioFacts>;
  if (
    envelope.scenarioId !== INBOX_FOLLOW_UPS_SCENARIO_ID ||
    envelope.scenarioRevision !== INBOX_FOLLOW_UPS_SCENARIO_REVISION ||
    !Array.isArray(candidate.batchSizes) ||
    typeof candidate.looseCount !== "number" ||
    typeof candidate.resultCount !== "number"
  )
    throw new Error("inbox/follow-ups facts are invalid");
  return value as InboxFollowUpsScenarioFacts;
};

const idleThread = (title: string, preview: string) => ({
  threadId: createUuidV7(),
  threadName: title,
  threadPreview: preview,
  statusType: "idle" as const,
  statusActiveFlags: [],
  unread: false,
});

/**
 * Follow-ups after a grouping run: two batches, one already fixed, one that repeats another,
 * one that stands alone and two noticed since. The Inbox beside them holds the reader's own
 * message and a batch that came back from its chat.
 */
const materialize = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  const project = await port.createProject({ name: "Nodex", sources: [workspace] });
  if (!project.defaultDatabaseViewId) throw new Error("inbox/follow-ups Project has no Board");
  const sessions = new Map<string, string>();
  for (const [key, title] of Object.entries(CHATS)) {
    const chat = await port.createRelatedChat({
      projectId: project.id,
      relatedPageIds: [],
      noThreadFallbackTitle: title,
      thread: idleThread(title, "Done."),
    });
    sessions.set(key, chat.sessionId);
  }
  const pageIdsByKey: Record<string, string> = {};
  const send = async ({ from, title, body }: FollowUp) => {
    const sessionId = sessions.get(from);
    if (!sessionId) throw new Error(`inbox/follow-ups has no ${from} chat`);
    const { pageId } = await port.sendFollowUp({ sessionId, title, body });
    pageIdsByKey[title] = pageId;
    return pageId;
  };
  const newChat = (prompt: string): Extract<InboxDispatchAction, { type: "new_chat" }> => ({
    type: "new_chat",
    projectId: project.id,
    prompt,
    agent: null,
    additions: [],
  });

  const batches = [];
  for (const { name, prompt, rationale, followUps } of BATCHES) {
    const pageIds = [];
    for (const followUp of followUps) pageIds.push(await send(followUp));
    batches.push({ name, rationale, pageIds, action: newChat(prompt) });
  }
  const suggestions = [];
  for (const single of SINGLES)
    suggestions.push({
      pageIds: [await send(single)],
      action:
        single.action.type === "new_chat"
          ? newChat(single.summary)
          : ({ type: "mark_done" } as const),
      kind: null,
      summary: single.summary,
      rationale: single.rationale,
    });
  await port.groupFollowUps({ batches, suggestions });
  for (const followUp of UNGROUPED) await send(followUp);

  // Settled in advance, so opening the scenario asks no Agent for advice.
  const own = await port.sendInboxMessage(OWN_MESSAGE.body);
  await port.settleRoutingSuggestion({
    pageIds: [own.pageId],
    action: newChat(OWN_MESSAGE.prompt),
    kind: "question",
    summary: OWN_MESSAGE.prompt,
    rationale: "The question names no chat that already looks into it.",
  });

  const resultPageIds: string[] = [];
  for (const { title } of RESULTS.pages) {
    const pageId = createUuidV7();
    pageIdsByKey[title] = pageId;
    resultPageIds.push(pageId);
    await port.createPage({
      key: title,
      pageId,
      operationId: createUuidV7(),
      projectId: project.id,
      status: "doing",
      title,
      markdown: title,
    });
  }
  const worker = await port.createRelatedChat({
    projectId: project.id,
    relatedPageIds: resultPageIds,
    handOff: true,
    noThreadFallbackTitle: RESULTS.chat,
    thread: idleThread(RESULTS.chat, "Three are ready and one needs a decision."),
  });
  const runId = createUuidV7();
  for (const [index, { outcome, summary }] of RESULTS.pages.entries())
    await port.reportPageWork({
      runId,
      sessionId: worker.sessionId,
      pageId: resultPageIds[index] ?? "",
      outcome,
      summary,
    });

  return {
    version: 1,
    scenarioId: INBOX_FOLLOW_UPS_SCENARIO_ID,
    scenarioRevision: INBOX_FOLLOW_UPS_SCENARIO_REVISION,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey,
    entityIdsByKey: { ...Object.fromEntries(sessions), worker: worker.sessionId },
    minimumCommitSeq: 0,
    materializedAt: new Date().toISOString(),
  };
};

const inspect = async (port: ScenarioSeedPort): Promise<InboxFollowUpsScenarioFacts> => {
  const followUps = (await port.readInbox({ kind: "all" }, "follow_ups")).items;
  const inbox = (await port.readInbox({ kind: "all" })).items;
  const members = new Map<string, number>();
  for (const { batch } of followUps)
    if (batch) members.set(batch.batchId, (members.get(batch.batchId) ?? 0) + 1);
  const facts: InboxFollowUpsScenarioFacts = {
    scenarioId: INBOX_FOLLOW_UPS_SCENARIO_ID,
    scenarioRevision: INBOX_FOLLOW_UPS_SCENARIO_REVISION,
    batchSizes: [...members.values()],
    looseCount: followUps.filter((item) => item.batch === null).length,
    resultCount: inbox.filter((item) => item.rowKind === "turn").length,
  };
  if (
    facts.batchSizes.length !== BATCHES.length ||
    facts.batchSizes.some((size) => size !== 3) ||
    facts.looseCount !== SINGLES.length + UNGROUPED.length ||
    facts.resultCount !== RESULTS.pages.length
  )
    throw new Error(
      `inbox/follow-ups facts do not match revision ${INBOX_FOLLOW_UPS_SCENARIO_REVISION}: ${JSON.stringify(facts)}`,
    );
  return facts;
};

export const inboxFollowUpsScenario: ScenarioDomainRecipe = {
  id: INBOX_FOLLOW_UPS_SCENARIO_ID,
  revision: INBOX_FOLLOW_UPS_SCENARIO_REVISION,
  materialize,
  inspect,
  parseFacts: requireFacts,
};
