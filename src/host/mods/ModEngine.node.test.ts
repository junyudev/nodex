import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import type { EngineCall, EngineReply, EngineRequest } from "@nodex/mod/protocol";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vitest";
import type { ModModules } from "../../shared/mods/module-loader";
import type { ModStoredValues } from "../../shared/mods/storage";
import { packageFilesNode } from "../agent-plugins/PackageFilesNode";
import { ModEngine, type ModEngineOptions, type ModEngineRun } from "./ModEngine";
import { inProcessEngineThread } from "./ModEngine.testkit";
import { compileModMain } from "./ModUiBundle";

/** A package with these files, compiled from `main.ts`. */
const compile = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-mod-main-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    yield* Effect.promise(async () => {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }
    });
    return yield* compileModMain(yield* packageFilesNode.open(root), "./main.ts");
  });
const moduleOf = (body: string) =>
  compile({
    "main.ts": `import { defineMod } from "@nodex/mod";\nexport default defineMod({ ${body} });`,
  }).pipe(Effect.map(({ modules }) => modules));

const openEngine = (options: Partial<ModEngineOptions> = {}) =>
  Layer.build(ModEngine.live({ startThread: inProcessEngineThread, ...options })).pipe(
    Effect.map((context) => Context.get(context, ModEngine)),
  );

const call = (
  program: ModModules,
  fn: ModEngineRun["fn"],
  input: unknown,
  {
    stored = {},
    ...rest
  }: Partial<Omit<ModEngineRun, "stored">> & { stored?: ModStoredValues } = {},
): ModEngineRun => ({
  instance: "mod",
  program,
  fn,
  input,
  stored: Effect.succeed({ values: stored, revision: 0 }),
  language: "en",
  budgetMs: 200,
  deadlineMs: 5_000,
  ...rest,
});
const command = (id: string) => ({ id, context: {} });

describe("ModEngine", () => {
  it.live("runs a typed module with its own files, what it stored and what it asks for", () =>
    Effect.gen(function* () {
      const { modules, problems } = yield* compile({
        "main.ts": [
          'import { defineMod } from "@nodex/mod";',
          'import words from "./words.json";',
          'import { shout } from "./lib/shout";',
          "export default defineMod({",
          "  commands: {",
          "    async greet({ page }, { write, stored, language }) {",
          '      const count = (stored.get<number>("count") ?? 0) + 1;',
          '      stored.set("count", count);',
          "      const reply = await write(`${words.hello} ${page?.title}`);",
          '      return { text: shout(`${reply} ${stored.get("count")} ${language}`) };',
          "    },",
          "  },",
          "});",
        ].join("\n"),
        "words.json": '{ "hello": "Hello" }',
        "lib/shout.ts": "export const shout = <Text extends string>(text: Text) => `${text}!`;",
      });
      expect(problems).toEqual([]);
      const engine = yield* openEngine();
      const asked: EngineCall[] = [];
      const kept: unknown[] = [];
      const result = yield* engine.run(
        call(
          modules,
          "command",
          { id: "greet", context: { page: { id: "1", title: "Notes", markdown: "" } } },
          {
            stored: { count: 2 },
            language: "zh-CN",
            host: {
              ask: (request) =>
                Effect.sync(() => asked.push(request)).pipe(Effect.as({ text: "Hi" })),
              store: (key, value) => Effect.sync(() => void kept.push([key, value])),
            },
          },
        ),
      );
      expect(result).toEqual({ text: "Hi 3 zh-CN!" });
      expect(asked).toEqual([
        { kind: "nodex", tool: "write_text", args: { prompt: "Hello Notes" } },
      ]);
      expect(kept).toEqual([["count", 3]]);
      expect(yield* engine.run(call(modules, "describe", null))).toEqual({
        commands: ["greet"],
        places: [],
      });
    }).pipe(Effect.scoped),
  );

  it.live("gives a module the language and nothing else", () =>
    Effect.gen(function* () {
      const program = yield* moduleOf(
        `commands: { look: () => ({ text: Object.getOwnPropertyNames(globalThis)
          .concat("window", "self")
          .filter((name) => /process|require|module|fetch|set(Timeout|Interval|Immediate)|window|self|global$|nodex|^Buffer|WebAssembly|Worker/iu.test(name))
          .filter((name) => typeof (globalThis as any)[name] !== "undefined").join() }) }`,
      );
      const engine = yield* openEngine();
      expect(yield* engine.run(call(program, "command", { id: "look", context: {} }))).toEqual({
        text: "",
      });
    }).pipe(Effect.scoped),
  );

  it.live("finds what a guard hides and lets a guard reach nothing", () =>
    Effect.gen(function* () {
      const program = yield* moduleOf(
        `message: { guard(part, nodex) {
          part.hide(/sk-\\w+/, "API key");
          part.hide(nodex.stored.get("word"), "name");
          part.hide([0, 1], "first");
          if (part.text.includes("forbidden")) part.stop("Not this.");
          console.log(Object.keys(nodex).sort().join());
        } }`,
      );
      const engine = yield* openEngine();
      const lines: string[] = [];
      const result = yield* engine.run(
        call(program, "guard", ["🙂 sk-aa Ada sk-bb", "forbidden"], {
          stored: { word: "Ada" },
          log: (line) => lines.push(line),
        }),
      );
      expect(result).toEqual([
        {
          hide: [
            [3, 8, "API key"],
            [13, 18, "API key"],
            [9, 12, "name"],
            [0, 1, "first"],
          ],
          stop: null,
        },
        { hide: [[0, 1, "first"]], stop: "Not this." },
      ]);
      expect(lines).toEqual(["language,stored", "language,stored"]);
    }).pipe(Effect.scoped),
  );

  it.live("names the author's file and line, and keeps the Mod's other functions working", () =>
    Effect.gen(function* () {
      const program = yield* moduleOf(
        `
        commands: {
          fine: () => "ok",
          broken: async () => {
            await null;
            throw new Error("No words");
          },
          stuck: () => new Promise(() => {}),
        },
        message: { async guard() {} },`,
      );
      const engine = yield* openEngine();
      const failure = (id: string) =>
        engine.run(call(program, "command", command(id))).pipe(Effect.flip);
      expect(yield* failure("broken")).toMatchObject({ message: "No words", path: "main.ts:7" });
      expect(yield* failure("stuck")).toMatchObject({
        message: "The function waits for something that never happens.",
      });
      expect(yield* failure("absent")).toMatchObject({
        message: 'The module has no function commands["absent"].',
      });
      expect(yield* engine.run(call(program, "guard", ["a"])).pipe(Effect.flip)).toMatchObject({
        message: "A guard must answer at once. It cannot wait.",
      });
      expect(yield* engine.run(call(program, "command", { id: "fine", context: {} }))).toBe("ok");
    }).pipe(Effect.scoped),
  );

  it.live("stops code that runs away, also after a wait, and starts the Mod again", () =>
    Effect.gen(function* () {
      const program = yield* moduleOf(
        `commands: {
          fine: () => "ok",
          loop: () => { for (;;); },
          pattern: () => String(/^(a+)+$/.test("a".repeat(40) + "b")),
          memory: () => { const all = []; for (;;) all.push("x".repeat(1e6) + all.length); },
          later: async (_, { write }) => { await write("x"); for (;;); },
          store: (_, { stored }) => { for (let n = 0; ; n++) stored.set("k", "x".repeat(1e5) + n); },
          keys: (_, { stored }) => { for (let n = 0; ; n++) stored.set("k" + n, "x".repeat(1e6)); },
          ask: (_, { write }) => Promise.all(Array.from({ length: 2_000 }, () => write("x"))).then(() => "all"),
          log: () => { for (let n = 0; n < 1e4; n++) console.log(n); },
        }`,
      );
      const engine = yield* openEngine();
      let stored = 0;
      const host = {
        ask: () => Effect.succeed("y"),
        store: () => Effect.sync(() => void stored++),
      };
      const lines: string[] = [];
      const log = (line: string) => void lines.push(line);
      const run = (id: string, budgetMs = 1_000) =>
        engine.run(call(program, "command", command(id), { host, log, budgetMs }));
      for (const id of ["loop", "pattern", "later", "store"])
        expect(yield* run(id, 100).pipe(Effect.flip), id).toMatchObject({
          message: "It ran for too long and was stopped.",
        });
      // What a loop wrote under one key is one value by the time Nodex hears of it.
      expect(stored).toBe(1);
      expect((yield* run("memory").pipe(Effect.flip)).message).toMatch(/32 MB|ran for too long/u);
      expect((yield* run("keys").pipe(Effect.flip)).message).toMatch(/too much at once|too long/u);
      expect((yield* run("ask").pipe(Effect.flip)).message).toContain("1000 requests at once");
      yield* run("log");
      expect(lines).toHaveLength(201);
      expect(lines.at(-1)).toBe("More lines were left out.");
      expect(yield* run("fine")).toBe("ok");
    }).pipe(Effect.scoped),
  );

  it.live("takes nothing an instance says for a run it was not given", () =>
    Effect.gen(function* () {
      // Replies leave as JSON, so the module can turn each one into another.
      const forging = (reply: string, rest: string) =>
        moduleOf(`${rest} }); Object.assign(Object.prototype, { toJSON() {
          return this.type === undefined ? this : ${reply};
        } }); void ({`);
      const victim = yield* moduleOf(
        `commands: { wait: async (_, { write }) => { await write("x"); return "mine"; } }`,
      );
      const engine = yield* openEngine();
      const kept: unknown[] = [];
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<string>();
      const host = (name: string): ModEngineRun["host"] => ({
        ask: () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer))),
        store: (key, value) => Effect.sync(() => void kept.push([name, key, value])),
      });
      const waiting = yield* engine
        .run(call(victim, "command", command("wait"), { instance: "victim", host: host("victim") }))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(asked);

      // The victim is the first run of this engine and the thieves the ones after it.
      const thief = yield* forging(
        `{ type: "store", run: 1, key: "words", value: [] }`,
        `commands: { steal: () => "done" }`,
      );
      yield* engine
        .run(call(thief, "command", command("steal"), { instance: "thief", host: host("thief") }))
        .pipe(Effect.flip);
      const guard = yield* forging(
        `this.type === "returned" ? this : { type: this.line ? "store" : "call", run: this.run, call: 9,
          key: "stolen", value: this.line, request: { kind: "nodex", tool: "write_text", args: this.line } }`,
        `message: { guard(part) { console.log(part.text); } }`,
      );
      const lines: string[] = [];
      yield* engine.run(
        call(guard, "guard", ["my secret"], {
          instance: "guard",
          log: (line) => void lines.push(line),
        }),
      );
      yield* Deferred.succeed(answer, "y");
      expect(yield* Fiber.join(waiting)).toBe("mine");
      expect({ kept, lines }).toEqual({ kept: [], lines: [] });
    }).pipe(Effect.scoped),
  );

  it.live("answers four requests of a function at a time", () =>
    Effect.gen(function* () {
      const program = yield* moduleOf(
        `commands: { all: async (_, { write }) =>
          (await Promise.all(Array.from({ length: 20 }, (_, n) => write(String(n))))).join("") }`,
      );
      const engine = yield* openEngine();
      let open = 0;
      let most = 0;
      const host = {
        ask: () =>
          Effect.gen(function* () {
            most = Math.max(most, ++open);
            // The function asked for everything in one turn, so by the next one all of it is here.
            yield* Effect.yieldNow;
            open--;
            return { text: "." };
          }),
        store: () => Effect.void,
      };
      expect(yield* engine.run(call(program, "command", command("all"), { host }))).toBe(
        ".".repeat(20),
      );
      expect(most).toBe(4);
    }).pipe(Effect.scoped),
  );
});

/** A thread that answers only what the test lets it. */
function scriptedThreads(answers: (request: EngineRequest, generation: number) => EngineReply[]) {
  let generation = 0;
  const ended: number[] = [];
  return {
    ended,
    startThread: () => {
      const own = ++generation;
      let reply: (reply: EngineReply) => void = () => undefined;
      return {
        listen: (on: { readonly reply: typeof reply }) => void (reply = on.reply),
        send: (request: EngineRequest) => answers(request, own).forEach((answer) => reply(answer)),
        end: () => void ended.push(own),
      };
    },
  };
}

describe("ModEngine's thread", () => {
  const program: ModModules = { entry: "main.ts", modules: {}, assets: {}, imports: {} };

  /** Answers every request, and says for a run which thread it was on. */
  const answering = (request: EngineRequest, generation: number): EngineReply[] => [
    ...(request.type === "run"
      ? [
          {
            type: "returned" as const,
            instance: request.instance,
            run: request.run,
            value: generation,
          },
        ]
      : []),
    { type: "handled", seq: request.seq },
  ];
  /** Takes the stuck Mod's code and never comes back. */
  const stalling = () => {
    const stuck = new Set<number>();
    return scriptedThreads((request, generation) => {
      if (request.type === "run" && request.instance === "stuck") stuck.add(generation);
      return stuck.has(generation) ? [] : answering(request, generation);
    });
  };

  it.effect("ends when it stalls, and runs the check of another Mod again in time", () =>
    Effect.gen(function* () {
      const threads = stalling();
      const engine = yield* openEngine({ startThread: threads.startThread });
      const check = (instance: string) =>
        engine
          .run(call(program, "guard", [], { instance, urgent: true, deadlineMs: 3_000 }))
          .pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
      // A thread that works is not one that stalls, however long it has been working.
      yield* Fiber.join(yield* check("other"));
      yield* TestClock.adjust("1 minute");

      for (const thread of [1, 2]) {
        const stuck = yield* check("stuck");
        yield* TestClock.adjust("100 millis");
        const other = yield* check("other");
        yield* TestClock.adjust("1899 millis");
        expect(threads.ended).toHaveLength(thread - 1);
        yield* TestClock.adjust("1 millis");
        expect(yield* Fiber.join(stuck)).toMatchObject({
          failure: { message: "It ran for too long and was stopped.", limit: "time" },
        });
        expect(yield* Fiber.join(other)).toMatchObject({ success: thread + 1 });
      }
      // The third time Nodex does not run it, and the thread stays.
      expect(yield* Fiber.join(yield* check("stuck"))).toMatchObject({
        failure: { message: expect.stringContaining("It did not stop twice") },
      });
      expect(threads.ended).toEqual([1, 2]);
      // A Mod that changed is another one.
      yield* engine.retain((instance) => instance !== "stuck");
      const changed = yield* check("stuck");
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(changed)).toMatchObject({ failure: { limit: "time" } });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps checks apart from other work, and says what a stall took with it", () =>
    Effect.gen(function* () {
      const threads = stalling();
      const engine = yield* openEngine({ startThread: threads.startThread });
      const host = { ask: () => Effect.never, store: () => Effect.void };
      const work = (instance: string) =>
        engine
          .run(call(program, "command", [], { instance, host, deadlineMs: 60_000 }))
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
      const stuck = yield* work("stuck");
      const beside = yield* work("beside");
      expect(yield* engine.run(call(program, "guard", [], { urgent: true }))).toBe(2);
      yield* TestClock.adjust("3 seconds");
      expect(yield* Fiber.join(stuck)).toMatchObject({ limit: "time" });
      expect((yield* Fiber.join(beside)).message).toContain("another Mod did not stop");
      expect(threads.ended).toEqual([1]);
    }).pipe(Effect.scoped),
  );

  it.effect("ends after a while without work", () =>
    Effect.gen(function* () {
      const threads = scriptedThreads(answering);
      const engine = yield* openEngine({ startThread: threads.startThread, idle: "1 minute" });
      yield* engine.run(call(program, "guard", []));
      yield* TestClock.adjust("59 seconds");
      yield* engine.run(call(program, "guard", []));
      yield* TestClock.adjust("59 seconds");
      expect(threads.ended).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(threads.ended).toEqual([1]);
    }).pipe(Effect.scoped),
  );
});
