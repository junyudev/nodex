import { describe, expect, test, vi } from "vite-plus/test";

import type { CodexConversationTurn } from "../../lib/types";
import type { AgentRuntimeOutgoingMessage } from "../../../shared/agent-runtime-api";
import type { OutgoingMessageOutbox } from "./outgoing-message-outbox";
import {
  createOutgoingMessageOwner,
  OutgoingMessageWithdrawnError,
  hasDurableCanonicalOutgoingMessage,
  selectOutgoingFollowUps,
  projectOutgoingFollowUps,
  readLegacyFollowUpTurns,
} from "./outgoing-message-owner";

const LAUNCH_ID = "01991e60-b800-7000-8000-000000000001";
const MESSAGE_ID = "01991e60-b800-7000-8000-000000000002";

function canonicalTurn(clientUserMessageId: string): CodexConversationTurn {
  return {
    threadId: "thread_1",
    turnId: "turn_1",
    status: "inProgress",
    itemIds: ["user_1"],
    items: [
      {
        threadId: "thread_1",
        turnId: "turn_1",
        itemId: "user_1",
        type: "userMessage",
        kind: "userMessage",
        semanticKind: "userMessage",
        role: "user",
        status: "completed",
        markdownText: "Trace the launch.",
        rawItem: {
          id: "user_1",
          type: "userMessage",
          clientId: clientUserMessageId,
          content: [],
        },
        createdAt: 10,
        updatedAt: 10,
      },
    ],
  };
}

describe("OutgoingMessageOwner", () => {
  test("a remounted command retains its original launch, user-message and admission time", () => {
    const owner = createOutgoingMessageOwner({
      createId: () => {
        throw new Error("A resumed command must retain its identity");
      },
      now: () => 500,
    });
    const input = {
      originProjectId: "project_1",
      originSessionId: "side_session",
      prompt: "Answer separately",
      identity: { launchId: LAUNCH_ID, clientUserMessageId: MESSAGE_ID, acceptedAt: 100 },
    };
    const first = owner.begin(input);
    owner.update(first.launchId, { phase: "startingThread" });
    const resumed = owner.begin(input);
    expect(resumed).toEqual(first);
    expect(owner.getSnapshot().submissions).toHaveLength(1);
    expect(owner.getSnapshot().submissions[0]).toMatchObject({
      launchId: LAUNCH_ID,
      clientUserMessageId: MESSAGE_ID,
      acceptedAt: 100,
      targetSessionId: "side_session",
    });
  });

  test("publishes the submitted user row synchronously and yields to its canonical row", () => {
    const ids = [LAUNCH_ID, MESSAGE_ID];
    const owner = createOutgoingMessageOwner({
      createId: () => ids.shift() ?? "unexpected-id",
      now: () => 10,
    });
    let notifications = 0;
    owner.subscribe(() => {
      notifications += 1;
    });

    const handle = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      prompt: "Trace the launch.",
    });

    expect(handle).toEqual({
      launchId: LAUNCH_ID,
      clientUserMessageId: MESSAGE_ID,
      originProjectId: "project_1",
      originSessionId: "session_1",
      acceptedAt: 10,
    });
    expect(notifications).toBe(1);

    const provisional = owner.projectTurns(
      {
        projectId: "project_1",
        sessionId: "session_1",
        threadId: null,
      },
      [],
    );
    expect(provisional).toHaveLength(1);
    expect(provisional[0]?.items[0]?.markdownText).toBe("Trace the launch.");
    expect((provisional[0]?.items[0]?.rawItem as { clientId?: string } | undefined)?.clientId).toBe(
      MESSAGE_ID,
    );

    const canonical = canonicalTurn(MESSAGE_ID);
    const optimistic = { ...canonical, turnId: null };
    expect(hasDurableCanonicalOutgoingMessage([optimistic], MESSAGE_ID)).toBe(false);
    expect(
      owner.projectTurns(
        {
          projectId: "project_1",
          sessionId: "session_1",
          threadId: "thread_1",
        },
        [optimistic],
      ),
    ).toEqual([optimistic]);
    expect(hasDurableCanonicalOutgoingMessage([canonical], MESSAGE_ID)).toBe(true);
    const handedOff = owner.projectTurns(
      {
        projectId: "project_1",
        sessionId: "session_1",
        threadId: "thread_1",
      },
      [canonical],
    );
    expect(handedOff).toEqual([canonical]);
  });

  test("retargets one presentation without leaving a second row on its origin Session", () => {
    const ids = [LAUNCH_ID, MESSAGE_ID];
    const owner = createOutgoingMessageOwner({
      createId: () => ids.shift() ?? "unexpected-id",
      now: () => 10,
    });
    const handle = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      prompt: "Move once.",
    });

    owner.update(handle.launchId, {
      targetProjectId: "project_2",
      targetSessionId: "session_2",
      phase: "startingThread",
    });

    expect(
      owner.projectTurns({ projectId: "project_1", sessionId: "session_1", threadId: null }, []),
    ).toHaveLength(0);
    expect(
      owner.projectTurns({ projectId: "project_2", sessionId: "session_2", threadId: null }, []),
    ).toHaveLength(1);
  });

  test("keeps failed submissions recoverable and ignores stale progress", () => {
    const ids = [LAUNCH_ID, MESSAGE_ID];
    const owner = createOutgoingMessageOwner({
      createId: () => ids.shift() ?? "unexpected-id",
      now: () => 10,
    });
    const handle = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      prompt: "Keep the failure visible.",
    });
    owner.update(handle.launchId, { phase: "adoptingOwner", threadId: "thread_1" });
    const adoptingSnapshot = owner.getSnapshot();
    owner.update(handle.launchId, { phase: "startingThread" });
    expect(owner.getSnapshot()).toBe(adoptingSnapshot);

    owner.fail(handle.launchId, {
      stage: "adoptingOwner",
      message: "Owner adoption failed",
    });
    const failed = owner.projectTurns(
      { projectId: "project_1", sessionId: "session_1", threadId: "thread_1" },
      [],
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe("failed");
    expect(failed[0]?.errorMessage).toBe("Owner adoption failed");

    owner.update(handle.launchId, { phase: "startingTurn" });
    expect(owner.getSnapshot().submissions[0]?.phase).toBe("failed");
    owner.complete(handle.launchId);
    expect(owner.getSnapshot().submissions).toHaveLength(0);
  });

  test("gives an explicit retry new identities and ignores the superseded attempt", () => {
    const ids = [
      LAUNCH_ID,
      MESSAGE_ID,
      "01991e60-b800-7000-8000-000000000003",
      "01991e60-b800-7000-8000-000000000004",
    ];
    const owner = createOutgoingMessageOwner({
      createId: () => ids.shift() ?? "unexpected-id",
      now: () => 10,
    });
    const failed = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      prompt: "Retry me.",
    });
    owner.update(failed.launchId, {
      targetProjectId: "project_1",
      targetSessionId: "session_2",
    });
    owner.fail(failed.launchId, {
      stage: "startingThread",
      message: "Thread start failed",
    });

    const retry = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_2",
      prompt: "Retry me.",
    });
    owner.update(failed.launchId, { phase: "startingTurn", threadId: "stale-thread" });

    expect(retry.launchId).not.toBe(failed.launchId);
    expect(retry.clientUserMessageId).not.toBe(failed.clientUserMessageId);
    expect(owner.getSnapshot().submissions).toEqual([
      expect.objectContaining({
        launchId: retry.launchId,
        clientUserMessageId: retry.clientUserMessageId,
        phase: "accepted",
      }),
    ]);
  });

  test("dispose releases pending submissions and subscriptions", () => {
    const ids = [LAUNCH_ID, MESSAGE_ID, "new-launch", "new-message"];
    const owner = createOutgoingMessageOwner({
      createId: () => ids.shift() ?? "unexpected-id",
      now: () => 10,
    });
    let notifications = 0;
    owner.subscribe(() => {
      notifications += 1;
    });
    owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      prompt: "Dispose me.",
    });
    owner.dispose();
    owner.begin({
      originProjectId: "project_2",
      originSessionId: "session_2",
      prompt: "No stale subscriber.",
    });

    expect(notifications).toBe(1);
    expect(owner.getSnapshot().submissions).toHaveLength(1);
  });

  test("a message to an existing chat stands only in that chat until its own row appears", () => {
    let next = 0;
    const owner = createOutgoingMessageOwner({ createId: () => `id_${++next}`, now: () => 10 });
    const launch = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_new",
      prompt: "Start a chat.",
    });
    const sent = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      threadId: "thread_root",
      prompt: "Continue here.",
    });

    expect(owner.getSnapshot().submissions.map((entry) => entry.launchId)).toEqual([
      launch.launchId,
      sent.launchId,
    ]);
    const root = { projectId: "project_1", sessionId: "session_1", threadId: "thread_root" };
    const [presented] = owner.projectTurns(root, []);
    expect(presented?.items[0]).toMatchObject({
      markdownText: "Continue here.",
      deliveryStatus: "pending",
    });
    // A side chat of the same Session never shows its sibling's message.
    expect(owner.projectTurns({ ...root, threadId: "thread_side" }, [])).toEqual([]);
    // Its own row takes over, by the person's message identity.
    expect(owner.projectTurns(root, [canonicalTurn(sent.clientUserMessageId)])).toEqual([
      canonicalTurn(sent.clientUserMessageId),
    ]);

    const resent = owner.begin({
      originProjectId: "project_1",
      originSessionId: "session_1",
      threadId: "thread_root",
      prompt: "Replace the failed one.",
    });
    expect(owner.getSnapshot().submissions.map((entry) => entry.launchId)).toEqual([
      launch.launchId,
      resent.launchId,
    ]);
  });

  test("keeps a pending steer in the opening Turn through ID assignment and canonical handoff", () => {
    const owner = createOutgoingMessageOwner();
    const chat = { originProjectId: null, originSessionId: "session_1", threadId: "thread_1" };
    const target = { projectId: null, sessionId: "session_1", threadId: "thread_1" };
    const reply = owner.begin({ ...chat, prompt: "Start the reply." });
    const pending = owner.projectTurns(target, [])[0]!;
    owner.begin({ ...chat, followUp: "queue", prompt: "Then this." });
    const steer = owner.begin({
      ...chat,
      followUp: "steer",
      steerTarget: { turnId: null, clientUserMessageId: reply.clientUserMessageId },
      prompt: "And adjust.",
    });
    const followUps = selectOutgoingFollowUps(owner.getSnapshot(), target.threadId);
    const project = (
      turns: CodexConversationTurn[],
      openingTurn: CodexConversationTurn | null = pending,
    ) =>
      projectOutgoingFollowUps({ followUps, turns: readLegacyFollowUpTurns(turns), openingTurn });
    const items = project([]).steers.get(pending.entityKey!);
    expect(items).toEqual([
      expect.objectContaining({
        markdownText: "And adjust.",
        steeringStatus: "pending",
        rawItem: expect.objectContaining({ clientId: steer.clientUserMessageId }),
      }),
    ]);
    const bound = { ...pending, turnId: "run-1", entityKey: "runtime-run-1" };
    expect(project([bound]).steers.get(bound.entityKey)).toEqual(items);
    const nativePending = { ...bound, items: [...bound.items, ...items!] };
    expect(project([nativePending])).toMatchObject({ steers: new Map(), retire: [] });
    const confirmed = {
      ...bound,
      items: [...bound.items, { ...items![0]!, steeringStatus: "accepted" as const }],
    };
    expect(project([confirmed])).toMatchObject({
      steers: new Map(),
      retire: [steer.clientUserMessageId],
    });
    const replacement = canonicalTurn("unrelated-opening");
    expect(project([replacement], null)).toMatchObject({
      steers: new Map(),
      detached: [{ clientUserMessageId: steer.clientUserMessageId }],
    });
    owner.dispose();
  });

  test("shows an optimistic queue entry after 250 ms and skips entries that already settled", () => {
    vi.useFakeTimers();
    const owner = createOutgoingMessageOwner();
    try {
      const chat = { originProjectId: null, originSessionId: "session_1", threadId: "thread_1" };
      const fast = owner.begin({ ...chat, followUp: "queue", prompt: "Fast" });
      owner.begin({ ...chat, followUp: "queue", prompt: "Slow" });
      const read = () =>
        selectOutgoingFollowUps(owner.getSnapshot(), chat.threadId)
          .filter((message) => message.queueVisible)
          .map((message) => message.prompt);
      owner.retire(fast.clientUserMessageId);
      vi.advanceTimersByTime(249);
      expect(read()).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(read()).toEqual(["Slow"]);
    } finally {
      owner.dispose();
      vi.useRealTimers();
    }
  });

  test("delivers one chat's messages in the order sent, past a failed one", async () => {
    const owner = createOutgoingMessageOwner();
    const order: string[] = [];
    let failFirst!: (error: Error) => void;
    const first = owner.deliver(
      "thread_1",
      () =>
        new Promise<void>((_, reject) => {
          failFirst = reject;
        }),
    );
    const second = owner.deliver("thread_1", async () => {
      order.push("second");
      return "stopped";
    });
    const other = owner.deliver("thread_2", async () => {
      order.push("other chat");
    });

    await other;
    expect(order).toEqual(["other chat"]);
    order.push("first");
    failFirst(new Error("Couldn't reach the Agent"));
    await expect(first).rejects.toThrow("Couldn't reach the Agent");
    await expect(second).resolves.toBe("stopped");
    expect(order).toEqual(["other chat", "first", "second"]);
  });

  const keptOutbox = (overrides: Partial<OutgoingMessageOutbox> = {}) => {
    let settle!: Parameters<OutgoingMessageOutbox["subscribe"]>[0];
    const outbox = {
      keepsOrder: () => true,
      read: vi.fn(async () => []),
      subscribe: vi.fn((listener) => {
        settle = listener;
        return () => {};
      }),
      withdraw: vi.fn(async () => ({ withdrawn: true })),
      resend: vi.fn(async (): Promise<unknown> => ({ sequence: 1 })),
      discard: vi.fn(async () => {}),
      ...overrides,
    } satisfies OutgoingMessageOutbox;
    return { outbox, settle: (settlement: Parameters<typeof settle>[0]) => settle(settlement) };
  };
  const inChat = (prompt: string) => ({
    originProjectId: null,
    originSessionId: "session_1",
    threadId: "thread_1",
    prompt,
  });
  const recipient = { sessionId: "session_1", threadId: "thread_1" };

  test("a chat's next message goes once the one before it left the window", async () => {
    const { outbox } = keptOutbox();
    const owner = createOutgoingMessageOwner({ outbox });
    const submitted: string[] = [];
    let answerFirst!: () => void;
    const first = owner.send({ messageId: "first", threadId: "thread_1" }, (handOver) =>
      handOver(recipient, () => {
        submitted.push("first");
        return new Promise<void>((resolve) => {
          answerFirst = resolve;
        });
      }),
    );
    await owner.send({ messageId: "second", threadId: "thread_1" }, (handOver) =>
      handOver(recipient, async () => {
        submitted.push("second");
      }),
    );
    expect(submitted).toEqual(["first", "second"]);
    answerFirst();
    await first;
  });

  test("a message taken back never leaves the window, or ends where the chat holds it", async () => {
    let refuse!: (error: Error) => void;
    const { outbox } = keptOutbox({
      withdraw: vi.fn(async () => {
        refuse(new Error("Taken back"));
        return { withdrawn: true };
      }),
    });
    const owner = createOutgoingMessageOwner({ outbox });
    const submit = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    );

    const waiting = owner.begin(inChat("Still loading its images"));
    let loaded!: () => void;
    const loading = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    const unsent = owner.send(
      { messageId: waiting.clientUserMessageId, threadId: "thread_1" },
      async (handOver) => {
        await loading;
        await handOver(recipient, submit);
      },
    );
    await owner.withdraw(waiting.clientUserMessageId);
    await expect(unsent).rejects.toBeInstanceOf(OutgoingMessageWithdrawnError);
    loaded();
    await Promise.resolve();
    expect(submit).not.toHaveBeenCalled();
    expect(outbox.withdraw).not.toHaveBeenCalled();

    const kept = owner.begin(inChat("Already with Main"));
    const messageId = kept.clientUserMessageId;
    const sent = owner.send({ messageId, threadId: "thread_1" }, (handOver) =>
      handOver(recipient, submit),
    );
    sent.catch(() => {});
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await owner.withdraw(messageId);
    await expect(sent).rejects.toBeInstanceOf(OutgoingMessageWithdrawnError);
    expect(outbox.withdraw).toHaveBeenCalledWith({ ...recipient, messageId });
  });

  const kept = (
    messageId: string,
    overrides: Partial<AgentRuntimeOutgoingMessage> = {},
  ): AgentRuntimeOutgoingMessage => ({
    kind: "message",
    messageId,
    launchId: null,
    sessionId: "session_1",
    threadId: "thread_1",
    projectId: null,
    steer: null,
    acceptedAt: 10,
    text: messageId,
    images: [],
    files: [],
    pastedTexts: [],
    refusal: null,
    ...overrides,
  });

  test("shows messages kept from before the window opened until their chats answer", async () => {
    const { outbox, settle } = keptOutbox({
      read: async () => [
        kept("sent"),
        kept("behind"),
        kept("steered", { steer: { runId: "turn_1", openingMessageId: null } }),
        kept("queued", { kind: "queue" }),
        kept("refused", { refusal: "This chat is archived" }),
      ],
    });
    const owner = createOutgoingMessageOwner({ outbox });
    owner.subscribe(() => {});
    await vi.waitFor(() => expect(owner.getSnapshot().submissions).toHaveLength(5));
    const row = (messageId: string) =>
      owner.getSnapshot().submissions.find((entry) => entry.clientUserMessageId === messageId);
    expect(row("sent")).toMatchObject({
      withdrawal: "available",
      failure: null,
      followUp: null,
    });
    // The transcript shows one message on its way; those behind it stand in the queue.
    expect(row("behind")?.followUp).toBe("queue");
    expect(row("steered")).toMatchObject({ followUp: "steer", steerTarget: { turnId: "turn_1" } });
    expect(row("refused")?.failure?.message).toBe("This chat is archived");

    settle({ messageId: "sent", outcome: "delivered", threadId: "thread_1" });
    expect(row("sent")?.withdrawal).toBeUndefined();
    settle({ messageId: "queued", outcome: "refused", reason: "The queue is full" });
    expect(row("queued")?.failure?.message).toBe("The queue is full");

    owner.complete("refused");
    owner.complete("queued");
    expect(vi.mocked(outbox.discard).mock.calls).toEqual([["refused"], ["queued"]]);
  });

  test("shows a refusal that arrives while the window still reads the kept messages", async () => {
    let answer!: (messages: readonly AgentRuntimeOutgoingMessage[]) => void;
    const { outbox, settle } = keptOutbox({
      read: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const owner = createOutgoingMessageOwner({ outbox });
    owner.subscribe(() => {});
    settle({ messageId: "late", outcome: "refused", reason: "This chat is archived" });
    settle({ messageId: "gone", outcome: "delivered", threadId: "thread_1" });
    answer([kept("late"), kept("gone")]);
    await vi.waitFor(() =>
      expect(owner.getSnapshot().submissions).toEqual([
        expect.objectContaining({
          clientUserMessageId: "late",
          failure: expect.objectContaining({ message: "This chat is archived" }),
        }),
      ]),
    );
  });

  test("gives back the words of a kept message, or leaves them where they stood", async () => {
    const { outbox } = keptOutbox({ read: async () => [kept("first"), kept("second")] });
    const owner = createOutgoingMessageOwner({ outbox });
    owner.subscribe(() => {});
    await vi.waitFor(() => expect(owner.getSnapshot().submissions).toHaveLength(2));

    const returned: string[] = [];
    const stop = owner.onReturned((message) => {
      returned.push(message.prompt);
      return true;
    });
    await owner.withdraw("first");
    expect(returned).toEqual(["first"]);
    stop();
    // Its composer is closed or holds a newer draft.
    await owner.withdraw("second");
    expect(owner.getSnapshot().submissions).toEqual([
      expect.objectContaining({ clientUserMessageId: "second", phase: "failed", prompt: "second" }),
    ]);
  });

  describe("a message a Mod held", () => {
    const keepOut = { modId: "keep-out", name: "Keep Out" };
    const held = (messageId: string, by = keepOut) =>
      kept(messageId, {
        refusal: "It names a customer",
        held: { message: "It names a customer", heldBy: [by] },
      });
    const sendHeld = (overrides: Partial<OutgoingMessageOutbox> = {}) => {
      const messages: AgentRuntimeOutgoingMessage[] = [];
      const { outbox, settle } = keptOutbox({ read: async () => messages, ...overrides });
      const owner = createOutgoingMessageOwner({ outbox });
      const { clientUserMessageId: messageId, launchId } = owner.begin(inChat("Ask Acme"));
      messages.push(held(messageId));
      const sent = owner.send({ messageId, threadId: "thread_1" }, (handOver) =>
        handOver(recipient, () => Promise.reject(new Error("It names a customer"))),
      );
      sent.catch(() => {});
      const row = () =>
        owner.getSnapshot().submissions.find((entry) => entry.launchId === launchId);
      return { owner, outbox, settle, messages, messageId, launchId, sent, row };
    };

    test("waits for the person, and sent without the Mod it answers its own send", async () => {
      const resend = vi
        .fn(async (): Promise<unknown> => ({ sequence: 7 }))
        .mockRejectedValueOnce(new Error("Says too much"));
      const { owner, messages, messageId, sent, row } = sendHeld({ resend });
      await vi.waitFor(() => expect(row()?.failure?.held?.heldBy).toEqual([keepOut]));
      // The chat's next message does not wait for the decision.
      await owner.send({ messageId: "next", threadId: "thread_1" }, (handOver) =>
        handOver(recipient, async () => {}),
      );

      const second = { modId: "tone", name: "Tone" };
      messages.splice(0, 1, held(messageId, second));
      await owner.sendWithout(messageId, ["keep-out"]);
      expect(row()?.failure?.held?.heldBy).toEqual([second]);

      await owner.sendWithout(messageId, ["tone"]);
      expect(resend).toHaveBeenLastCalledWith({ messageId, withoutMods: ["tone"] });
      await expect(sent).resolves.toEqual({ sequence: 7 });
      expect(row()).toMatchObject({ phase: "startingTurn", failure: null });
    });

    test("ends its send when sending it again fails for another reason", async () => {
      const { owner, messages, messageId, sent, row } = sendHeld({
        resend: () => Promise.reject(new Error("This chat is archived")),
      });
      await vi.waitFor(() => expect(row()?.failure?.held).toBeDefined());
      messages.splice(0, 1, kept(messageId, { refusal: "This chat is archived" }));
      await owner.sendWithout(messageId, ["keep-out"]);
      await expect(sent).rejects.toThrow("This chat is archived");
      expect(row()?.failure).toEqual({ message: "This chat is archived", stage: "startingTurn" });
    });

    test("goes back to edit, whichever window sent it", async () => {
      const { owner, outbox, messageId, launchId, sent, row } = sendHeld();
      await vi.waitFor(() => expect(row()?.failure?.held).toBeDefined());
      await owner.withdraw(messageId);
      await expect(sent).rejects.toMatchObject({ outcome: "editing" });
      expect(outbox.withdraw).toHaveBeenCalledWith({ ...recipient, messageId });
      const returned: [string, boolean][] = [];
      owner.onReturned((message, merge) => {
        returned.push([message.prompt, merge]);
        return true;
      });
      expect(owner.returnToComposer(launchId)).toBe(true);
      expect(row()).toBeUndefined();
      expect(outbox.discard).not.toHaveBeenCalled();

      const reopened = createOutgoingMessageOwner({
        outbox: keptOutbox({ read: async () => [held("kept")] }).outbox,
      });
      reopened.subscribe(() => {});
      await vi.waitFor(() => expect(reopened.getSnapshot().submissions).toHaveLength(1));
      reopened.onReturned((message, merge) => {
        returned.push([message.prompt, merge]);
        return true;
      });
      await reopened.withdraw("kept");
      expect(returned).toEqual([
        ["Ask Acme", true],
        ["kept", true],
      ]);
    });

    test("is forgotten once the person sends something else", async () => {
      const { owner, outbox, messageId, sent, row } = sendHeld();
      await vi.waitFor(() => expect(row()?.failure?.held).toBeDefined());
      owner.begin(inChat("Ask a customer"));
      await expect(sent).rejects.toMatchObject({ outcome: "replaced" });
      expect(outbox.discard).toHaveBeenCalledWith(messageId);
    });

    test("another window shows it sent again", async () => {
      const { outbox, settle } = keptOutbox({ read: async () => [held("kept")] });
      const owner = createOutgoingMessageOwner({ outbox });
      owner.subscribe(() => {});
      await vi.waitFor(() => expect(owner.getSnapshot().submissions).toHaveLength(1));
      settle({ messageId: "kept", outcome: "delivered", threadId: "thread_1" });
      expect(owner.getSnapshot().submissions[0]).toMatchObject({
        phase: "startingTurn",
        failure: null,
      });
    });
  });
});
