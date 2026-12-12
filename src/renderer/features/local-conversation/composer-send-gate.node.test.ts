import { describe, expect, test, vi } from "vite-plus/test";
import { chatConnectionSendGate, startedChatSendGate } from "./composer-send-gate";
import type { ComposerSendGate } from "./thread-stage-types";

const gate = (input: Partial<Parameters<typeof chatConnectionSendGate>[0]>) =>
  chatConnectionSendGate({
    resumeState: "resumed",
    attachmentState: { status: "attached" },
    reconnectingLong: false,
    failureShownInTranscript: false,
    retry: async () => {},
    ...input,
  });

describe("chatConnectionSendGate", () => {
  test("lets a connected chat send", () => {
    expect(gate({})).toBeNull();
    expect(gate({ resumeState: null, attachmentState: { status: "idle" } })).toBeNull();
  });

  test("lets a message wait quietly while a chat reconnects, then says so", () => {
    for (const reconnecting of [
      { resumeState: "needs_resume" as const, attachmentState: { status: "idle" as const } },
      { resumeState: "resuming" as const, attachmentState: { status: "attaching" as const } },
      { resumeState: "resumed" as const, attachmentState: { status: "attaching" as const } },
    ]) {
      expect(gate(reconnecting)).toMatchObject({ notice: null, waits: true });
      expect(gate({ ...reconnecting, reconnectingLong: true })?.notice).toMatchObject({
        tone: "warning",
        title: "Reconnecting to this chat…",
      });
    }
  });

  test("says a slow reconnect on a busy computer is progress, not trouble", () => {
    const reconnecting = { resumeState: "resuming" as const, executionBusy: true };
    expect(gate(reconnecting)).toMatchObject({ notice: null });
    expect(gate({ ...reconnecting, reconnectingLong: true })?.notice).toMatchObject({
      tone: "progress",
      title: "Reconnecting to this chat…",
      detail: "Your computer is busy. This chat opens when Nodex catches up.",
    });
  });

  test("explains a failed connection and retries it", async () => {
    const retry = vi.fn(async () => {});
    const failed = gate({
      resumeState: "needs_resume",
      attachmentState: { status: "failed", message: "socket closed" },
      retry,
    });
    // A failed connection refuses a message instead of letting it wait.
    expect(failed?.waits).toBeUndefined();
    expect(failed?.notice).toMatchObject({
      tone: "danger",
      title: "Couldn’t connect to this chat",
      detail: "socket closed",
    });
    await failed?.notice?.actions?.[0]?.run();
    expect(retry).toHaveBeenCalledOnce();
  });

  test("leaves the failure to an empty transcript that already shows it", () => {
    const failed = gate({
      attachmentState: { status: "failed", message: "socket closed" },
      failureShownInTranscript: true,
    });
    expect(failed).toMatchObject({ notice: null });
  });

  test("names a chat that another app is writing to", () => {
    const conflict = gate({
      attachmentState: { status: "failed", message: "Thread already has an active writer" },
      failureShownInTranscript: true,
    });
    expect(conflict?.notice).toMatchObject({
      tone: "warning",
      title: "This chat is open in another app",
    });
    expect(conflict?.notice?.actions?.map((action) => action.label)).toEqual(["Retry"]);
  });
});

describe("startedChatSendGate", () => {
  const installing: ComposerSendGate = {
    unsentReason: "Installing Codex… 76%",
    notice: { key: "agent:codex", tone: "progress", title: "Installing Codex… 76%" },
  };
  const worktree: ComposerSendGate = { unsentReason: "Worktree cleaned up", notice: null };

  test("names the chat's Agent install instead of a reconnect it outlasts", () => {
    const reconnecting = gate({ resumeState: "resuming", reconnectingLong: true });
    expect(
      startedChatSendGate({ worktree: null, connection: reconnecting, agent: installing }),
    ).toBe(installing);
    expect(startedChatSendGate({ worktree: null, connection: reconnecting, agent: null })).toBe(
      reconnecting,
    );
    expect(startedChatSendGate({ worktree: null, connection: null, agent: installing })).toBe(
      installing,
    );
  });

  test("keeps a failed connection and the worktree ahead of the Agent", () => {
    const failed = gate({ attachmentState: { status: "failed", message: "socket closed" } });
    expect(startedChatSendGate({ worktree: null, connection: failed, agent: installing })).toBe(
      failed,
    );
    expect(startedChatSendGate({ worktree, connection: failed, agent: installing })).toBe(worktree);
  });
});
