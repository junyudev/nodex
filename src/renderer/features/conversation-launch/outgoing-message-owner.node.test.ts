import { describe, expect, test } from "vite-plus/test";

import type { CodexConversationTurn } from "../../lib/types";
import {
  createOutgoingMessageOwner,
  hasDurableCanonicalOutgoingMessage,
  selectOutgoingFollowUps,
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

  test("follow-ups wait beside the composer in order and leave once the chat holds them", () => {
    let next = 0;
    const owner = createOutgoingMessageOwner({ createId: () => `id_${++next}`, now: () => 10 });
    const begin = (prompt: string, followUp: "queue" | "steer") =>
      owner.begin({
        originProjectId: null,
        originSessionId: "session_1",
        threadId: "thread_1",
        followUp,
        prompt,
      });
    const reply = owner.begin({
      originProjectId: null,
      originSessionId: "session_1",
      threadId: "thread_1",
      prompt: "Start the reply.",
    });
    const queued = begin("Then this.", "queue");
    const steered = begin("And adjust.", "steer");

    const target = { projectId: null, sessionId: "session_1", threadId: "thread_1" };
    expect(owner.projectTurns(target, []).map((turn) => turn.items[0]?.markdownText)).toEqual([
      "Start the reply.",
    ]);
    expect(
      selectOutgoingFollowUps(owner.getSnapshot(), "thread_1").map((entry) => entry.prompt),
    ).toEqual(["Then this.", "And adjust."]);
    expect(selectOutgoingFollowUps(owner.getSnapshot(), "thread_2")).toEqual([]);

    owner.retire(queued.clientUserMessageId);
    expect(
      selectOutgoingFollowUps(owner.getSnapshot(), "thread_1").map((entry) => entry.launchId),
    ).toEqual([steered.launchId]);
    expect(owner.getSnapshot().submissions.some((entry) => entry.launchId === reply.launchId)).toBe(
      true,
    );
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
});
