import { JSException, QuickJS, type JSValueHandle } from "quickjs-wasi";
import { modModuleFunction, type ModModules } from "../../../src/shared/mods/module-loader";
import type {
  EngineCall,
  EngineProblem,
  EngineReply,
  EngineRequest,
  EngineStored,
  GuestRequest,
} from "./protocol";

/**
 * Runs background modules, each in a QuickJS instance of its own with its own memory. An instance
 * has the language and nothing else: no files, network, processes or timers. Whatever a module
 * does beyond that is a message to the Host, which decides. What an instance sends is read here,
 * outside it, and counts only for the runs it was given.
 */

const MEMORY_LIMIT = 32 * 1024 * 1024;
/** Reading a module's files. */
const START_BUDGET_MS = 1_000;
/** Requests to Nodex one run can have open. */
const MAX_WAITING = 1_000;
/** What one run can hand over in requests and values to store, in characters. */
const MAX_HANDED_OVER = 16 * 1024 * 1024;
const MAX_LOG_LINES = 200;

interface Run extends Pick<Extract<EngineRequest, { type: "run" }>, "reaches" | "logs"> {
  /** What is left of its own running time. */
  left: number;
  /** Requests to Nodex it still waits for. */
  waiting: number;
  handedOver: number;
  lines: number;
}
interface Instance {
  /** Runs code and charges the run that caused it. Throws when its time or memory is used up. */
  readonly deliver: (id: number, request: GuestRequest) => void;
  readonly runs: Map<number, Run>;
  /** Which run asked for what. */
  readonly calls: Map<number, number>;
  readonly forget: (id: number) => void;
  /** Ends it with everything it was doing. */
  readonly end: (problem: EngineProblem) => void;
}
/** One generation of a Mod. It outlives an instance that was stopped, with what the Mod stored. */
interface Loaded {
  readonly program: ModModules;
  instance?: Instance | { readonly broken: EngineProblem };
  /** What the Mod stored, with each write from the moment a function makes it. */
  stored: Map<string, unknown>;
  revision: number;
  /** The newest write of each key that Nodex has not confirmed. */
  readonly unconfirmed: Map<string, { readonly value: unknown; readonly write: number }>;
  writes: number;
}

const put = (stored: Map<string, unknown>, key: string, value: unknown) => {
  if (value === undefined) stored.delete(key);
  else stored.set(key, value);
};

/** Takes what Nodex has now, and keeps the writes that are still on their way there. */
function refresh(mod: Loaded, { values, revision, written }: EngineStored) {
  if (revision < mod.revision) return;
  mod.revision = revision;
  mod.stored = new Map(Object.entries(values));
  for (const [key, { value, write }] of mod.unconfirmed) {
    if (write <= written) mod.unconfirmed.delete(key);
    else put(mod.stored, key, value);
  }
}

const TOO_LONG: EngineProblem = { message: "It ran for too long and was stopped.", limit: "time" };

/** The package file and line an error comes from, when its stack names one. */
function problemOf(
  { message, stack }: { readonly message: string; readonly stack?: string },
  modules: ReadonlySet<string>,
): EngineProblem {
  for (const line of stack?.split("\n") ?? []) {
    const [, file, number] =
      /(?:\(|\bat\s+|^\s*)([^()]+?):(\d{1,6})(?::\d+)?\)?\s*$/u.exec(line) ?? [];
    if (file && modules.has(file)) return { message, path: `${file}:${number}`, thrown: true };
  }
  return { message, thrown: true };
}

/** Puts what went wrong in an author's terms. */
function thrownProblem(cause: unknown, modules: ReadonlySet<string>): EngineProblem {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/interrupted/u.test(message)) return TOO_LONG;
  if (/out of memory/iu.test(message))
    return { message: "It used more than 32 MB of memory.", limit: "memory" };
  if (!(cause instanceof JSException)) return { message, thrown: true };
  const problem = problemOf({ message, stack: cause.stack }, modules);
  cause.dispose();
  return problem;
}

const asRecord = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Readonly<Record<string, unknown>>;
const words = (value: unknown, length: number) =>
  typeof value === "string" ? value.slice(0, length) : "";

function readCall(value: unknown): EngineCall {
  const { kind, server, tool, args } = asRecord(value);
  if (typeof tool === "string") {
    if (kind === "nodex") return { kind, tool, args };
    if (kind === "server" && typeof server === "string") return { kind, server, tool, args };
  }
  throw new Error("Name the tool to call.");
}

export function createEngine({
  wasm,
  guest,
  post,
}: {
  readonly wasm: WebAssembly.Module;
  /** `guest.ts` as one script. */
  readonly guest: string;
  readonly post: (reply: EngineReply) => void;
}) {
  const mods = new Map<string, Loaded>();

  const start = async (
    key: string,
    mod: Loaded,
  ): Promise<Instance | { readonly broken: EngineProblem }> => {
    const { modules, ...program } = mod.program;
    const files = new Set(Object.keys(modules));
    let deadline = Infinity;
    const vm = await QuickJS.create({
      wasm,
      memoryLimit: MEMORY_LIMIT,
      interruptHandler: () => performance.now() > deadline,
    });
    /** Everything made for Nodex's own use is freed again when `use` returns. */
    const work = <Value>(run: { left: number }, use: Parameters<typeof vm.withScope<Value>>[0]) => {
      const started = performance.now();
      deadline = started + run.left;
      try {
        return vm.withScope(use);
      } finally {
        run.left -= performance.now() - started;
        deadline = Infinity;
      }
    };
    const runs: Instance["runs"] = new Map();
    const calls: Instance["calls"] = new Map();
    /** What one run stored since Nodex last heard, by key. */
    let batch: {
      readonly run: number;
      readonly writes: Map<string, { readonly value: unknown; readonly size: number }>;
    } | null = null;

    const flush = () => {
      if (!batch) return;
      const { run, writes } = batch;
      batch = null;
      const write = ++mod.writes;
      const changes = [...writes].map(([name, { value }]) => {
        mod.unconfirmed.set(name, { value, write });
        return { key: name, value };
      });
      post({ type: "store", instance: key, run, write, changes });
    };
    const forget = (id: number) => {
      runs.delete(id);
      for (const [call, run] of calls) if (run === id) calls.delete(call);
    };
    const finish = (
      id: number,
      outcome:
        | { readonly type: "returned"; readonly value: unknown }
        | { readonly type: "failed"; readonly problem: EngineProblem },
    ) => {
      flush();
      forget(id);
      post({ ...outcome, instance: key, run: id });
    };
    const handOver = (run: Run, size: number) => {
      run.handedOver += size;
      if (run.handedOver > MAX_HANDED_OVER)
        throw new Error("The function hands Nodex too much at once.");
    };

    /** Anything in the instance can send this, so it is read field by field. */
    const receive = (text: string) => {
      const reply = asRecord(JSON.parse(text));
      const id = Number(reply.run);
      const run = runs.get(id);
      // A function that returned has nothing more to say.
      if (!run) return;
      switch (reply.type) {
        case "returned":
          return finish(id, { type: "returned", value: reply.value });
        case "failed": {
          const thrown = { message: words(reply.message, 2_000), stack: words(reply.stack, 4_000) };
          return finish(id, { type: "failed", problem: problemOf(thrown, files) });
        }
        case "call": {
          const call = Number(reply.call);
          if (!run.reaches || calls.has(call)) return;
          const request = readCall(reply.request);
          if (run.waiting >= MAX_WAITING)
            throw new Error(`A function can wait for ${MAX_WAITING} requests at once.`);
          handOver(run, text.length);
          flush();
          run.waiting++;
          calls.set(call, id);
          return post({ type: "call", instance: key, run: id, call, request });
        }
        case "store": {
          if (!run.reaches) return;
          const { value } = reply;
          const name = String(reply.key);
          if (batch?.run !== id) flush();
          batch ??= { run: id, writes: new Map() };
          handOver(run, text.length - (batch.writes.get(name)?.size ?? 0));
          batch.writes.set(name, { value, size: text.length });
          return put(mod.stored, name, value);
        }
        case "log": {
          if (!run.logs || run.lines > MAX_LOG_LINES) return;
          const line =
            ++run.lines > MAX_LOG_LINES ? "More lines were left out." : words(reply.line, 2_000);
          return post({ type: "log", instance: key, run: id, line });
        }
      }
    };

    const end = (problem: EngineProblem) => {
      for (const id of [...runs.keys()]) finish(id, { type: "failed", problem });
      vm.dispose();
    };

    let handle: JSValueHandle;
    try {
      handle = work({ left: START_BUDGET_MS }, (scope) => {
        let given: JSValueHandle = vm.undefined;
        /** Something Nodex does for the code inside, for as long as that has time left. */
        const offer = (name: string, use: (text: string) => JSValueHandle) =>
          vm.newFunction(name, (text) => {
            // Words only: the instance would get the stack of an Error too, with files on this computer.
            if (performance.now() > deadline) throw "interrupted";
            given.dispose();
            try {
              given = use(text!.toString());
            } catch (cause) {
              throw cause instanceof Error ? cause.message : String(cause);
            }
            return given;
          });
        const shared = vm.newObject();
        shared.setProp("program", vm.newString(JSON.stringify(program)));
        shared.setProp(
          "post",
          offer("post", (text) => {
            receive(text);
            return vm.undefined;
          }),
        );
        shared.setProp(
          "read",
          offer("read", (name) => {
            const value = mod.stored.get(name);
            return value === undefined ? vm.undefined : vm.newString(JSON.stringify(value));
          }),
        );
        vm.global.setProp("__nodexMod", shared);
        vm.evalCode(guest, "nodex");
        vm.evalCode("delete globalThis.__nodexMod", "nodex");
        const define = shared.getProp("define");
        for (const [path, source] of Object.entries(modules))
          vm.callFunction(
            define,
            vm.undefined,
            vm.newString(path),
            vm.evalCode(`(${modModuleFunction(source)})`, path),
          );
        return scope.escape(shared.getProp("receive"));
      });
    } catch (cause) {
      const broken = thrownProblem(cause, files);
      vm.dispose();
      return { broken };
    }

    /** Hands the module a request, then lets everything it causes run until it waits again. */
    const deliver: Instance["deliver"] = (id, request) => {
      const run = runs.get(id);
      if (!run) return;
      work(run, () => {
        vm.callFunction(handle, vm.undefined, vm.newString(JSON.stringify(request)));
        vm.executePendingJobs();
      });
      // What it still had to say did not get out.
      if (runs.has(id) && run.left <= 0) throw new Error("interrupted");
      flush();
      // Functions can share a promise, so one may wait for what another one asked for.
      if ([...runs.values()].some(({ waiting }) => waiting > 0)) return;
      for (const stuck of [...runs.keys()])
        finish(stuck, {
          type: "failed",
          problem: { message: "The function waits for something that never happens." },
        });
    };
    return { deliver, runs, calls, forget, end };
  };

  /** Code that ran away is thrown away with its instance. The next function starts a fresh one. */
  const deliver = (mod: Loaded, instance: Instance, id: number, request: GuestRequest) => {
    try {
      instance.deliver(id, request);
    } catch (cause) {
      const problem = thrownProblem(cause, new Set());
      mod.instance = undefined;
      instance.end(problem);
    }
  };

  const handle = async (request: EngineRequest) => {
    const { instance: key } = request;
    if (request.type === "load") {
      const { program } = request;
      mods.set(key, {
        program,
        stored: new Map(),
        revision: 0,
        unconfirmed: new Map(),
        writes: 0,
      });
      return;
    }
    const mod = mods.get(key);
    if (request.type === "run") {
      const { run } = request;
      const failed = (problem: EngineProblem) =>
        post({ type: "failed", instance: key, run, problem });
      if (!mod) return failed({ message: "The Mod is not loaded." });
      refresh(mod, request.stored);
      const instance = mod.instance ?? (await start(key, mod));
      if ("broken" in instance) {
        // A busy computer can be why a start took too long, so that one is tried again.
        if (instance.broken.limit !== "time") mod.instance = instance;
        return failed(instance.broken);
      }
      mod.instance = instance;
      const { type, fn, input, language, budgetMs, reaches, logs } = request;
      const fresh = { left: budgetMs, waiting: 0, handedOver: 0, lines: 0 };
      instance.runs.set(run, { ...fresh, reaches, logs });
      return deliver(mod, instance, run, { type, run, fn, input, language });
    }
    const instance = mod?.instance && "runs" in mod.instance ? mod.instance : undefined;
    if (request.type === "unload") {
      mods.delete(key);
      return instance?.end({ message: "The Mod was removed or changed." });
    }
    if (request.type === "stop") return instance?.forget(request.run);
    const { type, call, value, error, stored } = request;
    if (mod && stored) refresh(mod, stored);
    const id = instance?.calls.get(call);
    const run = id === undefined ? undefined : instance?.runs.get(id);
    if (!mod || !instance || id === undefined || !run) return;
    instance.calls.delete(call);
    run.waiting--;
    deliver(mod, instance, id, { type, call, ...(error === undefined ? { value } : { error }) });
  };

  let last = Promise.resolve();
  return {
    /** Takes requests in order, one at a time. */
    handle: (request: EngineRequest) => {
      last = last
        .then(() => handle(request))
        .then(() => post({ type: "handled", seq: request.seq }));
      return last;
    },
  };
}
