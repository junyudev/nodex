import type { InboxEntry, InboxProposal } from "@nodex/mobile-protocol";
import { describe, expect, it } from "vitest";

import {
  decisionReversal,
  entryChatSession,
  entrySignature,
  snoozeLabel,
  messageChat,
  proposalAcceptance,
  proposalAction,
  proposalAttribution,
  proposalDestination,
  proposalHeadline,
  entryBrief,
  sourceLabel,
  suggestionView,
  turnActionView,
} from "./inbox-presentation";

const proposal = (overrides: Partial<InboxProposal> = {}): InboxProposal => ({
  proposalId: "p1",
  revision: 1,
  state: "open",
  outdated: false,
  summary: "Start a chat",
  rationale: null,
  origin: "agent",
  producedBy: null,
  action: {
    type: "new_chat",
    projectId: null,
    projectName: null,
    prompt: "Do it",
    skills: [],
    additions: [],
    agent: null,
  },
  failureMessage: null,
  failureKind: null,
  retryable: false,
  ...overrides,
});

const message = (
  overrides: Partial<import("@nodex/mobile-protocol").IntakeEntry> = {},
): InboxEntry => ({
  id: "m1",
  rowKind: "intake",
  snooze: null,
  pageId: "m1",
  pageKey: null,
  title: "t",
  titleProvisional: false,
  body: "b",
  bodyTruncated: false,
  submittedAt: "2026-11-04T00:00:00.000Z",
  source: { kind: "user", label: null },
  important: false,
  batch: null,
  edit: null,
  waiting: true,
  status: "triage",
  kind: null,
  suggestion: { state: "none", error: null },
  proposal: null,
  chatSessionId: null,
  scope: { kind: "library" },
  revision: 1,
  ...overrides,
});

describe("suggestionView", () => {
  it("has nothing to say about a message without advice", () => {
    expect(suggestionView(message())).toEqual({ kind: "none" });
  });

  it("says it is thinking while advice waits or runs", () => {
    for (const state of ["waiting", "pending"] as const) {
      expect(suggestionView(message({ suggestion: { state, error: null } }))).toEqual({
        kind: "thinking",
      });
    }
  });

  it("keeps a suggestion on offer while newer advice runs, unless an edit outdated it", () => {
    const open = proposal();
    const outdated = proposal({ outdated: true });
    const refreshing = { state: "pending", error: null } as const;
    expect(suggestionView(message({ proposal: open, suggestion: refreshing }))).toEqual({
      kind: "offer",
      proposal: open,
    });
    expect(suggestionView(message({ proposal: outdated, suggestion: refreshing }))).toEqual({
      kind: "thinking",
    });
    expect(suggestionView(message({ proposal: outdated }))).toEqual({
      kind: "offer",
      proposal: outdated,
    });
  });

  it("reports a failed suggestion with its reason", () => {
    expect(
      suggestionView(message({ suggestion: { state: "failed", error: "No Agent is signed in" } })),
    ).toEqual({ kind: "failed", message: "No Agent is signed in" });
  });

  it("shows delivery in progress and delivery failure as the record's own state", () => {
    expect(suggestionView(message({ proposal: proposal({ state: "dispatching" }) }))).toEqual({
      kind: "dispatching",
    });
    const failed = proposal({
      state: "failed",
      failureMessage: "The chat was archived",
      failureKind: "rejected",
    });
    expect(suggestionView(message({ proposal: failed }))).toEqual({
      kind: "dispatch-failed",
      proposal: failed,
      headline: "Couldn't deliver",
      message: "The chat was archived",
      retry: false,
    });
  });

  it("offers Retry only where its Space accepts it, and never resends an unconfirmed delivery", () => {
    const unavailable = proposal({
      state: "failed",
      failureMessage: "Map this repository on the Host before starting work",
      failureKind: "unavailable",
      retryable: true,
    });
    expect(suggestionView(message({ proposal: unavailable }))).toMatchObject({
      kind: "dispatch-failed",
      headline: "Couldn't deliver",
      message: "Map this repository on the Host before starting work",
      retry: true,
    });
    const uncertain = proposal({
      state: "dispatching",
      failureMessage: "Submitted to remote chat; open it to verify",
      failureKind: "unknown",
    });
    expect(suggestionView(message({ proposal: uncertain }))).toMatchObject({
      kind: "dispatch-failed",
      headline: "Delivery not confirmed",
      retry: false,
    });
  });

  it("offers nothing for a settled-away suggestion", () => {
    for (const state of ["superseded", "dismissed", "completed"] as const) {
      expect(suggestionView(message({ proposal: proposal({ state }) }))).toEqual({ kind: "none" });
    }
  });
});

describe("messageChat", () => {
  const started = (
    state: InboxProposal["state"],
    failureKind: InboxProposal["failureKind"] = null,
  ) => messageChat(message({ proposal: proposal({ state, failureKind }), chatSessionId: "s1" }));

  it("keeps a new chat closed until its host starts it, and while it cannot start", () => {
    expect(started("dispatching")).toEqual({ state: "starting" });
    expect(started("failed", "unavailable")).toEqual({ state: "failed" });
    expect(started("completed")).toEqual({ state: "open", sessionId: "s1" });
  });

  it("opens a chat that already exists, or that an unconfirmed delivery may have reached", () => {
    expect(started("dispatching", "unknown")).toEqual({ state: "open", sessionId: "s1" });
    const sent = proposal({
      state: "dispatching",
      action: {
        type: "send_to_chat",
        sessionId: "s1",
        chatTitle: null,
        prompt: "x",
        skills: [],
        additions: [],
      },
    });
    expect(messageChat(message({ proposal: sent, chatSessionId: "s1" }))).toEqual({
      state: "open",
      sessionId: "s1",
    });
    expect(messageChat(message())).toBeNull();
  });
});

describe("proposalDestination", () => {
  it("names the Library for a new chat outside any Project", () => {
    expect(
      proposalDestination({
        type: "new_chat",
        projectId: null,
        projectName: null,
        prompt: "x",
        skills: [],
        additions: [],
        agent: null,
      }),
    ).toBe("Library");
  });

  it("has no destination for keep", () => {
    expect(proposalDestination({ type: "keep" })).toBeNull();
  });
});

describe("sourceLabel", () => {
  it("does not label the person's own messages", () => {
    expect(sourceLabel(message())).toBeNull();
  });

  it("names an Agent or scheduled task source", () => {
    expect(sourceLabel(message({ source: { kind: "agent", label: "Fix login" } }))).toBe(
      "Fix login",
    );
  });
});

describe("entryBrief", () => {
  it("reads what someone else wrote as a brief, led by its title once it is a name", () => {
    const agent = { kind: "agent", label: "Fix login" } as const;
    expect(entryBrief(message())).toBeNull();
    expect(entryBrief(message({ source: agent, title: "Login loops" }))).toEqual({
      headline: "Login loops",
    });
    expect(entryBrief(message({ source: agent, titleProvisional: true }))).toEqual({
      headline: null,
    });
  });
});

describe("decisionReversal", () => {
  it("offers a way back from a decision that only clears the message", () => {
    expect(decisionReversal({ type: "done" })).toBeNull();
    expect(decisionReversal({ type: "keep" })).toBeNull();
    expect(decisionReversal({ type: "snooze", until: "2099-01-01T09:00:00Z" })).toEqual({
      type: "wake",
    });
  });

  it("offers none for a decision with its own way back or none at all", () => {
    expect(decisionReversal({ type: "delete" })).toBeNull();
    expect(decisionReversal({ type: "return" })).toBeNull();
    expect(decisionReversal({ type: "important", important: true })).toBeNull();
  });
});

describe("entrySignature", () => {
  const turn = (
    reason: Extract<InboxEntry, { rowKind: "turn" }>["turn"]["reason"],
    chatSessionId: string | null = "chat",
  ): Extract<InboxEntry, { rowKind: "turn" }> =>
    ({
      ...message(),
      rowKind: "turn",
      turn: {
        episode: "e1",
        reason,
        since: "2026-11-04T00:00:00.000Z",
        options: [],
        chatSessionId,
        pullRequestUrl: null,
        deliveryError: null,
        replyCapability: { kind: "available" },
      },
    }) as Extract<InboxEntry, { rowKind: "turn" }>;

  it("reads asks warm, reviews as the accent and trouble as danger", () => {
    expect(entrySignature(turn("question"))).toEqual({
      label: "Needs your answer",
      icon: "question",
      tone: "warning",
    });
    expect(entrySignature(turn("review"))?.tone).toBe("accent");
    expect(entrySignature(turn("failed"))?.tone).toBe("danger");
    expect(entrySignature(message())).toBeNull();
  });

  it("says whose move it is in the desktop's words", () => {
    expect(
      (
        [
          "question",
          "approval",
          "review",
          "blocked",
          "failed",
          "stalled",
          "ready_to_start",
        ] as const
      ).map((reason) => entrySignature(turn(reason))?.label),
    ).toEqual([
      "Needs your answer",
      "Needs your approval",
      "Ready for your review",
      "Blocked · needs you",
      "Failed · needs you",
      "Stalled · needs you",
      "Ready to start",
    ]);
    // Prerequisites that are all done leave the work ready to start.
    expect(entrySignature(turn(null))?.label).toBe("Ready to start");
  });

  it("opens a work row's chat and leaves intake to its message", () => {
    expect(entryChatSession(turn("question"))).toBe("chat");
    expect(entryChatSession(turn("ready_to_start", null))).toBeNull();
    expect(entryChatSession(message({ chatSessionId: "routed" }))).toBeNull();
  });

  it("can set aside a finished or failed chat even when only its desktop can reply", () => {
    const entry = turn("reply");
    entry.turn.replyCapability = { kind: "unavailable", reason: "Continue on desktop." };
    expect(turnActionView(entry)).toMatchObject({ settle: true, markDone: true, reply: false });
    expect(turnActionView(turn("failed"))).toMatchObject({ settle: true, markDone: false });
    expect(turnActionView(turn("reply", null)).settle).toBe(false);
    for (const reason of ["review", "question", "approval", "blocked"] as const) {
      expect(turnActionView(turn(reason))).toMatchObject({ settle: false, markDone: false });
    }
  });

  it("shows question options and reply only when their semantic owner is available", () => {
    const question = turn("question");
    question.turn.options = ["Continue", "Stop"];
    expect(turnActionView(question)).toMatchObject({
      reply: true,
      options: ["Continue", "Stop"],
      unavailableReason: null,
    });
    question.turn.replyCapability = {
      kind: "unavailable",
      reason: "Continue this chat on its desktop.",
    };
    expect(turnActionView(question)).toMatchObject({
      reply: false,
      options: [],
      unavailableReason: "Continue this chat on its desktop.",
    });
    const approval = turn("approval");
    expect(turnActionView(approval).reviewRequest).toBe(true);
    approval.turn.replyCapability = question.turn.replyCapability;
    expect(turnActionView(approval).reviewRequest).toBe(false);
  });

  it("keeps durable Accept and Start actions when native chat replies are unavailable", () => {
    for (const reason of ["review", "ready_to_start"] as const) {
      const entry = turn(reason);
      entry.turn.replyCapability = {
        kind: "unavailable",
        reason: "Continue this chat on its desktop.",
      };
      expect(turnActionView(entry)).toMatchObject({
        accept: reason === "review",
        start: reason === "ready_to_start",
        reply: false,
        reviewRequest: false,
        options: [],
      });
    }
  });
});

describe("proposalHeadline", () => {
  it("says what accepting will do, and where when that is known", () => {
    const newChat = {
      type: "new_chat",
      projectId: null,
      projectName: null,
      prompt: "x",
      additions: [] as string[],
      skills: [] as { name: string; reason: string }[],
      agent: null,
    } as const;
    expect(proposalHeadline(newChat)).toBe("Start a chat");
    expect(proposalHeadline({ ...newChat, projectId: "p", projectName: "nodex" })).toBe(
      "Start a chat in nodex",
    );
    expect(
      proposalHeadline({
        type: "send_to_chat",
        sessionId: "s",
        chatTitle: "Refactor",
        prompt: "x",
        skills: [],
        additions: [],
      }),
    ).toBe("Send to Refactor");
    expect(proposalHeadline({ type: "execute_decision", decisionId: "decision", name: null })).toBe(
      "Run this Automation",
    );
  });
});

describe("proposalAttribution", () => {
  it("names an Automation over whoever wrote the text", () => {
    expect(proposalAttribution({ origin: "automation", producedBy: "GPT" })).toBe(
      "From your Automation",
    );
    expect(proposalAttribution({ origin: "agent", producedBy: "GPT" })).toBe("Suggested by GPT");
    expect(proposalAttribution({ origin: "agent", producedBy: null })).toBe("Suggestion");
  });
});

describe("proposalAcceptance", () => {
  it("authorizes the exact revision that was shown", () => {
    const shown = proposal({ proposalId: "p", revision: 7 });
    expect(proposalAcceptance(shown)).toEqual({
      decision: { type: "accept", proposalId: "p", revision: 7 },
      done: "Done",
    });
    expect(proposalAcceptance(proposal({ action: { type: "keep" } })).done).toBe("Added to Todo");
  });
});

it("accepts exactly the skill names left checked after review", () => {
  const reviewed = proposal({
    action: {
      type: "send_to_chat",
      sessionId: "session",
      chatTitle: null,
      prompt: "Investigate",
      additions: [],
      skills: [
        { name: "review", reason: "Inspect the diff" },
        { name: "trace", reason: "Find the cause" },
      ],
    },
  });
  expect(proposalAcceptance(reviewed, ["review"]).decision).toEqual({
    type: "accept",
    proposalId: reviewed.proposalId,
    revision: reviewed.revision,
    keptSkillNames: ["trace"],
  });
});

it("offers and confirms Snooze through the exact proposal the person reviewed", () => {
  const action = { type: "snooze", snoozedUntil: "2099-01-01T09:00:00Z" } as const;
  expect(proposalAction(action).label).toMatch(/^Snooze · Jan 1, 2099,/);
  expect(proposalAcceptance(proposal({ action, revision: 4 }))).toEqual({
    decision: { type: "accept", proposalId: "p1", revision: 4 },
    done: "Snoozed",
  });
});

it("shows a return time while set aside and the original set-aside date after returning", () => {
  const setAt = new Date(2026, 10, 4, 10);
  const now = new Date(2026, 10, 5, 12);
  const snooze = { setAt: setAt.toISOString(), until: new Date(2026, 10, 6, 9).toISOString() };
  expect(snoozeLabel(message({ waiting: true, snooze }), now)).toMatch(/^Tomorrow,/);
  const returned = { ...snooze, until: now.toISOString() };
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(setAt);
  expect(snoozeLabel(message({ waiting: true, snooze: returned }), now)).toBe(
    `Back from snooze · set ${date}`,
  );
  expect(snoozeLabel(message({ waiting: false, snooze: null }), now)).toBeNull();
});
