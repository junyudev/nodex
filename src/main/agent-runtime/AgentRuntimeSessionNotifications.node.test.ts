import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { CodexThreadNotificationEvent } from "../../shared/codex-thread-notification";
import type {
  DesktopNotificationHideSelector,
  DesktopNotificationPayload,
  ThreadNotificationSettings,
} from "../../shared/types";
import { makeCodexThreadNotificationHandler } from "../codex/codex-thread-notification-handler";
import { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import type { AgentRuntimeProcessConnection } from "../platform/node/AgentRuntimeProcess";
import type {
  AgentRuntimeActivityTransition,
  SessionActivity as Activity,
} from "./AgentRuntimeSessionActivity";
import { run, type AgentRuntimeNotificationSession } from "./AgentRuntimeSessionNotifications";

const activity = (status: Activity["status"], overrides: Partial<Activity> = {}): Activity => ({
  sessionId: "session:a",
  threadId: "thread:a",
  status,
  activeRunId: status === "background" ? null : "run:1",
  pendingRequestCount: status === "waiting" ? 1 : 0,
  backgroundTasks: [],
  providerInstanceId: "codex",
  model: "gpt",
  updatedAt: "2026-10-15T10:00:00.000Z",
  ...overrides,
});

const harness = (options: {
  readonly presented?: boolean;
  /** Conversations in view; every conversation follows `presented` when absent. */
  readonly seenConversations?: readonly string[];
  readonly settings?: Partial<ThreadNotificationSettings>;
  readonly runStatus?: string;
  readonly reply?: string | null;
  readonly outcomeUnavailable?: boolean;
  readonly sideChatSource?: AgentRuntimeNotificationSession["sideChatSource"];
  readonly unreadableSessionId?: string;
  readonly automationPolicy?: "when_reported" | "every_run";
  readonly automationReport?: string;
  /** The person snoozed or settled every chat here. */
  readonly setAside?: boolean;
  /** The Run's last notice said that what it waited for failed. */
  readonly lastNoticeFailed?: boolean;
  /** The chat holds a live Wait until `wake()` ends it. */
  readonly holdsWait?: boolean;
}) => {
  let holdsWait = options.holdsWait ?? false;
  const requests: string[] = [];
  const outcomeInputs: unknown[] = [];
  const connection = {
    identity: { runtimeId: "runtime", runtimeGeneration: "1" },
    request: (method: string, input: unknown) =>
      Effect.sync(() => {
        requests.push(method);
        if (method === "thread.authority") return null;
        if (method === "run.outcome") {
          outcomeInputs.push(input);
          return options.outcomeUnavailable
            ? null
            : {
                status: options.runStatus ?? "completed",
                completedAt: "2026-08-01T00:00:00.000Z",
                userMessageId:
                  (input as { runId?: string }).runId === "run:automation"
                    ? "message:automation"
                    : "message:person",
                finalAssistantItemId: options.reply === null ? null : "item:reply",
                ...(options.lastNoticeFailed ? { lastNoticeFailed: true } : {}),
              };
        }
        if (method === "thread.item")
          return {
            type: "assistant_message",
            text: options.reply ?? "Done. The board is updated.",
          };
        throw new Error(`Unexpected ${method}`);
      }),
  } as unknown as AgentRuntimeProcessConnection;
  const unread: string[] = [];
  /** Every chat that came back to its person, in view or not. */
  const attention: string[] = [];
  const asks: (number | null)[] = [];
  const sourceSeen: boolean[] = [];
  /** Chats that came back only for a side chat that asked through them. */
  const leads: string[] = [];
  const events: CodexThreadNotificationEvent[] = [];
  const unreadAtCompletion: string[][] = [];
  const unreadAtQuestion: string[][] = [];
  const shown: DesktopNotificationPayload[] = [];
  const dismissed: DesktopNotificationHideSelector[] = [];
  // The shared native owner decides policy and copy exactly as for Codex conversations.
  const handle = makeCodexThreadNotificationHandler({
    getSettings: () => ({
      turnMode: "always",
      questionsEnabled: true,
      readbackEnabled: true,
      ...options.settings,
    }),
    isAppForegrounded: () => options.presented ?? false,
    isConversationSeen: () => options.presented ?? false,
    showNotification: (notification) => shown.push(notification),
    dismissNotification: (selector) => dismissed.push(selector),
  });
  const deliver = (transitions: readonly Omit<AgentRuntimeActivityTransition, "connection">[]) =>
    run({
      transitions: Stream.fromIterable(
        transitions.map((transition) => ({ ...transition, connection })),
      ),
      isSeen: ({ rootThreadId }) =>
        options.seenConversations?.includes(rootThreadId) ?? options.presented ?? false,
      readSession: (sessionId) =>
        sessionId === options.unreadableSessionId
          ? Effect.fail(
              new CoreRuntimeError({
                message: "Session binding is unavailable",
                operation: "workspace.read",
                reason: "request",
                retryable: false,
              }),
            )
          : Effect.succeed({
              title: sessionId === "session:source" ? "Source Session" : "Refine the board",
              archived: false,
              holdsWait,
              sideChatSource: sessionId === "session:a" ? (options.sideChatSource ?? null) : null,
            }),
      recordAttention: (sessionId, { seen, askedAt, sourceSeen: inSource, fromSideChat }) =>
        Effect.sync(() => {
          attention.push(sessionId);
          asks.push(askedAt);
          sourceSeen.push(inSource);
          if (fromSideChat) leads.push(sessionId);
          if (!seen) unread.push(sessionId);
          // Core keeps a chat its person set aside until it needs them.
          return { staysSetAside: options.setAside === true && askedAt === null };
        }),
      readAutomationNotificationPolicy: (messageId) =>
        Effect.succeed(
          messageId === "message:automation" && options.automationPolicy
            ? {
                policy: options.automationPolicy,
                report: options.automationReport ?? null,
                heartbeat: false,
              }
            : null,
        ),
      publish: (event) => {
        if (event.type === "turn-completed") unreadAtCompletion.push([...unread]);
        if (event.type === "user-input-requested") unreadAtQuestion.push([...unread]);
        events.push(event);
        handle(event);
      },
    });
  return {
    deliver,
    /** The Wait ended and woke the chat. */
    wake: () => {
      holdsWait = false;
    },
    requests,
    outcomeInputs,
    unread,
    attention,
    asks,
    sourceSeen,
    leads,
    unreadAtCompletion,
    unreadAtQuestion,
    events,
    shown,
    dismissed,
  };
};
const transition = (
  before: Activity | null,
  after: Activity | null,
  endedRun: AgentRuntimeActivityTransition["endedRun"] = null,
) => ({
  sessionId: "session:a",
  rootThreadId: "thread:a",
  observedAt: 100,
  before,
  after,
  endedRun,
});

it.effect.each(["completed", "failed", "interrupted", "cancelled"] as const)(
  "%s Run shows its persisted reply after native authority is released",
  (status) =>
    Effect.gen(function* () {
      const h = harness({ runStatus: status });
      yield* h.deliver([transition(activity("running"), null, { runId: "run:1", status })]);
      assert.deepEqual(h.unread, ["session:a"]);
      assert.deepEqual(h.asks, [
        status === "failed" ? Date.parse("2026-08-01T00:00:00.000Z") : null,
      ]);
      assert.deepEqual(h.unreadAtCompletion, [["session:a"]]);
      assert.strictEqual(h.shown.length, 1);
      assert.include(h.shown[0]!, {
        id: "turn-run:1",
        kind: "turn-complete",
        title: "Refine the board",
        body: "Done. The board is updated.",
        conversationId: "thread:a",
      });
      assert.deepEqual(h.outcomeInputs, [{ threadId: "thread:a", runId: "run:1" }]);
    }),
);

it.effect("an automatic wake Run after delegated results notifies once it finishes", () =>
  Effect.gen(function* () {
    const h = harness({});
    yield* h.deliver([
      transition(activity("running"), activity("background"), {
        runId: "run:1",
        status: "completed",
      }),
      transition(activity("background"), activity("running", { activeRunId: "run:wake" })),
      transition(activity("running", { activeRunId: "run:wake" }), null, {
        runId: "run:wake",
        status: "completed",
      }),
    ]);
    // The parent turn that handed work to children is continued, not finished.
    assert.deepEqual(
      h.shown.map((notification) => notification.id),
      ["turn-run:wake"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
  }),
);

it.effect("a chat that ends its turn holding a Wait stays quiet until its wake's Run ends", () =>
  Effect.gen(function* () {
    const h = harness({ holdsWait: true });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:1", status: "completed" }),
    ]);
    // Waiting for CI is in progress: nothing tells the person, and the chat stays read.
    assert.deepEqual(h.shown, []);
    assert.deepEqual(h.attention, []);
    const paused = h.events[0];
    assert.isTrue(paused?.type === "turn-completed" && paused.hasPendingContinuation);
    h.wake();
    yield* h.deliver([
      transition(null, activity("running", { activeRunId: "run:wake" })),
      transition(activity("running", { activeRunId: "run:wake" }), null, {
        runId: "run:wake",
        status: "completed",
      }),
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.id),
      ["turn-run:wake"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
  }),
);

it.effect("a Run that fails while its chat holds a Wait leaves the failure to the wake", () =>
  Effect.gen(function* () {
    const h = harness({ holdsWait: true, runStatus: "failed" });
    yield* h.deliver([transition(activity("running"), null, { runId: "run:1", status: "failed" })]);
    assert.deepEqual(h.shown, []);
    assert.deepEqual(h.attention, []);
  }),
);

it.effect("a seen Session stays read and its completion carries the reply for other channels", () =>
  Effect.gen(function* () {
    const h = harness({ presented: true, settings: { turnMode: "unseen" } });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:1", status: "completed" }),
    ]);
    assert.deepEqual(h.unread, []);
    assert.deepEqual(h.shown, []);
    const event = h.events[0];
    assert.isTrue(
      event?.type === "turn-completed" && event.lastAgentMessage === "Done. The board is updated.",
    );
  }),
);

it.effect("a missed terminal status is read once from the Runtime", () =>
  Effect.gen(function* () {
    const h = harness({ runStatus: "failed" });
    yield* h.deliver([transition(activity("running"), null, { runId: "run:1", status: null })]);
    const event = h.events[0];
    assert.isTrue(event?.type === "turn-completed" && event.status === "failed");
    assert.strictEqual(h.shown.length, 1);
    assert.deepEqual(h.requests, ["run.outcome", "thread.item"]);
  }),
);

it.effect("a new question asks for input and its resolution withdraws the notification", () =>
  Effect.gen(function* () {
    const h = harness({});
    yield* h.deliver([
      transition(activity("running"), activity("waiting")),
      transition(activity("waiting"), activity("running")),
    ]);
    assert.deepEqual(h.unread, ["session:a"]);
    assert.deepEqual(h.unreadAtQuestion, [["session:a"]]);
    assert.strictEqual(h.shown.length, 1);
    assert.include(h.shown[0]!, {
      kind: "question",
      title: "Refine the board",
      body: "Answer 1 question to proceed.",
    });
    assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[0]!.occurrenceId! }]);
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["user-input-requested", "request-resolved"],
    );
  }),
);

it.effect(
  "records when a replacement question actually arrived even if the count is unchanged",
  () =>
    Effect.gen(function* () {
      const h = harness({});
      yield* h.deliver([
        transition(
          activity("waiting", { latestRequestAt: "1970-01-01T00:00:00.010Z" }),
          activity("waiting", { latestRequestAt: "1970-01-01T00:00:00.020Z" }),
        ),
      ]);
      assert.deepEqual(h.asks, [20]);
    }),
);

it.effect("approval attention uses the requested action and withdraws on resolution", () =>
  Effect.gen(function* () {
    const h = harness({});
    const waiting = activity("waiting", {
      activeFlags: ["waitingOnApproval", "waitingOnUserInput"],
      approvalPrompt: "git push origin main",
    });
    yield* h.deliver([
      transition(activity("running"), waiting),
      transition(waiting, waiting),
      transition(waiting, activity("running")),
    ]);
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["approval-requested", "request-resolved"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
    assert.strictEqual(h.shown.length, 1);
    assert.include(h.shown[0]!, {
      title: "Refine the board needs approval",
      body: "git push origin main",
      navigationPath: "session:session%3Aa/thread:thread%3Aa",
    });
    assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[0]!.occurrenceId! }]);
    assert.deepEqual(h.requests, []);
  }),
);

it.effect(
  "switching attention replaces questions and approvals even at the same request count",
  () =>
    Effect.gen(function* () {
      const h = harness({});
      const question = activity("waiting", { activeFlags: ["waitingOnUserInput"] });
      const approval = activity("waiting", { activeFlags: ["waitingOnApproval"] });
      yield* h.deliver([
        transition(activity("running"), question),
        transition(question, approval),
        transition(approval, question),
        transition(question, null),
      ]);
      assert.deepEqual(
        h.events.map((event) => event.type),
        [
          "user-input-requested",
          "request-resolved",
          "approval-requested",
          "request-resolved",
          "user-input-requested",
          "request-resolved",
        ],
      );
      assert.deepEqual(
        h.dismissed,
        h.shown.map((notification) => ({ occurrenceId: notification.occurrenceId! })),
      );
    }),
);

it.effect(
  "another approval action refreshes the waiting episode without a completion notification",
  () =>
    Effect.gen(function* () {
      const h = harness({});
      const first = activity("waiting", {
        activeFlags: ["waitingOnApproval"],
        approvalPrompt: "git fetch",
      });
      const next = activity("waiting", {
        activeFlags: ["waitingOnApproval"],
        approvalPrompt: "git push",
      });
      yield* h.deliver([
        transition(activity("running"), first),
        transition(first, next, { runId: "run:1", status: "completed" }),
        transition(next, null),
      ]);
      assert.deepEqual(
        h.events.map((event) => event.type),
        ["approval-requested", "approval-requested", "request-resolved"],
      );
      assert.deepEqual(
        h.shown.map((notification) => notification.body),
        ["git fetch", "git push"],
      );
      assert.strictEqual(h.shown[0]?.occurrenceId, h.shown[1]?.occurrenceId);
      assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[1]!.occurrenceId! }]);
      assert.deepEqual(h.requests, []);
    }),
);

it.effect("a question revealed at a quiet Automation's turn end still marks it unread", () =>
  Effect.gen(function* () {
    const h = harness({ automationPolicy: "when_reported" });
    yield* h.deliver([
      transition(activity("running"), activity("running")),
      transition(activity("running"), activity("waiting", { activeRunId: null }), {
        runId: "run:automation",
        status: "completed",
      }),
      transition(activity("waiting", { activeRunId: null }), null),
    ]);
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["user-input-requested", "request-resolved"],
    );
    assert.deepEqual(
      h.shown.map((notification) => notification.kind),
      ["question"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[0]!.occurrenceId! }]);
  }),
);

it.effect("a live question that remains pending through turn end does not notify completion", () =>
  Effect.gen(function* () {
    const h = harness({});
    yield* h.deliver([
      transition(activity("running"), activity("waiting")),
      transition(activity("waiting"), activity("waiting", { activeRunId: null }), {
        runId: "run:1",
        status: "completed",
      }),
      transition(activity("waiting", { activeRunId: null }), null),
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.kind),
      ["question"],
    );
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["user-input-requested", "request-resolved"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
    assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[0]!.occurrenceId! }]);
    assert.notInclude(h.requests, "thread.item");
  }),
);

it.effect("delegated approvals notify their root while child questions leave it running", () =>
  Effect.gen(function* () {
    const h = harness({});
    const running = activity("running", { activeRunId: null });
    const waiting = activity("waiting", { activeRunId: null, activeFlags: ["waitingOnApproval"] });
    yield* h.deliver([
      transition(null, running),
      transition(running, running),
      transition(running, waiting),
      transition(waiting, null),
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.kind),
      ["question"],
    );
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["approval-requested", "request-resolved"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
  }),
);

it.effect("an idle side chat's completion opens its tab in the source Session", () =>
  Effect.gen(function* () {
    const h = harness({
      sideChatSource: { sessionId: "session:source/a", rootThreadId: "thread:source/b" },
    });
    yield* h.deliver([
      transition(activity("running", { sideChatSourceSessionId: "session:source/a" }), null, {
        runId: "run:1",
        status: "completed",
      }),
    ]);
    // Neither chat is in view, so Core also turns the source unread.
    assert.deepEqual(h.sourceSeen, [false]);
    assert.strictEqual(h.shown.length, 1);
    assert.include(h.shown[0]!, {
      conversationId: "thread:a",
      navigationPath: "session:session%3Asource%2Fa/thread:thread%3Asource%2Fb",
      activateTabId: "sidechat-session:session:a",
      title: "Refine the board",
      body: "Done. The board is updated.",
    });
    assert.deepEqual(h.unreadAtCompletion, [["session:a"]]);
    assert.deepEqual(h.outcomeInputs, [{ threadId: "thread:a", runId: "run:1" }]);
    const event = h.events[0];
    assert.isTrue(event?.type === "turn-completed");
    if (event?.type !== "turn-completed") return;
    assert.strictEqual(event.conversation.runtimeSessionId, "session:a");
  }),
);

it.effect("a side chat's reply keeps its source read while the source is in view", () =>
  Effect.gen(function* () {
    const h = harness({
      seenConversations: ["thread:source"],
      sideChatSource: { sessionId: "session:source", rootThreadId: "thread:source" },
    });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:1", status: "completed" }),
    ]);
    assert.deepEqual(h.unread, ["session:a"]);
    assert.deepEqual(h.sourceSeen, [true]);
  }),
);

it.effect.each(["running", "waiting"] as const)(
  "a %s side chat without a resolvable source never opens its own Scene",
  (status) =>
    Effect.gen(function* () {
      const h = harness({
        sideChatSource: { sessionId: "session:source", rootThreadId: null },
      });
      yield* h.deliver([
        transition(activity(status), null, { runId: "run:1", status: "completed" }),
      ]);
      assert.deepEqual(h.shown, []);
      // Ending a wait still withdraws its question, whoever owned the notification.
      assert.deepEqual(
        h.events.map((event) => event.type),
        status === "waiting" ? ["request-resolved"] : [],
      );
      assert.deepEqual(h.unread, ["session:a"]);
    }),
);

it.effect.each(["question", "approval"] as const)(
  "a temporary side chat notifies once through its visible source (%s)",
  (family) =>
    Effect.gen(function* () {
      const h = harness({
        sideChatSource: { sessionId: "session:source", rootThreadId: "thread:source" },
      });
      const waiting = activity("waiting", {
        activeRunId: null,
        activeFlags: [family === "approval" ? "waitingOnApproval" : "waitingOnUserInput"],
      });
      yield* h.deliver([
        transition(activity("running"), waiting, { runId: "run:1", status: "completed" }),
        {
          ...transition(null, { ...waiting, ownStatus: "idle" }),
          sessionId: "session:source",
          rootThreadId: "thread:source",
        },
        transition(waiting, null),
      ]);
      assert.deepEqual(
        h.shown.map((notification) => notification.conversationId),
        ["thread:source"],
      );
      assert.deepEqual(h.unread, ["session:source"]);
      // The source only leads to the side chat; its own conversation has nothing new.
      assert.deepEqual(h.leads, ["session:source"]);
      assert.deepEqual(
        h.events.map((event) => [
          event.type,
          "conversation" in event ? event.conversation.conversationId : event.conversationId,
        ]),
        [
          [family === "approval" ? "approval-requested" : "user-input-requested", "thread:source"],
          ["request-resolved", "thread:a"],
        ],
      );
    }),
);

it.effect("a chat's own Run still ends while a side chat asks through it", () =>
  Effect.gen(function* () {
    const h = harness({});
    const asking = activity("waiting", { activeFlags: ["waitingOnApproval"] });
    yield* h.deliver([
      transition(activity("running"), { ...asking, ownStatus: "running" }),
      transition(
        { ...asking, ownStatus: "running" },
        { ...asking, activeRunId: null, ownStatus: "idle" },
        { runId: "run:1", status: "completed" },
      ),
    ]);
    assert.deepEqual(
      h.shown.map(({ kind, body }) => [kind, body]),
      [
        ["question", h.shown[0]?.body],
        ["turn-complete", "Done. The board is updated."],
      ],
    );
    // The request only led to the side chat; the reply is the chat's own news.
    assert.deepEqual(h.attention, ["session:a", "session:a"]);
    assert.deepEqual(h.leads, ["session:a"]);
  }),
);

it.effect("a failed Session binding read leaves later notifications deliverable", () =>
  Effect.gen(function* () {
    const h = harness({ unreadableSessionId: "session:a" });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:1", status: "completed" }),
      {
        ...transition(activity("running"), null, { runId: "run:source", status: "completed" }),
        sessionId: "session:source",
        rootThreadId: "thread:source",
      },
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.conversationId),
      ["thread:source"],
    );
    assert.deepEqual(h.unread, ["session:source"]);
    assert.strictEqual(h.events.length, 1);
  }),
);

it.effect("a new waiting episode can notify again after resolution", () =>
  Effect.gen(function* () {
    const h = harness({});
    yield* h.deliver([
      transition(activity("running"), activity("waiting")),
      transition(activity("waiting"), activity("running")),
      transition(activity("running"), activity("waiting")),
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.kind),
      ["question", "question"],
    );
    assert.deepEqual(h.dismissed, [{ occurrenceId: h.shown[0]!.occurrenceId! }]);
  }),
);

it.effect.each([{ reply: null }, { outcomeUnavailable: true }])(
  "a known terminal Run without a readable reply retains completion fallback",
  (options) =>
    Effect.gen(function* () {
      const h = harness(options);
      yield* h.deliver([
        transition(activity("running"), null, { runId: "run:1", status: "completed" }),
      ]);
      assert.strictEqual(h.shown[0]?.body, "Nodex finished a turn.");
      assert.deepEqual(h.requests, ["run.outcome"]);
    }),
);

it.effect.each([{ outcomeUnavailable: true }, { runStatus: "rolled_back" }])(
  "a missing terminal observation does not notify an unknown or rolled-back Run",
  (options) =>
    Effect.gen(function* () {
      const h = harness(options);
      yield* h.deliver([transition(activity("running"), null, { runId: "run:1", status: null })]);
      assert.deepEqual(h.events, []);
      assert.deepEqual(h.unread, []);
      assert.deepEqual(h.requests, ["run.outcome"]);
    }),
);

it.effect("the ended Run's heartbeat decision still suppresses completion", () =>
  Effect.gen(function* () {
    const h = harness({
      reply: "Quiet update.\n<heartbeat><decision>DONT_NOTIFY</decision></heartbeat>",
    });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:1", status: "completed" }),
    ]);
    assert.strictEqual(h.events.length, 1);
    assert.deepEqual(h.shown, []);
    assert.deepEqual(h.unread, []);
  }),
);

it.effect.each(["completed", "interrupted", "failed"] as const)(
  "Automation notification policy binds only the exact %s Turn",
  (status) =>
    Effect.gen(function* () {
      const h = harness({ runStatus: status, automationPolicy: "when_reported" });
      yield* h.deliver([
        transition(activity("running"), null, { runId: "run:automation", status }),
        transition(activity("running"), null, { runId: "run:person", status }),
      ]);
      assert.deepEqual(
        h.shown.map((notice) => notice.id),
        ["turn-run:person"],
      );
      assert.deepEqual(h.unreadAtCompletion, [[], ["session:a"]]);
    }),
);

it.effect.each([
  { name: "only finished", told: false },
  { name: "was interrupted", runStatus: "interrupted", told: false },
  { name: "stopped on bad news", lastNoticeFailed: true, told: true },
  { name: "ended its reply with a question", reply: "Roll out on Monday?", told: true },
  { name: "failed", runStatus: "failed", told: true },
  {
    name: "reported in its heartbeat",
    reply: "CI broke.\n<heartbeat><decision>NOTIFY</decision></heartbeat>",
    told: true,
  },
  { name: "ran for an Automation that always notifies", automation: "every_run", told: false },
  {
    name: "ran for an Automation and reported",
    automation: "every_run",
    automationReport: "The figures are missing.",
    told: true,
  },
] as const)("a chat its person set aside tells them when it $name: $told", (scenario) =>
  Effect.gen(function* () {
    const status = ("runStatus" in scenario ? scenario.runStatus : null) ?? "completed";
    const automation = "automation" in scenario ? scenario.automation : undefined;
    const h = harness({
      setAside: true,
      runStatus: status,
      ...("reply" in scenario ? { reply: scenario.reply } : {}),
      ...("lastNoticeFailed" in scenario ? { lastNoticeFailed: true } : {}),
      ...(automation ? { automationPolicy: automation } : {}),
      ...("automationReport" in scenario ? { automationReport: scenario.automationReport } : {}),
    });
    yield* h.deliver([
      transition(activity("running"), null, {
        runId: automation ? "run:automation" : "run:1",
        status,
      }),
    ]);
    assert.deepEqual(h.asks, [scenario.told ? Date.parse("2026-08-01T00:00:00.000Z") : null]);
    assert.strictEqual(h.shown.length, scenario.told ? 1 : 0);
    // Other channels read the same verdict from the event.
    const event = h.events[0];
    assert.strictEqual(event?.type === "turn-completed" && event.setAside, !scenario.told);
  }),
);

it.effect("bad news a quiet Automation kept to itself stays quiet", () =>
  Effect.gen(function* () {
    const h = harness({ automationPolicy: "when_reported", lastNoticeFailed: true });
    yield* h.deliver([
      transition(activity("running"), null, { runId: "run:automation", status: "completed" }),
    ]);
    assert.deepEqual(h.attention, []);
    assert.deepEqual(h.shown, []);
  }),
);

it.effect("a child question handed to the person notifies and marks its root unread", () =>
  Effect.gen(function* () {
    const h = harness({});
    const working = activity("running", { pendingRequestCount: 0 });
    const handed = activity("waiting", { activeFlags: ["waitingOnUserInput"] });
    yield* h.deliver([
      transition(null, working),
      transition(working, handed),
      transition(handed, working),
    ]);
    assert.deepEqual(
      h.shown.map((notification) => notification.kind),
      ["question"],
    );
    assert.deepEqual(
      h.events.map((event) => event.type),
      ["user-input-requested", "request-resolved"],
    );
    assert.deepEqual(h.unread, ["session:a"]);
  }),
);
