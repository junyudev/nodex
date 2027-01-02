import {
  createModModuleLoader,
  type ModModuleFactory,
  type ModModules,
} from "../../../src/shared/mods/module-loader";
import type { ModGuardedPart } from "../../../src/shared/mods/places";
import * as author from "./index";
import type { ModGuardNodex, ModModule, ModNodex } from "./index";
import type {
  EngineCall,
  EngineDescription,
  GuestReply,
  GuestRequest,
  GuestScope,
} from "./protocol";

/**
 * Nodex's own code around a Mod's background module, inside the engine. The engine has the
 * language, a function to send text out with and one to read what the Mod stored. This file turns
 * that into what the module's functions receive, and answers for what they return. It is no
 * boundary: the module can change how it works, and the engine trusts nothing it sends.
 */

const scope = (globalThis as unknown as GuestScope).__nodexMod;
// The module may replace built-ins, so what Nodex needs is taken first.
const { parse, stringify } = JSON;
const post = (reply: GuestReply) => scope.post(stringify(reply));

const loader = createModModuleLoader(parse(scope.program) as Omit<ModModules, "modules">, {
  "@nodex/mod": { __esModule: true, ...author },
});
let started: { readonly module: ModModule } | { readonly error: unknown } | undefined;
function start(): NonNullable<typeof started> {
  try {
    const module = loader.start();
    if (typeof module === "object" && module !== null) return { module };
    throw new Error("The module must export defineMod({ … }) as default.");
  } catch (error) {
    return { error };
  }
}
/** The author's module. One that did not start gives the same error to each function. */
function module(): ModModule {
  started ??= start();
  if ("error" in started) throw started.error;
  return started.module;
}

interface Waiting {
  readonly run: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}
const waiting = new Map<number, Waiting>();
let calls = 0;
let running = 0;

const logLine = (values: readonly unknown[]) =>
  values
    .map((value) => {
      if (typeof value === "string") return value;
      if (value instanceof Error) return String(value);
      try {
        return stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    })
    .join(" ")
    .slice(0, 2_000);
const log = (...values: unknown[]) => post({ type: "log", run: running, line: logLine(values) });
Object.assign(globalThis, {
  console: { log, info: log, debug: log, warn: log, error: log },
});

type Run = Extract<GuestRequest, { type: "run" }>;

const get = <Value>(key: string) => {
  const value = scope.read(key);
  return (value === undefined ? undefined : parse(value)) as Value | undefined;
};

function nodexFor({ run, language }: Run): ModNodex {
  const ask = <Value>(request: EngineCall) =>
    new Promise<Value>((resolve, reject) => {
      const call = ++calls;
      post({ type: "call", run, call, request });
      waiting.set(call, { run, resolve: resolve as Waiting["resolve"], reject });
    });
  const callNodex = <Value>(tool: string, args: object = {}) =>
    ask<Value>({ kind: "nodex", tool, args });
  return {
    write: async (prompt) => (await callNodex<{ text: string }>("write_text", { prompt })).text,
    callNodex,
    callTool: (server, tool, args = {}) => ask({ kind: "server", server, tool, args }),
    stored: { get, set: (key, value) => post({ type: "store", run, key, value }) },
    language,
  };
}

/** Finds what one part of a message should lose. Positions count UTF-16 units, as in Nodex. */
function guardPart(
  guard: NonNullable<NonNullable<ModModule["message"]>["guard"]>,
  text: string,
  nodex: ModGuardNodex,
): ModGuardedPart {
  const hide: [number, number, string][] = [];
  let stop: string | null = null;
  const answer: unknown = guard(
    {
      text,
      hide(what, label) {
        if (typeof what === "string") {
          if (what === "") return;
          for (let at = text.indexOf(what); at >= 0; at = text.indexOf(what, at + what.length))
            hide.push([at, at + what.length, label]);
        } else if (what instanceof RegExp) {
          const every = new RegExp(what.source, what.flags.replace(/[gy]/gu, "") + "g");
          for (const match of text.matchAll(every))
            if (match[0] !== "") hide.push([match.index, match.index + match[0].length, label]);
        } else hide.push([what[0], what[1], label]);
      },
      stop(reason) {
        stop ??= String(reason);
      },
    },
    nodex,
  );
  if (answer instanceof Promise) throw new Error("A guard must answer at once. It cannot wait.");
  return { hide, stop };
}

function describe(): EngineDescription {
  const { commands = {}, message = {}, watch = {} } = module();
  const has = (value: unknown) => typeof value === "function";
  return {
    commands: Object.keys(commands).filter((id) => has(commands[id])),
    places: [
      ...(has(message.guard) ? (["guard"] as const) : []),
      ...(has(message.rewrite) ? (["rewrite"] as const) : []),
      ...(has(watch.chat) ? (["chats"] as const) : []),
      ...(has(watch.page) ? (["pages"] as const) : []),
    ],
  };
}

function call(request: Run): unknown {
  const { fn, input, language } = request;
  if (fn === "describe") return describe();
  const missing = (name: string) => new Error(`The module has no function ${name}.`);
  const { commands, message, watch } = module();
  if (fn === "guard") {
    const guard = message?.guard;
    if (typeof guard !== "function") throw missing("message.guard");
    const nodex = { stored: { get }, language };
    return (input as readonly string[]).map((text) => guardPart(guard.bind(message), text, nodex));
  }
  const nodex = nodexFor(request);
  if (fn === "command") {
    const { id, context } = input as {
      readonly id: string;
      readonly context: Parameters<NonNullable<ModModule["commands"]>[string]>[0];
    };
    const command = commands && Object.hasOwn(commands, id) ? commands[id] : undefined;
    if (typeof command !== "function") throw missing(`commands["${id}"]`);
    return command.call(commands, context, nodex);
  }
  if (fn === "rewrite") {
    if (typeof message?.rewrite !== "function") throw missing("message.rewrite");
    return message.rewrite(input as { text: string }, nodex);
  }
  const watcher = fn === "chats" ? watch?.chat : watch?.page;
  if (typeof watcher !== "function") throw missing(fn === "chats" ? "watch.chat" : "watch.page");
  return (watcher as (event: unknown, nodex: ModNodex) => unknown).call(watch, input, nodex);
}

function failed(run: number, error: unknown) {
  const thrown = error instanceof Error ? error : undefined;
  post({
    type: "failed",
    run,
    message: String(thrown ? thrown.message || thrown.name : error).slice(0, 2_000),
    ...(thrown?.stack && { stack: thrown.stack.slice(0, 4_000) }),
  });
}

scope.define = (path, factory) => loader.define(path, factory as ModModuleFactory);
scope.receive = (text) => {
  const request = parse(text) as GuestRequest;
  if (request.type === "answer") {
    const answered = waiting.get(request.call);
    if (!answered) return;
    waiting.delete(request.call);
    running = answered.run;
    if (request.error === undefined) answered.resolve(request.value);
    else answered.reject(new Error(request.error));
    return;
  }
  const { run } = request;
  running = run;
  const settle = (value: unknown) => {
    try {
      post({ type: "returned", run, value: value ?? null });
    } catch (error) {
      failed(run, error);
    }
  };
  try {
    const value = call(request);
    if (typeof (value as PromiseLike<unknown> | undefined)?.then === "function")
      Promise.resolve(value).then(settle, (error: unknown) => failed(run, error));
    else settle(value);
  } catch (error) {
    failed(run, error);
  }
};
