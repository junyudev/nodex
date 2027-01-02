import { Worker } from "node:worker_threads";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import type {
  EngineCall,
  EngineChange,
  EngineFunction,
  EngineReply,
  EngineRequest,
} from "@nodex/mod/protocol";
import type { ModModules } from "../../shared/mods/module-loader";
import { MOD_REQUESTS_AT_ONCE } from "../../shared/mods/places";
import type { ModStoredState } from "../../shared/mods/storage";

/** What went wrong in a Mod's own code, in words for its author. */
export class ModCodeError extends Data.TaggedError("ModCodeError")<{
  readonly message: string;
  /** Package-relative file, with a line when it is known. */
  readonly path?: string;
  /** Set when the code was stopped rather than mistaken. */
  readonly limit?: "time" | "memory";
  /** The words come from the Mod's code, so they can hold whatever it was given. */
  readonly thrown?: true;
  /** Another Mod took the thread down, so nothing is wrong with this one. */
  readonly innocent?: true;
}> {}

/** What a function may ask Nodex for while it runs. */
export interface ModEngineHost {
  readonly ask: (call: EngineCall) => Effect.Effect<unknown, { readonly message: string }>;
  readonly store: (key: string, value: unknown) => Effect.Effect<void>;
}

export interface ModEngineRun {
  /** One generation of one Mod. Its functions share memory. */
  readonly instance: string;
  /** Gives the function memory of its own, which is gone afterwards. */
  readonly once?: boolean;
  /** Somebody waits to send a message. Such checks have a thread that no other code can hold up. */
  readonly urgent?: boolean;
  readonly program: ModModules;
  readonly fn: EngineFunction;
  readonly input: unknown;
  /** Read when the function starts, and again with each answer it waited for. */
  readonly stored: Effect.Effect<ModStoredState, ModCodeError>;
  readonly language: string;
  /** How much of its own running time it may use. */
  readonly budgetMs: number;
  /** How long it may take with everything it waits for. */
  readonly deadlineMs: number;
  /** Without it, nothing the function is given can leave the engine but what it returns. */
  readonly host?: ModEngineHost;
  readonly log?: (line: string) => void;
}

/** The thread that runs Mods' code. */
export interface ModEngineThread {
  readonly send: (request: EngineRequest) => void;
  /** Called once with a reason when the thread ends by itself. */
  readonly listen: (on: {
    readonly reply: (reply: EngineReply) => void;
    readonly stopped: (reason: string) => void;
  }) => void;
  readonly end: () => void;
}

export interface ModEngineOptions {
  readonly startThread: () => ModEngineThread;
  /** How long a thread stays without work. */
  readonly idle?: Duration.Input;
}

/** Runs background modules, apart from Nodex: urgent work on one thread, the rest on another. */
export class ModEngine extends Context.Service<
  ModEngine,
  {
    readonly run: (run: ModEngineRun) => Effect.Effect<unknown, ModCodeError>;
    /** Forgets every instance that is not one of these. */
    readonly retain: (keep: (instance: string) => boolean) => Effect.Effect<void>;
  }
>()("nodex/host/mods/ModEngine") {
  static readonly live = (options: ModEngineOptions) => Layer.effect(ModEngine, make(options));
}

export const modWorkerThread = (workerPath: string) => (): ModEngineThread => {
  const worker = new Worker(workerPath, {
    name: "mods",
    // Mods' own memory is limited in the engine. This only stops a runaway thread.
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  return {
    send: (request) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- worker_threads messages do not accept a target origin.
      worker.postMessage(request);
    },
    listen: ({ reply, stopped }) => {
      worker.on("message", reply);
      worker.on("error", (error) =>
        stopped(error instanceof Error ? error.message : String(error)),
      );
      worker.on("exit", (code) => stopped(`The thread ended with code ${code}.`));
    },
    end: () => void worker.terminate(),
  };
};

/**
 * How long a thread may work on one request before Nodex ends it from outside. The engine stops
 * almost all code by itself well before. An urgent check still has time to run again after another.
 */
const STALL_MS = { urgent: 2_000, other: 3_000 };
/** A Mod that took its thread down this often is not run again. */
const MAX_STALLS = 2;

/** An instance on the thread, and how far its copy of what the Mod stored has come. */
interface Instance {
  readonly key: string;
  /** What it was last told. */
  revision: number;
  /** Its last write that Nodex has applied. */
  written: number;
  readonly writes: {
    readonly write: number;
    readonly changes: readonly EngineChange[];
    readonly store: ModEngineHost["store"];
  }[];
}

interface Pending {
  readonly input: ModEngineRun;
  readonly instance: Instance;
  readonly settled: Deferred.Deferred<unknown, ModCodeError>;
  readonly fork: (effect: Effect.Effect<void>) => void;
  readonly answer: (call: number, request: EngineCall) => Effect.Effect<void>;
}

interface Session {
  readonly thread: ModEngineThread;
  readonly instances: Map<string, Instance>;
  readonly pending: Map<number, Pending>;
  /** Requests the thread has not finished, oldest first, with the run whose code each one runs. */
  readonly unhandled: Map<number, Pending | null>;
  /** When the oldest of them became the oldest. */
  since: number;
}

type Unnumbered<Request> = Request extends unknown ? Omit<Request, "seq"> : never;

/** One thread, which starts when it is needed and ends when it has been idle. */
const makeThread = Effect.fnUntraced(function* (
  { startThread, idle = "5 minutes" }: ModEngineOptions,
  stallMs: number,
  stalls: Map<string, number>,
) {
  const clock = yield* Clock.Clock;
  const now = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);
  let session: Session | null = null;
  let requests = 0;
  let runs = 0;
  const idling = yield* FiberHandle.make<void>();
  const watching = yield* FiberHandle.make<void>();
  const watch = yield* FiberHandle.runtime(watching)();
  const inOrder = (yield* Semaphore.make(1)).withPermits(1);

  const stop = (stopped: Session, errorFor: (pending: Pending) => ModCodeError) => {
    if (session === stopped) session = null;
    stopped.thread.end();
    for (const pending of stopped.pending.values())
      Deferred.doneUnsafe(pending.settled, Effect.fail(errorFor(pending)));
    stopped.pending.clear();
    stopped.unhandled.clear();
  };

  /** Ends a thread that broke or does not come back. Whose code it ran has to answer for it. */
  const giveUp = (on: Session, problem: ConstructorParameters<typeof ModCodeError>[0]) => {
    const [culprit] = on.unhandled.values();
    if (culprit) {
      const { instance } = culprit.input;
      stalls.set(instance, (stalls.get(instance) ?? 0) + 1);
    }
    stop(on, ({ instance }) =>
      !culprit || instance === culprit.instance
        ? new ModCodeError(problem)
        : new ModCodeError({
            message: "Nodex had to stop it, because another Mod did not stop. Try again.",
            innocent: true,
          }),
    );
  };

  const send = (to: Session, request: Unnumbered<EngineRequest>, pending: Pending | null) => {
    if (session !== to) return;
    const seq = ++requests;
    const quiet = to.unhandled.size === 0;
    to.unhandled.set(seq, pending);
    to.thread.send({ seq, ...request } as EngineRequest);
    if (!quiet) return;
    to.since = now();
    watch(guardAgainstStalls(to));
  };

  /** The engine stops code by itself. Code it cannot stop takes the thread down with it. */
  const guardAgainstStalls = Effect.fnUntraced(function* (watched: Session) {
    for (;;) {
      const [oldest] = watched.unhandled.keys();
      if (oldest === undefined) return;
      yield* Effect.sleep(watched.since + stallMs - now());
      // When Nodex itself was busy, what the thread said meanwhile comes first.
      yield* Effect.yieldNow;
      if (!watched.unhandled.has(oldest)) continue;
      const instance = watched.unhandled.get(oldest)?.instance.key;
      giveUp(watched, { message: "It ran for too long and was stopped.", limit: "time" });
      yield* Effect.logWarning("Ended a Mod thread because it stalled").pipe(
        Effect.annotateLogs({ instance }),
      );
    }
  });

  /** Applies the writes that arrived, in their order. */
  const settle = (instance: Instance) =>
    inOrder(
      Effect.gen(function* () {
        for (let next = instance.writes.shift(); next; next = instance.writes.shift()) {
          for (const { key, value } of next.changes) yield* next.store(key, value);
          instance.written = next.write;
        }
      }),
    ).pipe(Effect.uninterruptible);

  const receive = (from: Session, reply: EngineReply) => {
    if (reply.type === "handled") {
      from.unhandled.delete(reply.seq);
      from.since = now();
      return;
    }
    const pending = from.pending.get(reply.run);
    if (!pending || pending.instance.key !== reply.instance) return;
    const { input, instance, settled, fork } = pending;
    switch (reply.type) {
      case "returned":
        return void Deferred.doneUnsafe(settled, Effect.succeed(reply.value));
      case "failed":
        return void Deferred.doneUnsafe(settled, Effect.fail(new ModCodeError(reply.problem)));
      case "call":
        return fork(pending.answer(reply.call, reply.request));
      case "store": {
        if (!input.host) return;
        const { write, changes } = reply;
        instance.writes.push({ write, changes, store: input.host.store });
        return fork(settle(instance));
      }
      case "log":
        return input.log?.(reply.line);
    }
  };

  const open = (): Session => {
    if (session) return session;
    const opened: Session = {
      thread: startThread(),
      instances: new Map(),
      pending: new Map(),
      unhandled: new Map(),
      since: 0,
    };
    opened.thread.listen({
      reply: (reply) => {
        if (session === opened) receive(opened, reply);
      },
      stopped: (message) => {
        if (session === opened) giveUp(opened, { message });
      },
    });
    session = opened;
    return opened;
  };

  /** What the Mod stored, with how much of the instance's own writes that has. */
  const storedFor = (instance: Instance, { stored }: ModEngineRun) =>
    Effect.suspend(() => {
      const { written } = instance;
      return Effect.map(stored, (state) => ({ ...state, written }));
    });

  const run = Effect.fnUntraced(function* (input: ModEngineRun) {
    if ((stalls.get(input.instance) ?? 0) >= MAX_STALLS)
      return yield* new ModCodeError({
        message:
          "It did not stop twice, so Nodex runs it again only when the Mod changes or Nodex restarts.",
      });
    const { once = false, program, fn, language, budgetMs, deadlineMs, host, log } = input;
    yield* FiberHandle.clear(idling);
    const current = yield* Effect.try({
      try: open,
      catch: (cause) => new ModCodeError({ message: String(cause) }),
    });
    const id = ++runs;
    const key = once ? `${input.instance}#${id}` : input.instance;
    const known = current.instances.get(key);
    const instance: Instance = known ?? { key, revision: 0, written: 0, writes: [] };
    if (!known) {
      if (!once) current.instances.set(key, instance);
      send(current, { type: "load", instance: key, program }, null);
    }
    const answering = yield* FiberSet.make<void>();
    const inTurn = (yield* Semaphore.make(MOD_REQUESTS_AT_ONCE)).withPermits(1);
    const pending: Pending = {
      input,
      instance,
      settled: yield* Deferred.make<unknown, ModCodeError>(),
      fork: yield* FiberSet.runtime(answering)(),
      answer: Effect.fnUntraced(function* (call, request) {
        if (!host) return;
        const answer = yield* inTurn(host.ask(request)).pipe(
          Effect.matchCause({
            onSuccess: (value) => ({ value: value ?? null }),
            onFailure: ({ reasons }) => {
              const [failure] = reasons.flatMap((reason) =>
                reason._tag === "Fail" ? [reason.error.message] : [],
              );
              return { error: failure ?? "Nodex could not do this." };
            },
          }),
        );
        const stored = yield* storedFor(instance, input).pipe(Effect.orElseSucceed(() => null));
        const changed = stored !== null && stored.revision > instance.revision;
        if (changed) instance.revision = stored.revision;
        send(
          current,
          { type: "answer", instance: key, call, ...answer, ...(changed && { stored }) },
          pending,
        );
      }),
    };
    current.pending.set(id, pending);
    return yield* Effect.gen(function* () {
      const stored = yield* storedFor(instance, input);
      instance.revision = Math.max(instance.revision, stored.revision);
      const granted = { reaches: host !== undefined, logs: log !== undefined };
      const { input: given } = input;
      send(
        current,
        {
          type: "run",
          instance: key,
          run: id,
          fn,
          input: given,
          stored,
          language,
          budgetMs,
          ...granted,
        },
        pending,
      );
      return yield* Deferred.await(pending.settled);
    }).pipe(
      Effect.timeoutOrElse({
        duration: deadlineMs,
        orElse: () =>
          Effect.fail(new ModCodeError({ message: "It took too long.", limit: "time" })),
      }),
      Effect.ensuring(
        Effect.gen(function* () {
          current.pending.delete(id);
          if (once) send(current, { type: "unload", instance: key }, null);
          else if (!(yield* Deferred.isDone(pending.settled)))
            send(current, { type: "stop", instance: key, run: id }, null);
          yield* settle(instance);
          if (current.pending.size > 0 || session !== current) return;
          yield* FiberHandle.run(
            idling,
            Effect.sleep(idle).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (session === current && current.pending.size === 0)
                    stop(current, () => new ModCodeError({ message: "" }));
                }),
              ),
            ),
          );
        }),
      ),
    );
  }, Effect.scoped);

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (session) stop(session, () => new ModCodeError({ message: "Nodex is closing." }));
    }),
  );

  return {
    run,
    retain: (keep: (instance: string) => boolean) => {
      for (const instance of session?.instances.keys() ?? []) {
        if (keep(instance)) continue;
        session!.instances.delete(instance);
        send(session!, { type: "unload", instance }, null);
      }
    },
  };
});

const make = Effect.fnUntraced(function* (options: ModEngineOptions) {
  const stalls = new Map<string, number>();
  const urgent = yield* makeThread(options, STALL_MS.urgent, stalls);
  const other = yield* makeThread(options, STALL_MS.other, stalls);
  return ModEngine.of({
    run: (input) =>
      (input.urgent ? urgent : other).run(input).pipe(
        // Only work that nobody can have noticed is done again. It ends, because whoever takes the
        // thread down is soon not run any more.
        Effect.retry({ while: ({ innocent }) => innocent === true && input.host === undefined }),
      ),
    retain: (keep) =>
      Effect.sync(() => {
        urgent.retain(keep);
        other.retain(keep);
        for (const instance of stalls.keys()) if (!keep(instance)) stalls.delete(instance);
      }),
  });
});
