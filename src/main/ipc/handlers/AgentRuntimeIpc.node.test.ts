import { describe } from "vite-plus/test";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { assert, it } from "@effect/vitest";
import type { IpcMainInvokeEvent } from "electron";
import type { AgentRuntimeSessionEvent } from "../../../shared/agent-runtime-api";
import type { ReaderGrant } from "@nodex/agent-runtime/reader-protocol";
import type {
  AgentEvent,
  AgentRuntimeNotification,
  AgentAcpFailure,
} from "@nodex/agent-runtime/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { AgentMessageOutbox } from "../../agent-runtime/AgentMessageOutbox";
import { AgentRuntimeApplication } from "../../agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSupervisor } from "../../agent-runtime/AgentRuntimeSupervisor";
import * as SessionActivity from "../../agent-runtime/AgentRuntimeSessionActivity";
import { AgentRuntimeSessionActivity } from "../../agent-runtime/AgentRuntimeSessionActivity";
import { testLayer } from "../../app/MainConfig";
import { layer as callbacks, ScopedCallbackRuntime } from "../../app/ScopedCallbackRuntime";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { toElectronIpcRendererError } from "../../platform/electron/electron-ipc-error";
import { makeTestElectronIpc } from "../../platform/electron/ElectronIpc.test-support";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";
import { SystemPrompts } from "../../system-prompts/SystemPrompts";
import { live } from "./AgentRuntimeIpc";
import { AcpAgents } from "../../acp-agents/AcpAgents";
import { live as acpIpc } from "./AcpAgentsIpc";
import { live as accountIpc } from "./AgentAccountsIpc";
import { AgentAccounts } from "../../agent-accounts/AgentAccounts";
import { isSpaceIpcChannel } from "../../../shared/space-ipc-policy";
import { AgentRuntimeProcessError } from "../../platform/node/AgentRuntimeProcess";

describe("AgentRuntimeIpc", () => {
  type Handler = (event: IpcMainInvokeEvent, input: unknown) => Effect.Effect<unknown, unknown>;
  const engineEvent = {
    sequence: 9,
    commandId: null,
    event: { type: "thread.updated", payload: {} },
  } as unknown as AgentEvent;

  const setup = Effect.gen(function* () {
    const handlers = new Map<string, Handler>();
    const bus = yield* PubSub.sliding<{ delivery: number; notification: AgentRuntimeNotification }>(
      256,
    );
    const terminated = yield* Deferred.make<never>();
    const received = yield* PubSub.unbounded<{
      sender: number;
      message: AgentRuntimeSessionEvent;
    }>();
    const releases = yield* PubSub.unbounded<string>();
    const calls: unknown[] = [];
    const callbackContext = yield* Layer.build(callbacks);
    const callbackRuntime = Context.get(callbackContext, ScopedCallbackRuntime);
    let backendId = 0;
    let delivery = 0;
    const readerWindow = {
      generation: "initial" as string | null,
      acknowledge: Effect.void as Effect.Effect<void>,
    };
    const readerCalls = yield* PubSub.unbounded<{ method: string; input: unknown }>();
    /** What each window waits for, as the current process hears it. */
    const windowReads = new Map<number, readonly string[]>();
    const connection = {
      identity: { runtimeId: "engine", runtimeGeneration: "first" },
      notifications: Stream.fromPubSub(bus),
      subscribeNotifications: PubSub.subscribe(bus).pipe(Effect.map(Stream.fromSubscription)),
      liveness: Stream.make("ready" as const),
      watchReads: (windowId: number, reads: readonly string[]) =>
        Effect.sync(() => {
          if (reads.length === 0) windowReads.delete(windowId);
          else windowReads.set(windowId, reads);
        }),
      subscribeExecutionNotifications: PubSub.subscribe(bus).pipe(
        Effect.map(Stream.fromSubscription),
      ),
      terminated: Deferred.await(terminated),
      request: (method: string, input: { subscriptionId?: string }) =>
        Effect.gen(function* () {
          if (method === "readers.grant" || method === "readers.revoke") {
            yield* PubSub.publish(readerCalls, { method, input });
            if (method === "readers.grant") yield* readerWindow.acknowledge;
            return method === "readers.grant"
              ? { url: "ws://127.0.0.1:4100/reader" }
              : { revoked: true };
          }
          if (method === "events.unobserve") {
            yield* PubSub.publish(releases, input.subscriptionId!);
            return { unsubscribed: true };
          }
          const subscriptionId = `backend:${++backendId}`;
          // This replay deliberately arrives before the observe acknowledgement.
          yield* PubSub.publish(bus, {
            delivery: ++delivery,
            notification: { type: "event", subscriptionId, event: engineEvent },
          });
          return { subscribed: true, subscriptionId, afterSequence: 0 };
        }),
    };
    let current = connection;
    // A later generation is a new process: the same requests, a new identity.
    const nextGeneration = () => {
      current = { ...connection, identity: { runtimeId: "engine", runtimeGeneration: "second" } };
    };
    const application = {
      predictionChanges: Stream.never,
      catalogInvalidations: Stream.never,
      attachment: ({ attachmentId }: { attachmentId: string }) =>
        Effect.succeed({
          path: `/runtime/${attachmentId}.png`,
          attachment: {
            type: "image",
            id: attachmentId,
            name: `${attachmentId}.jpg`,
            mimeType: "image/png",
            sizeBytes: 12,
            width: 20,
            height: 10,
            original: {
              kind: "file",
              path: "/pictures/photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 50,
            },
          },
          ...(attachmentId === "photo" ? { originalPath: "/pictures/photo.jpg" } : {}),
        }),
      deleteSideChat: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { deleted: true };
        }),
      rewriteMessage: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { sequence: 17 };
        }),
      stopBackground: (input: { taskIds: readonly string[] }) =>
        Effect.sync(() => {
          calls.push(input);
          return { stopping: input.taskIds };
        }),
      backgroundOutput: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { text: "Output", truncated: false, totalBytes: 6 };
        }),
      cancelTask: (input: { taskId: string }) =>
        Effect.sync(() => {
          calls.push(input);
          return { taskId: input.taskId, status: "cancelled" };
        }),
      launch: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return {};
        }),
      respond: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { sequence: 1 };
        }),
      readQueuePage: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { snapshotSequence: 1, entries: [], nextCursor: null, nextRunId: null };
        }),
      readQueuedPreview: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { threadId: "child", runId: "queued", messageId: "message", text: "Preview" };
        }),
      resolveTarget: (input: { sessionId: string; threadId?: string }) =>
        Effect.succeed({
          sessionId: input.sessionId,
          threadId: input.threadId ?? "thread",
          runtimeId: "engine",
        }),
    } as unknown as AgentRuntimeApplication["Service"];
    yield* Layer.build(
      live.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(AgentRuntimeApplication, application),
            Layer.succeed(AgentMessageOutbox, {
              releaseFiles: () => Effect.void,
              ...application,
              settlements: Stream.never,
            } as unknown as AgentMessageOutbox["Service"]),
            Layer.succeed(AgentRuntimeSupervisor, {
              get: () => Effect.sync(() => current),
              restart: (generation: string) =>
                Effect.sync(() => {
                  calls.push(`restart:${generation}`);
                }),
            } as never),
            Layer.succeed(AgentRuntimeSessionActivity, SessionActivity.inactive),
            Layer.succeed(
              ElectronIpc,
              makeTestElectronIpc({
                handle: (channel, handler) =>
                  Effect.sync(() => {
                    handlers.set(channel, handler as Handler);
                  }),
                on: () => Effect.void,
              }),
            ),
            Layer.succeed(WindowRuntime, {
              has: (id: number) => id === 1 || id === 2,
              resolveRendererGeneration: () => readerWindow.generation,
              all: () => [],
            } as never),
            testLayer(),
            Layer.succeed(SystemPrompts, {} as never),
            Layer.succeed(ScopedCallbackRuntime, callbackRuntime),
          ),
        ),
      ),
    );
    const event = (id: number) => {
      const frame = { url: "app://-/index.html" };
      const sender = Object.assign(new EventEmitter(), {
        id,
        mainFrame: frame,
        getType: () => "window",
        isDestroyed: () => false,
        send: (_channel: string, message: AgentRuntimeSessionEvent) => {
          callbackRuntime.fork(PubSub.publish(received, { sender: id, message }));
        },
      });
      return { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
    };
    const send = (notification: AgentRuntimeNotification, gap = false) =>
      PubSub.publish(bus, { delivery: (delivery += gap ? 2 : 1), notification });
    return {
      handlers,
      received,
      releases,
      calls,
      event,
      send,
      backend: () => backendId,
      readerCalls,
      readerWindow,
      windowReads,
      nextGeneration,
    };
  });

  it.effect(
    "grants a window one reader per document and generation, and revokes it when the document ends",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const calls = yield* PubSub.subscribe(fixture.readerCalls);
        const grant = (event: IpcMainInvokeEvent) =>
          fixture.handlers.get("agent-runtime:reader:grant")!(event, undefined) as Effect.Effect<
            ReaderGrant,
            unknown
          >;
        const window = fixture.event(1);
        const first = yield* grant(window);
        assert.deepEqual(first, {
          url: "ws://127.0.0.1:4100/reader",
          token: first.token,
          runtimeId: "engine",
          runtimeGeneration: "first",
        });
        assert.match(first.token, /^[\w-]{43}$/u);
        // The Runtime learns only the token's hash, bound to the window's exact origin.
        const registered = yield* PubSub.take(calls);
        assert.deepEqual(registered, {
          method: "readers.grant",
          input: {
            grantId: (registered.input as { grantId: string }).grantId,
            tokenHash: createHash("sha256").update(first.token).digest("hex"),
            origin: "app://-",
          },
        });
        assert.deepEqual(yield* grant(window), first);
        const sender = window.sender as unknown as EventEmitter;
        sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
        sender.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
        assert.deepEqual(yield* grant(window), first);

        // Switching Space or reloading replaces the document, and with it the grant.
        sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
        assert.deepEqual(yield* PubSub.take(calls), {
          method: "readers.revoke",
          input: { grantId: (registered.input as { grantId: string }).grantId },
        });
        fixture.readerWindow.generation = null;
        yield* grant(window).pipe(Effect.flip);
        fixture.readerWindow.generation = "replaced";
        const replaced = yield* grant(window);
        assert.notEqual(replaced.token, first.token);
        assert.equal((yield* PubSub.take(calls)).method, "readers.grant");

        fixture.nextGeneration();
        const renewed = yield* grant(window);
        assert.equal(renewed.runtimeGeneration, "second");
        assert.notEqual(renewed.token, replaced.token);
        assert.deepEqual(
          [(yield* PubSub.take(calls)).method, (yield* PubSub.take(calls)).method],
          ["readers.revoke", "readers.grant"],
        );

        sender.emit("destroyed");
        assert.equal((yield* PubSub.take(calls)).method, "readers.revoke");
        yield* grant({
          ...fixture.event(2),
          senderFrame: { url: "https://example.com" },
        } as unknown as IpcMainInvokeEvent).pipe(Effect.flip);
      }).pipe(Effect.scoped),
  );

  it.effect("judges the Runtime by the reads a window waits for until its document ends", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const calls = yield* PubSub.subscribe(fixture.readerCalls);
      const window = fixture.event(1);
      const waiting = fixture.handlers.get("agent-runtime:reader:waiting")!;
      // Without a grant the window has no connection of its own to wait on.
      yield* waiting(window, { reads: ["early"] });
      assert.equal(fixture.windowReads.size, 0);

      yield* fixture.handlers.get("agent-runtime:reader:grant")!(window, undefined);
      yield* waiting(window, { reads: ["snapshot", "history"] });
      yield* waiting(window, { reads: ["history"] });
      assert.deepEqual([...fixture.windowReads], [[1, ["history"]]]);
      assert.equal((yield* PubSub.take(calls)).method, "readers.grant");

      // The document that waited is gone, so nobody is told that its reads never came.
      window.sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
      assert.equal((yield* PubSub.take(calls)).method, "readers.revoke");
      assert.equal(fixture.windowReads.size, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("retires an unacknowledged grant when closing its window interrupts the query", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const calls = yield* PubSub.subscribe(fixture.readerCalls);
      const ack = yield* Deferred.make<void>();
      fixture.readerWindow.acknowledge = Deferred.await(ack);
      const window = fixture.event(1);
      const query = yield* fixture.handlers.get("agent-runtime:reader:grant")!(
        window,
        undefined,
      ).pipe(Effect.forkChild);
      const issued = yield* PubSub.take(calls);
      window.sender.emit("destroyed");
      yield* Fiber.interrupt(query);
      yield* Deferred.succeed(ack, undefined);
      assert.deepEqual(yield* PubSub.take(calls), {
        method: "readers.revoke",
        input: { grantId: (issued.input as { grantId: string }).grantId },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("selects the owned attachment file for the requested display variant", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const handler = fixture.handlers.get("agent-runtime:session:attachment")!;
      const target = { sessionId: "session", itemId: "item", attachmentId: "photo" };
      const event = fixture.event(1);
      const path = (input: unknown) =>
        handler(event, input).pipe(Effect.map((resource) => (resource as { path: string }).path));
      assert.equal(yield* path(target), "/runtime/photo.png");
      assert.equal(yield* path({ ...target, variant: "copy" }), "/runtime/photo.png");
      assert.equal(yield* path({ ...target, variant: "original" }), "/pictures/photo.jpg");
      assert.equal(
        yield* path({
          ...target,
          attachmentId: "removed",
          variant: "original",
        }),
        "/runtime/removed.png",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("deletes a side chat only through a trusted, validated Runtime command", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const handler = fixture.handlers.get("agent-runtime:session:delete-side-chat")!;
      const input = { sessionId: "side", requestId: "delete" };
      const trusted = fixture.event(1);
      assert.deepEqual(yield* handler(trusted, input), { deleted: true });
      const foreign = {
        ...trusted,
        senderFrame: { url: "https://example.com" },
      } as unknown as IpcMainInvokeEvent;
      yield* handler(foreign, input).pipe(Effect.flip);
      for (const malformed of [
        { ...input, sessionId: "" },
        { ...input, requestId: " " },
        { sessionId: "side" },
        { ...input, threadId: "ordinary" },
      ])
        yield* handler(trusted, malformed).pipe(Effect.flip);
      assert.deepEqual(fixture.calls, [input]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "admits background and delegated task operations through strict trusted boundaries",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const target = { sessionId: "session", threadId: "child" };
        const stop = { ...target, requestId: "stop:all", taskIds: ["background", "another"] };
        const stopOne = { ...stop, taskIds: ["background"] };
        const output = { ...target, taskId: "background" };
        const cancel = { ...target, requestId: "cancel:one", taskId: "delegate" };
        const event = fixture.event(1);
        assert.deepEqual(
          yield* fixture.handlers.get("agent-runtime:session:stop-background")!(event, stop),
          { stopping: ["background", "another"] },
        );
        assert.deepEqual(
          yield* fixture.handlers.get("agent-runtime:session:stop-background")!(event, stopOne),
          { stopping: ["background"] },
        );
        assert.deepEqual(
          yield* fixture.handlers.get("agent-runtime:session:background-output")!(event, output),
          { text: "Output", truncated: false, totalBytes: 6 },
        );
        assert.deepEqual(
          yield* fixture.handlers.get("agent-runtime:session:cancel-task")!(event, cancel),
          { taskId: "delegate", status: "cancelled" },
        );
        const stopHandler = fixture.handlers.get("agent-runtime:session:stop-background")!;
        for (const taskIds of [
          undefined,
          [],
          ["same", "same"],
          [" task"],
          ["a".repeat(513)],
          Array.from({ length: 26 }, (_, i) => `task:${i}`),
        ])
          yield* stopHandler(event, { ...stop, taskIds }).pipe(Effect.flip);
        yield* stopHandler(event, { ...target, requestId: "legacy", taskId: "background" }).pipe(
          Effect.flip,
        );
        const foreign = {
          ...event,
          senderFrame: { url: "https://example.com" },
        } as IpcMainInvokeEvent;
        for (const [channel, input] of [
          ["agent-runtime:session:stop-background", stopOne],
          ["agent-runtime:session:background-output", output],
          ["agent-runtime:session:cancel-task", cancel],
        ] as const) {
          const handler = fixture.handlers.get(channel)!;
          yield* handler(foreign, input).pipe(Effect.flip);
          for (const malformed of [
            { ...input, sessionId: "" },
            { ...input, threadId: " child" },
            { ...input, taskId: "" },
            { ...input, taskId: "a".repeat(513) },
            // Stops and cancels name their Run; output reads take no Run at all.
            channel === "agent-runtime:session:background-output"
              ? { ...input, runId: "unrelated" }
              : { ...input, runId: " run" },
          ])
            yield* handler(event, malformed).pipe(Effect.flip);
          if (channel === "agent-runtime:session:background-output") {
            yield* handler(event, target).pipe(Effect.flip);
            continue;
          }
          yield* handler(event, { ...input, requestId: " " }).pipe(Effect.flip);
          yield* handler(event, { ...target, taskId: "task" }).pipe(Effect.flip);
          if (channel === "agent-runtime:session:cancel-task")
            yield* handler(event, stop).pipe(Effect.flip);
        }
        const maximum = { ...stop, taskIds: Array.from({ length: 25 }, (_, i) => `task:${i}`) };
        assert.deepEqual(yield* stopHandler(event, maximum), { stopping: maximum.taskIds });
        assert.deepEqual(fixture.calls, [stop, stopOne, output, cancel, maximum]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects untrusted renderer origins and malformed launch identity before application dispatch",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const launch = fixture.handlers.get("agent-runtime:session:launch")!;
        const input = {
          launchId: "launch",
          acceptedAt: 1,
          sessionId: "session",
          projectId: "project",
          title: "Task",
          modelSelection: { instanceId: "codex", model: "gpt-6" },
          interactionMode: "default",
          message: { messageId: "message", text: "Do it" },
        };
        const trusted = fixture.event(1);
        yield* launch(trusted, input);
        const foreign = {
          ...trusted,
          senderFrame: { url: "https://example.com" },
        } as unknown as IpcMainInvokeEvent;
        assert.equal((yield* launch(foreign, input).pipe(Effect.result))._tag, "Failure");
        assert.equal(
          (yield* launch(trusted, { ...input, launchId: " " }).pipe(Effect.result))._tag,
          "Failure",
        );
        assert.equal(fixture.calls.length, 1);
      }),
  );

  it.effect(
    "subscribes before replay acknowledgement and binds release to the observing renderer",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const messages = yield* PubSub.subscribe(fixture.received);
        const releases = yield* PubSub.subscribe(fixture.releases);
        const owner = fixture.event(1);
        yield* fixture.handlers.get("agent-runtime:session:observe")!(owner, {
          sessionId: "session",
          threadId: "thread",
          subscriptionId: "watch",
          afterSequence: 0,
        });
        const next = yield* PubSub.take(messages);
        assert.equal(next.sender, 1);
        assert.equal(next.message.subscriptionId, "watch");
        assert.equal(next.message.type, "event");
        if (next.message.type !== "event") throw new Error("Expected replay event");
        assert.equal(next.message.event.sequence, 9);
        yield* fixture.handlers.get("agent-runtime:session:unobserve")!(fixture.event(2), {
          subscriptionId: "watch",
        });
        assert.equal(fixture.backend(), 1);
        yield* fixture.handlers.get("agent-runtime:session:unobserve")!(owner, {
          subscriptionId: "watch",
        });
        assert.equal(yield* PubSub.take(releases), "backend:1");
      }),
  );

  it.effect(
    "delivery gaps request a reset and renderer destruction releases the engine subscription",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const messages = yield* PubSub.subscribe(fixture.received);
        const releases = yield* PubSub.subscribe(fixture.releases);
        const owner = fixture.event(1);
        yield* fixture.handlers.get("agent-runtime:session:observe")!(owner, {
          sessionId: "session",
          threadId: "thread",
          subscriptionId: "watch",
          afterSequence: 0,
        });
        yield* PubSub.take(messages);
        yield* fixture.send(
          { type: "event", subscriptionId: "backend:1", event: engineEvent },
          true,
        );
        const reset = yield* PubSub.take(messages);
        assert.equal(reset.message.type, "reset-required");
        if (reset.message.type !== "reset-required") throw new Error("Expected reset");
        assert.equal(reset.message.reason, "delivery-gap");
        owner.sender.emit("destroyed");
        assert.equal(yield* PubSub.take(releases), "backend:1");
      }),
  );

  it.effect(
    "forwards bounded child queue reads through the product Session and rejects missing Run identity",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const event = fixture.event(1);
        const target = { sessionId: "session", threadId: "child" };
        const page = yield* fixture.handlers.get("agent-runtime:session:queue-read")!(event, {
          ...target,
          cursor: "continuation",
        });
        assert.deepEqual(page, {
          snapshotSequence: 1,
          entries: [],
          nextCursor: null,
          nextRunId: null,
        });
        const preview = yield* fixture.handlers.get("agent-runtime:session:queued-preview")!(
          event,
          {
            ...target,
            runId: "queued",
          },
        );
        assert.deepEqual(preview, {
          threadId: "child",
          runId: "queued",
          messageId: "message",
          text: "Preview",
        });
        assert.deepEqual(fixture.calls, [
          { ...target, cursor: "continuation" },
          { ...target, runId: "queued" },
        ]);
        const malformed = yield* fixture.handlers.get("agent-runtime:session:queued-preview")!(
          event,
          target,
        ).pipe(Effect.result);
        assert.equal(malformed._tag, "Failure");
        assert.equal(fixture.calls.length, 2);
      }),
  );

  it.effect(
    "carries a Session-origin question's null Run through the trusted response boundary",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const respond = fixture.handlers.get("agent-runtime:session:respond")!;
        const input = {
          sessionId: "session",
          threadId: "child",
          requestId: "question",
          runId: null,
          answers: { question: ["Yes"] },
        };
        yield* respond(fixture.event(1), input);
        assert.deepEqual(fixture.calls, [input]);
        assert.equal(
          (yield* respond(fixture.event(1), { ...input, runId: " " }).pipe(Effect.result))._tag,
          "Failure",
        );
        assert.equal(fixture.calls.length, 1);
      }).pipe(Effect.scoped),
  );

  it.effect("authorizes and validates a restart before delegating to the Supervisor", () =>
    Effect.gen(function* () {
      const f = yield* setup;
      const restart = f.handlers.get("agent-runtime:restart")!;
      const input = { generation: "one" };
      assert.isTrue(Exit.isFailure(yield* restart(f.event(99), input).pipe(Effect.exit)));
      assert.isTrue(Exit.isFailure(yield* restart(f.event(1), undefined).pipe(Effect.exit)));
      assert.deepEqual(f.calls, []);
      yield* restart(f.event(1), input);
      assert.deepEqual(f.calls, ["restart:one"]);
    }).pipe(Effect.scoped),
  );

  it.effect("rewrite admission validates all image inputs before reaching the application", () =>
    Effect.gen(function* () {
      const f = yield* setup;
      const input = {
        sessionId: "session",
        threadId: "thread",
        requestId: "edit",
        runId: "old-run",
        message: { messageId: "replacement", text: "", images: [{ source: "/new.png" }] },
      };
      const handler = f.handlers.get("agent-runtime:session:rewrite-message")!;
      const event = f.event(1);
      const result = yield* handler(event, input);
      assert.deepEqual(result, { sequence: 17 });
      // A pasted screenshot travels inline at full size; the Host fits it, admission never refuses it.
      const screenshot = {
        ...input,
        message: {
          ...input.message,
          images: [{ source: `data:image/png;base64,${"A".repeat(16_000_000)}` }],
        },
      };
      assert.deepEqual(yield* handler(event, screenshot), { sequence: 17 });
      assert.deepEqual(f.calls, [input, screenshot]);
      const rejected = yield* handler(event, {
        ...input,
        message: {
          ...input.message,
          images: Array.from({ length: 21 }, () => ({ source: "/new.png" })),
        },
      }).pipe(Effect.result);
      if (rejected._tag !== "Failure") throw new Error("Expected admission to refuse 21 images");
      // A validation report never reaches the person as their message.
      assert.strictEqual(
        toElectronIpcRendererError(rejected.failure).message,
        "The requested operation could not be completed",
      );
      assert.deepEqual(f.calls, [input, screenshot]);
    }),
  );
});

describe("AgentAccountsIpc", () => {
  type Handler = (event: IpcMainInvokeEvent, input: unknown) => Effect.Effect<unknown, unknown>;
  it.effect(
    "authorizes the main frame, validates inputs, and releases window-owned authentication",
    () =>
      Effect.gen(function* () {
        const handlers = new Map<string, Handler>();
        const calls: { ownerId: string; input: unknown }[] = [];
        const broadcasts: string[] = [];
        let operationPhase = "running";
        const releases = yield* PubSub.unbounded<string>();
        const changes = yield* PubSub.sliding<void>(1);
        const released = yield* PubSub.subscribe(releases);
        const callbackContext = yield* Layer.build(callbacks);
        const runtime = Context.get(callbackContext, ScopedCallbackRuntime);
        yield* Layer.build(
          Layer.merge(acpIpc, accountIpc).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(AcpAgents, {
                  changes: Stream.fromPubSub(changes),
                  presentFailure: (error: AgentAcpFailure) =>
                    Effect.succeed({
                      ...error,
                      affectedSessions: [{ sessionId: "chat", threadId: "root" }],
                    }),
                  "acp.operation.read": () =>
                    Effect.succeed({ operationId: "operation", phase: operationPhase }),
                  "acp.modelProviders.set": () =>
                    Effect.fail(
                      new AgentRuntimeProcessError({
                        reason: "rejected",
                        message: "Busy",
                        acp: {
                          reason: "busy",
                          message: "Stop active work first.",
                          affectedThreadIds: ["root"],
                        },
                      }),
                    ),
                } as unknown as AcpAgents["Service"]),
                Layer.succeed(AgentAccounts, {
                  changes: Stream.empty,
                  start: (ownerId: string, input: unknown) =>
                    Effect.sync(() => {
                      calls.push({ ownerId, input });
                      return {};
                    }),
                  releaseOwner: (ownerId: string) =>
                    PubSub.publish(releases, ownerId).pipe(Effect.asVoid),
                } as unknown as AgentAccounts["Service"]),
                Layer.succeed(AgentRuntimeApplication, {} as AgentRuntimeApplication["Service"]),
                Layer.succeed(
                  ElectronIpc,
                  makeTestElectronIpc({
                    handle: (channel: string, handler: Handler) =>
                      Effect.sync(() => {
                        handlers.set(channel, handler);
                      }),
                    on: () => Effect.void,
                  }),
                ),
                Layer.succeed(WindowRuntime, {
                  has: (id: number) => id === 1 || id === 2,
                  all: () => [
                    {
                      isDestroyed: () => false,
                      webContents: {
                        isDestroyed: () => false,
                        send: (channel: string) => broadcasts.push(channel),
                      },
                    },
                  ],
                } as unknown as WindowRuntime["Service"]),
                Layer.succeed(ScopedCallbackRuntime, runtime),
                testLayer(),
              ),
            ),
          ),
        );
        const frame = { url: "app://-/index.html" };
        const sender = Object.assign(new EventEmitter(), {
          id: 1,
          isDestroyed: () => false,
          mainFrame: frame,
          getType: () => "window",
        });
        const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
        const start = handlers.get("agent-accounts:start")!;
        assert.isTrue(isSpaceIpcChannel("agent-accounts:start"));
        assert.isTrue(isSpaceIpcChannel("agent-accounts:read"));
        const backend = { driver: "antigravity", instanceId: "personal" };
        yield* start(event, { backend });
        yield* start(event, { backend: { driver: "acpRegistry", instanceId: "work" } });
        assert.equal(calls[0]?.ownerId, calls[1]?.ownerId);
        assert.isNotEmpty(calls[0]!.ownerId);
        const foreign = {
          ...event,
          senderFrame: { url: "https://foreign.example" },
        } as IpcMainInvokeEvent;
        const unauthorized = (yield* start(foreign, { backend })) as { ok: boolean };
        const forged = (yield* start(event, { backend, ownerId: "forged" })) as {
          ok: boolean;
        };
        assert.isFalse(unauthorized.ok);
        assert.isFalse(forged.ok);
        const injected = (yield* start(event, {
          backend: { ...backend, runtimeInstanceId: "forged" },
          methodId: "key",
        })) as { ok: boolean };
        assert.isFalse(injected.ok);
        assert.equal(calls.length, 2);
        const read = handlers.get("acp:operation:read")!;
        yield* read(event, { operationId: "operation" });
        assert.deepEqual(broadcasts, []);
        yield* PubSub.publish(changes, undefined);
        yield* Effect.yieldNow;
        operationPhase = "succeeded";
        yield* read(event, { operationId: "operation" });
        yield* read(event, { operationId: "operation" });
        assert.deepEqual(broadcasts, ["agent-settings-changed"]);
        const refusal = yield* handlers.get("acp:modelProviders:set")!(event, {
          instanceId: "personal",
          providerId: "model",
          apiType: "openai",
          baseUrl: "https://models.example.test",
        });
        assert.deepEqual(refusal, {
          ok: false,
          error: {
            reason: "busy",
            message: "Stop active work first.",
            affectedThreadIds: ["root"],
            affectedSessions: [{ sessionId: "chat", threadId: "root" }],
          },
        });
        assert.deepEqual(broadcasts, ["agent-settings-changed"]);
        const secondSender = Object.assign(new EventEmitter(), {
          id: 2,
          isDestroyed: () => false,
          mainFrame: frame,
          getType: () => "window",
        });
        yield* start(
          { sender: secondSender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
          {
            backend,
          },
        );
        assert.notEqual(calls[0]?.ownerId, calls[2]?.ownerId);
        assert.deepEqual(broadcasts, ["agent-settings-changed"]);
        sender.emit("destroyed");
        assert.equal(yield* PubSub.take(released), calls[0]?.ownerId);
        secondSender.emit("render-process-gone");
        assert.equal(yield* PubSub.take(released), calls[2]?.ownerId);
        assert.equal(secondSender.listenerCount("render-process-gone"), 0);
      }),
  );
});
