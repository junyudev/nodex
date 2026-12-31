import { describe, expect, test, vi } from "vite-plus/test";
import type { ReaderGrant, ReaderServerFrame } from "@nodex/agent-runtime/reader-protocol";
import type { AgentEvent } from "@nodex/agent-runtime/contracts";
import type { AgentRuntimeSessionEvent } from "../../shared/agent-runtime-api";
import {
  AgentRuntimeReaderError,
  createAgentRuntimeReader,
  type AgentRuntimeReader,
  type ReaderSocket,
} from "./agent-runtime-reader";
import { createAgentRuntimeDirectReads } from "./agent-runtime-direct-reads";

interface SentFrame {
  readonly type: string;
  readonly id?: string;
  readonly method?: string;
  readonly input?: { readonly subscriptionId?: string; readonly threadId?: string };
  readonly token?: string;
  readonly class?: string;
}

/** A Runtime end of the socket: it welcomes a hello and lets the test answer the rest. */
class FakeSocket implements ReaderSocket {
  readonly sent: SentFrame[] = [];
  readonly #listeners = new Map<string, ((event: never) => void)[]>();
  closed = false;
  constructor(
    readonly url: string,
    readonly generation = "one",
  ) {
    queueMicrotask(() => this.#emit("open", undefined as never));
  }
  addEventListener(type: string, listener: (event: never) => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  #emit(type: string, event: unknown) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event as never);
  }
  send(data: string) {
    const frame = JSON.parse(data) as SentFrame;
    this.sent.push(frame);
    if (frame.type === "hello")
      queueMicrotask(() =>
        this.serve({ type: "welcome", runtimeId: "runtime", runtimeGeneration: this.generation }),
      );
  }
  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    this.#emit("close", { code });
  }
  serve(frame: ReaderServerFrame) {
    this.#emit("message", { data: JSON.stringify(frame) });
  }
  requests(method: string) {
    return this.sent.filter((frame) => frame.type === "request" && frame.method === method);
  }
  answer(method: string, output: unknown, index = 0) {
    this.serve({ type: "response", id: this.requests(method)[index]!.id!, success: true, output });
  }
}

const grantFor = (generation: string, token = `token-${generation}`): ReaderGrant => ({
  url: "ws://127.0.0.1:4321/reader",
  token,
  runtimeId: "runtime",
  runtimeGeneration: generation,
});

function readerWithSockets(grants: () => Promise<ReaderGrant | null>) {
  const sockets: FakeSocket[] = [];
  /** Each report of the reads someone waits for, as the Host hears it. */
  const waits: (readonly string[])[] = [];
  let generation = "one";
  const reader = createAgentRuntimeReader({
    waiting: (reads) => waits.push(reads),
    grant: async () => {
      const grant = await grants();
      if (grant) generation = grant.runtimeGeneration;
      return grant;
    },
    socket: (url) => {
      const socket = new FakeSocket(url, generation);
      sockets.push(socket);
      return socket;
    },
  });
  return { reader, sockets, waits };
}

const event = (sequence: number): AgentEvent =>
  ({
    sequence,
    commandId: null,
    event: { id: `event:${sequence}`, threadId: "thread", type: "thread.settled" },
  }) as unknown as AgentEvent;

describe("Agent Runtime reader", () => {
  test("presents its grant first, answers reads by request and routes each subscription", async () => {
    const { reader, sockets } = readerWithSockets(async () => grantFor("one"));
    const reading = reader.request(
      "thread.prompt-index",
      { threadId: "thread" },
      {
        background: true,
      },
    );
    await vi.waitFor(() => expect(sockets[0]?.requests("thread.prompt-index")).toHaveLength(1));
    const socket = sockets[0]!;
    expect(socket.sent[0]).toEqual({ type: "hello", token: "token-one" });
    expect(socket.requests("thread.prompt-index")[0]!.class).toBe("background");
    socket.answer("thread.prompt-index", { prompts: [], complete: true });
    await expect(reading).resolves.toEqual({ prompts: [], complete: true });

    const heard: unknown[] = [];
    const observing = reader.observe({ threadId: "thread", afterSequence: 4 }, (value) =>
      heard.push(value),
    );
    await vi.waitFor(() => expect(socket.requests("events.observe")).toHaveLength(1));
    const subscriptionId = socket.requests("events.observe")[0]!.id!;
    // A notification may arrive before the subscription is acknowledged.
    socket.serve({
      type: "notification",
      notification: { type: "event", subscriptionId, event: event(5) },
    });
    socket.answer("events.observe", { subscribed: true, subscriptionId, afterSequence: 4 });
    const release = await observing;
    socket.serve({
      type: "notification",
      notification: { type: "event", subscriptionId: "someone-else", event: event(6) },
    });
    expect(heard).toEqual([{ type: "event", subscriptionId, event: event(5) }]);
    release();
    expect(socket.requests("events.unobserve")[0]!.input).toEqual({ subscriptionId });
  });

  test("a different Runtime cannot accept a pending chat read, even on the granted port", async () => {
    const reader = createAgentRuntimeReader({
      grant: async () => grantFor("one"),
      waiting: () => {},
      socket: (url) => new FakeSocket(url, "other"),
    });
    await expect(reader.request("thread.snapshot", { threadId: "thread" })).rejects.toMatchObject({
      retryable: true,
    });
  });

  test("closing during grant issuance prevents that grant from opening a socket", async () => {
    let issue!: (value: ReaderGrant) => void;
    const grant = new Promise<ReaderGrant>((resolve) => {
      issue = resolve;
    });
    const { reader, sockets } = readerWithSockets(() => grant);
    const pending = reader.request("thread.snapshot", { threadId: "thread" });
    reader.close();
    issue(grantFor("one"));
    await expect(pending).rejects.toMatchObject({ retryable: true });
    expect(sockets).toHaveLength(0);
  });

  test("a lost connection fails its reads as retryable, closes each observer once, and reconnects", async () => {
    let generation = "one";
    const grants = vi.fn(async () => grantFor(generation));
    const { reader, sockets } = readerWithSockets(grants);
    const heard: unknown[] = [];
    const observing = reader.observe({ threadId: "thread" }, (value) => heard.push(value));
    await vi.waitFor(() => expect(sockets[0]?.requests("events.observe")).toHaveLength(1));
    const first = sockets[0]!;
    first.answer("events.observe", {
      subscribed: true,
      subscriptionId: first.requests("events.observe")[0]!.id,
      afterSequence: 0,
    });
    await observing;
    const pending = reader.request("thread.snapshot", { threadId: "thread" });
    await vi.waitFor(() => expect(first.requests("thread.snapshot")).toHaveLength(1));
    first.close(1006);
    await expect(pending).rejects.toMatchObject({ reason: "closed", retryable: true });
    expect(heard).toEqual([{ type: "closed" }]);

    generation = "two";
    const next = reader.request("thread.prompt-index", { threadId: "thread" });
    await vi.waitFor(() => expect(sockets[1]?.requests("thread.prompt-index")).toHaveLength(1));
    expect(sockets[1]!.sent[0]).toEqual({ type: "hello", token: "token-two" });
    sockets[1]!.answer("thread.prompt-index", { prompts: [], complete: true });
    await expect(next).resolves.toEqual({ prompts: [], complete: true });
    expect(grants).toHaveBeenCalledTimes(2);
  });

  test("a new Runtime process ends the connection, and a window without a grant waits to ask again", async () => {
    let granted: ReaderGrant | null = null;
    const grants = vi.fn(async () => granted);
    const { reader, sockets } = readerWithSockets(grants);
    await expect(reader.request("thread.queue", { threadId: "thread" })).rejects.toMatchObject({
      reason: "unavailable",
      retryable: true,
    });
    await expect(reader.request("thread.queue", { threadId: "thread" })).rejects.toMatchObject({
      reason: "unavailable",
    });
    expect(grants).toHaveBeenCalledOnce();

    granted = grantFor("one");
    reader.follow("one");
    const reading = reader.request("thread.queue", { threadId: "thread" });
    await vi.waitFor(() => expect(sockets[0]?.requests("thread.queue")).toHaveLength(1));
    sockets[0]!.answer("thread.queue", { entries: [] });
    await reading;
    reader.follow("one");
    expect(sockets[0]!.closed).toBe(false);
    reader.follow("two");
    expect(sockets[0]!.closed).toBe(true);
  });
});

test("a connection with nothing to read or observe lets the Runtime go idle", async () => {
  vi.useFakeTimers();
  try {
    const { reader, sockets } = readerWithSockets(async () => grantFor("one"));
    const reading = reader.request("thread.queue", { threadId: "thread" });
    await vi.waitFor(() => expect(sockets[0]?.requests("thread.queue")).toHaveLength(1));
    sockets[0]!.answer("thread.queue", { entries: [] });
    await reading;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sockets[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets[0]!.closed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("tells the Host which reads someone waits for, for as long as they do", async () => {
  vi.useFakeTimers();
  try {
    const { reader, sockets, waits } = readerWithSockets(async () => grantFor("one"));
    const quick = reader.request("thread.queue", { threadId: "thread" });
    await vi.waitFor(() => expect(sockets[0]?.requests("thread.queue")).toHaveLength(1));
    const socket = sockets[0]!;
    socket.answer("thread.queue", { entries: [] });
    await quick;

    const ends: Promise<unknown>[] = [
      reader.request("thread.snapshot", { threadId: "thread" }),
      reader.request("thread.queue", { threadId: "other" }, { background: true }),
    ];
    await vi.advanceTimersByTimeAsync(500);
    ends.push(reader.observe({ threadId: "thread" }, () => {}));
    const settled = Promise.allSettled(ends);
    await vi.advanceTimersByTimeAsync(5_000);
    const snapshot = socket.requests("thread.snapshot")[0]!.id;
    const observe = socket.requests("events.observe")[0]!.id;
    expect(waits).toEqual([[snapshot], [snapshot, observe]]);

    // An answer leaves the others waiting as before; a lost connection leaves nobody waiting.
    socket.answer("thread.snapshot", {});
    await ends[0];
    await vi.advanceTimersByTimeAsync(0);
    expect(waits.slice(2)).toEqual([[observe]]);
    socket.close(1006);
    await settled;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(waits.slice(3)).toEqual([[]]);
  } finally {
    vi.useRealTimers();
  }
});

describe("Agent Runtime direct reads", () => {
  const target = { sessionId: "session", threadId: "thread" };
  const snapshot = (threadId: string, deletedAt: string | null = null) => ({
    kind: "snapshot",
    snapshotSequence: 3,
    projection: { thread: { id: threadId, deletedAt, lineage: { rootThreadId: "thread" } } },
  });
  function reads(reader: Partial<AgentRuntimeReader>, rootThreadId: string | null = "thread") {
    return createAgentRuntimeDirectReads({
      reader: () => reader as AgentRuntimeReader,
      bindingOf: () => (rootThreadId ? { rootThreadId, projectId: "project" } : null),
    });
  }

  test("a chat the Runtime cannot serve as it is reads and observes through the Host from then on", async () => {
    const request = vi.fn(async () => snapshot("thread", "2026-12-15T00:00:00.000Z"));
    const observe = vi.fn(async () => () => {});
    const direct = reads({ request: request as never, observe });
    await expect(direct.read(target, false)).resolves.toBeNull();
    await expect(direct.subscribe(target, () => {})).resolves.toBeNull();
    await expect(direct.read(target, false)).resolves.toBeNull();
    expect(request).toHaveBeenCalledOnce();
    expect(observe).not.toHaveBeenCalled();
  });

  test("a new chat asked for before its Thread exists is read directly once it does", async () => {
    const observe = vi.fn(async () => () => {});
    const refusal = (reason: "missing" | "refused") => {
      const request = vi
        .fn(async () => snapshot("thread"))
        .mockRejectedValueOnce(
          new AgentRuntimeReaderError("No such Thread", reason, false) as never,
        );
      return reads({ request: request as never, observe });
    };
    const early = refusal("missing");
    await expect(early.read(target, true)).resolves.toBeNull();
    await expect(early.read(target, true)).resolves.not.toBeNull();
    await expect(early.subscribe(target, () => {})).resolves.not.toBeNull();
    const refused = refusal("refused");
    await expect(refused.read(target, true)).resolves.toBeNull();
    await expect(refused.read(target, true)).resolves.toBeNull();
    await expect(refused.subscribe(target, () => {})).resolves.toBeNull();
    expect(observe).toHaveBeenCalledOnce();
  });

  test("a read composes the chat as the Host would, and an unknown Project asks the Host", async () => {
    const request = vi.fn(async () => snapshot("thread"));
    const direct = reads({ request: request as never });
    await expect(direct.read(target, true)).resolves.toMatchObject({
      sessionId: "session",
      projectId: "project",
      threadId: "thread",
      snapshot: { snapshotSequence: 3 },
    });
    expect(request).toHaveBeenCalledWith(
      "thread.snapshot",
      { threadId: "thread" },
      {
        background: true,
      },
    );
    const unknown = reads({ request: request as never }, null);
    await expect(unknown.read(target, false)).resolves.toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });

  test("a Thread outside the Session's root goes back to the Host for repair", async () => {
    const request = vi.fn(async () => snapshot("thread"));
    const direct = reads({ request: request as never }, "another-root");
    await expect(direct.read(target, false)).resolves.toBeNull();
    await expect(direct.subscribe(target, () => {})).resolves.toBeNull();
  });

  test("observation maps the Runtime's notifications and ends with exactly one reset", async () => {
    let deliver!: (value: Parameters<Parameters<AgentRuntimeReader["observe"]>[1]>[0]) => void;
    const direct = reads({
      observe: async (_input, listener) => {
        deliver = listener;
        return () => {};
      },
    });
    const heard: AgentRuntimeSessionEvent[] = [];
    await direct.subscribe({ ...target, afterSequence: 2, delivery: "transcript" }, (value) =>
      heard.push(value),
    );
    deliver({ type: "event", subscriptionId: "s", event: event(3) });
    deliver({ type: "event.error", subscriptionId: "s", message: "pruned" });
    deliver({ type: "closed" });
    expect(heard).toEqual([
      { type: "event", ...target, event: event(3) },
      { type: "reset-required", ...target, reason: "stream-failed" },
    ]);
  });
});
