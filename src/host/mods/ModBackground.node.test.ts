import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { ModAuthoring } from "../../main/mods/ModAuthoring";
import { make as makeModTrial } from "../../main/mods/ModTrial";
import { makeModRegistryNode } from "../../main/platform/node/ModRegistryNode";
import { PORTABLE_1_0_MANIFEST_SCHEMA } from "../../shared/agent-plugins/portable-1.0.0";
import type { ModWatchEvent } from "../../shared/mods/watch";
import type { PluginProjectScope } from "../../shared/agent-plugins/session-plugins";
import { MOD_MANIFEST_PATH } from "../../shared/mods/manifest";
import { modId } from "../../shared/mods/registry";
import { ModBackground } from "./ModBackground";
import { ModEngine } from "./ModEngine";
import { inProcessEngineThread } from "./ModEngine.testkit";
import { inspectModMain } from "./ModMainInspection";
import { ModMessages, type ModMessageCheckInput } from "./ModMessages";
import { live as modMessagesLive } from "./ModMessagesLive";
import { makeModRegistry } from "./ModRegistry";
import { makeModStorage, ModStorage } from "./ModStorage";
import { ModWatchEvents } from "./ModWatchEvents";
import { live as modWatchersLive } from "./ModWatchers";

const spaceId = "space";
const example = (name: string) =>
  fileURLToPath(new URL(`../../../packages/mod/examples/${name}/`, import.meta.url));
/** Built here so that nothing in this file looks like a real key. */
const apiKey = ["sk", "a1b2c3d4".repeat(3)].join("-");

/** Installs Mods in a new home and answers messages the way a running Nodex does. */
const openNodex = Effect.fnUntraced(function* (
  scopes: Readonly<Record<string, PluginProjectScope>> = {},
) {
  const home = yield* Effect.acquireRelease(
    Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "nodex-mod-messages-")))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const engine = yield* ModEngine;
  const registry = yield* makeModRegistry(home, {
    ...makeModRegistryNode(process.env, process.platform),
    inspectMain: inspectModMain(engine),
  });
  const storage = yield* makeModStorage(registry);
  const services = yield* Layer.build(
    modMessagesLive.pipe(
      Layer.provideMerge(
        ModBackground.live({
          registry,
          scopes: Effect.succeed(scopes),
          spaceId,
          language: () => "en",
        }),
      ),
      Layer.provide(Layer.succeed(ModStorage, storage)),
    ),
  );
  const { background, messages } = yield* Effect.all({
    background: ModBackground,
    messages: ModMessages,
  }).pipe(Effect.provide(services));
  const developFolder = Effect.fnUntraced(function* (folder: string) {
    const { diagnostics } = yield* registry.develop(folder);
    expect(diagnostics.messages).toEqual([]);
  });
  return {
    home,
    services,
    registry,
    storage,
    background,
    messages,
    developExample: Effect.fnUntraced(function* (name: string) {
      const folder = join(home, "sources", name);
      yield* Effect.promise(() => cp(example(name), folder, { recursive: true }));
      yield* developFolder(folder);
    }),
    /** A Mod that is one `message` part. */
    develop: Effect.fnUntraced(function* (name: string, message: object, source: string) {
      const folder = join(home, "sources", name);
      const files = {
        "plugin.json": JSON.stringify({
          $schema: PORTABLE_1_0_MANIFEST_SCHEMA,
          name,
          description: name,
        }),
        [MOD_MANIFEST_PATH]: JSON.stringify({
          version: 1,
          displayName: name,
          main: "./main.ts",
          nodex: ["write_text"],
          message,
        }),
        "main.ts": `import { defineMod } from "@nodex/mod";\nexport default defineMod({ message: {\n${source}\n} });`,
      };
      yield* Effect.promise(async () => {
        for (const [path, text] of Object.entries(files)) {
          await mkdir(dirname(join(folder, path)), { recursive: true });
          await writeFile(join(folder, path), text);
        }
      });
      yield* developFolder(folder);
    }),
  };
});

const message = (text: string, more: Partial<ModMessageCheckInput> = {}): ModMessageCheckInput => ({
  projectId: null,
  from: "person",
  without: [],
  rewritable: true,
  text,
  parts: [],
  ...more,
});
const nodex = <A, E>(use: Effect.Effect<A, E, ModEngine | import("effect/Scope").Scope>) =>
  use.pipe(Effect.scoped, Effect.provide(ModEngine.live({ startThread: inProcessEngineThread })));

it.live("hides what a guard names in every part, by what its view stored", () =>
  nodex(
    Effect.gen(function* () {
      const { developExample, storage, messages } = yield* openNodex();
      yield* developExample("keep-out");
      const keepOut = { modId: modId("keep-out"), name: "Keep Out" };
      yield* storage.write({ modId: keepOut.modId, spaceId }, "words", ["Project Heron"]);

      expect(
        yield* messages.check(
          message(`Use ${apiKey} for Project Heron`, {
            parts: ["write to ana@example.com and bo@example.com", "nothing here"],
          }),
        ),
      ).toEqual({
        text: "Use [API key hidden] for [private word hidden]",
        parts: ["write to [email hidden] and [email hidden]", "nothing here"],
        mods: {
          changes: [
            {
              ...keepOut,
              kind: "hid",
              hidden: [
                { label: "API key", count: 1 },
                { label: "private word", count: 1 },
                { label: "email", count: 2 },
              ],
            },
          ],
        },
      });
      // Its words are only for the person's messages, and the person can leave it out of one.
      const mail = "ana@example.com";
      expect(yield* messages.check(message(mail, { from: "agent" }))).toEqual({
        text: mail,
        parts: [],
      });
      expect(yield* messages.check(message(mail, { without: [keepOut.modId] }))).toEqual({
        text: mail,
        parts: [],
      });
    }),
  ),
);

it.live("shows every guard the same words, whatever another one hides in them", () =>
  nodex(
    Effect.gen(function* () {
      const { develop, messages } = yield* openNodex();
      const mod = (name: string) => ({ modId: modId(name), name });
      // By name, the first cuts into what the second recognizes only as a whole.
      yield* develop(
        "first",
        { guard: ["prefix"] },
        `guard(part) { part.hide("pre", "prefix"); },`,
      );
      yield* develop(
        "second",
        { guard: ["token"] },
        `guard(part) {
           part.hide(/token=pre-\\S+/, "token");
           if (part.text.includes("pre-stop")) part.stop("Not this one.");
         },`,
      );
      expect(yield* messages.check(message("pre: use token=pre-rest now"))).toEqual({
        text: "[prefix hidden]: use [token hidden] now",
        parts: [],
        mods: {
          changes: [
            { ...mod("first"), kind: "hid", hidden: [{ label: "prefix", count: 1 }] },
            { ...mod("second"), kind: "hid", hidden: [{ label: "token", count: 1 }] },
          ],
        },
      });
      expect(yield* messages.check(message("pre-stop")).pipe(Effect.flip)).toMatchObject({
        heldBy: [mod("second")],
      });
    }),
  ),
);

it.live("keeps a message when a guard stops it, breaks or cannot be read", () =>
  nodex(
    Effect.gen(function* () {
      const { home, registry, develop, messages } = yield* openNodex();
      yield* develop(
        "strict",
        { guard: ["secret"], from: ["automations"] },
        `guard(part) {
           if (part.text.includes("stop")) part.stop("Not this one.");
           if (part.text.includes("loop")) for (;;);
           if (part.text.includes("other")) part.hide("other", "undeclared");
         },`,
      );
      const strict = { modId: modId("strict"), name: "strict" };
      const held = (text: string) => messages.check(message(text)).pipe(Effect.flip);
      expect(yield* held("please stop")).toMatchObject({
        message: "strict: Not this one.",
        heldBy: [strict],
      });
      expect(yield* held("loop")).toMatchObject({
        message: "strict could not check the message: It took too long.",
      });
      expect(yield* held("other")).toMatchObject({
        message: "strict could not check the message: Its code has a mistake.",
      });
      // The next message starts with a working engine again.
      expect(yield* messages.check(message("fine"))).toEqual({ text: "fine", parts: [] });

      // Neither a mistake in its manifest nor a folder that went away ends the check.
      const source = join(home, "sources", "strict");
      const afterwards = (change: () => Promise<void>) =>
        Effect.gen(function* () {
          const read = yield* registry.changes.pipe(
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* Effect.promise(change);
          yield* Fiber.join(read);
          return yield* held("fine");
        });
      const unreadable = {
        message: "strict could not check the message: Nodex cannot read its files.",
        heldBy: [strict],
      };
      expect(
        yield* afterwards(() => writeFile(join(source, MOD_MANIFEST_PATH), "{")),
      ).toMatchObject(unreadable);
      expect(yield* afterwards(() => rm(source, { recursive: true }))).toMatchObject(unreadable);

      // It still checks the senders it asked for, and no other Mod's words get past it.
      expect(
        yield* messages.check(message("fine", { from: "automation" })).pipe(Effect.flip),
      ).toMatchObject(unreadable);
      expect(yield* messages.check(message("fine", { from: "agent" }))).toMatchObject({
        text: "fine",
      });
      const rewriter = { modId: modId("rewriter"), name: "rewriter" };
      expect(
        yield* messages.rewrite({ ...message("fine"), messageId: "one", rewriting: [rewriter] }),
      ).toEqual({
        text: "fine",
        notes: [],
        changes: [{ ...rewriter, kind: "skipped", reason: unreadable.message }],
      });
    }),
  ),
);

it.live("keeps what a guard read out of its trials and its diagnostics", () =>
  nodex(
    Effect.gen(function* () {
      const { develop, registry, background, messages } = yield* openNodex();
      yield* develop(
        "chatty",
        { guard: ["word"] },
        `guard(part) {
           const seen = ((globalThis as any).seen ??= []);
           seen.push(part.text);
           throw new Error(seen.join());
         },`,
      );
      expect(yield* messages.check(message("my secret")).pipe(Effect.flip)).toMatchObject({
        message: "chatty could not check the message: Its code has a mistake.",
      });
      const [mod] = yield* background.all;
      const problems: unknown[] = [];
      const trial = { problem: (problem: unknown) => void problems.push(problem) };
      yield* background
        .run(mod!, "guard", ["a sample"], { projectId: null, cause: "event", trial })
        .pipe(Effect.flip);
      expect(problems).toEqual([{ path: "main.ts:6", message: "a sample" }]);
      expect((yield* registry.readPackage(mod!.id))?.diagnostics?.messages).toEqual([
        {
          path: "main.ts:6",
          message: "message.guard failed. Try it with a sample message to see why.",
          ran: true,
        },
      ]);
    }),
  ),
);

it.live("holds messages while a guard's stored values are damaged, and lets a person go on", () =>
  nodex(
    Effect.gen(function* () {
      const { home, developExample, background, storage, messages } = yield* openNodex();
      const file = `${createHash("sha256").update(spaceId).digest("hex").slice(0, 32)}.json`;
      for (const name of ["keep-out", "done-today"]) {
        yield* developExample(name);
        yield* Effect.promise(async () => {
          const folder = join(home, "mods", "storage", name);
          await mkdir(folder, { recursive: true });
          await writeFile(join(folder, file), '{"words":["Her');
        });
      }
      const unread = "Nodex could not read what the Mod stored.";
      expect(yield* messages.check(message("About Heron")).pipe(Effect.flip)).toMatchObject({
        message: `Keep Out could not check the message: ${unread}`,
      });
      yield* storage.write({ modId: modId("keep-out"), spaceId }, "words", ["Heron"]);
      expect(yield* messages.check(message("About Heron"))).toMatchObject({
        text: "About [private word hidden]",
      });

      const doneToday = (yield* background.all).find(({ id }) => id === modId("done-today"))!;
      const chat = { id: "a", title: "Ship it", projectId: null };
      expect(
        yield* background
          .run(doneToday, "chats", { type: "finished", chat }, { projectId: null, cause: "event" })
          .pipe(Effect.flip),
      ).toMatchObject({ message: unread });
      expect(
        yield* background.run(
          doneToday,
          "command",
          { id: "write-up", context: {} },
          { projectId: null, cause: "person" },
        ),
      ).toEqual({ text: "No chat has finished today." });
    }),
  ),
);

it.live("sees what its view stores while it waits, and does not write over it", () =>
  nodex(
    Effect.gen(function* () {
      const { develop, background, storage } = yield* openNodex();
      yield* develop(
        "patient",
        { rewrite: true },
        `async rewrite(_, { write, stored }) {
           const before = stored.get("words");
           stored.set("mine", 1);
           await write("x");
           stored.set("seen", [before, stored.get("words"), stored.get("mine")]);
         },`,
      );
      const patient = { modId: modId("patient"), spaceId };
      yield* storage.write(patient, "words", ["old"], "view");
      yield* background.connect({
        callNodex: () =>
          storage.write(patient, "words", ["new"], "view").pipe(Effect.as({ text: "y" })),
        callServer: () => Effect.die("No server in this test"),
      });
      const [mod] = yield* background.all;
      yield* background.run(
        mod!,
        "rewrite",
        { text: "words" },
        { projectId: null, cause: "person" },
      );
      expect((yield* storage.read(patient)).values).toEqual({
        words: ["new"],
        mine: 1,
        seen: [["old"], ["new"], 1],
      });
    }),
  ),
);

it.live("sends the checked words when a rewrite fails, loses a link or brings a secret back", () =>
  nodex(
    Effect.gen(function* () {
      const { develop, developExample, background, messages } = yield* openNodex();
      yield* developExample("keep-out");
      yield* develop(
        "rewriter",
        { rewrite: true },
        `async rewrite({ text }, { write }) {
           if (text.includes("nothing")) return;
           if (text.includes("note")) return { note: "Ask ana@example.com" };
           return { text: await write(text) };
         },`,
      );
      const rewriter = { modId: modId("rewriter"), name: "rewriter" };
      let answer: Effect.Effect<unknown, { readonly message: string }>;
      yield* background.connect({
        callNodex: () => answer,
        callServer: () => Effect.die("No server in this test"),
      });
      const rewrite = (text: string, written = "") => {
        answer = Effect.succeed({ text: written });
        return messages.rewrite({ ...message(text), messageId: "one", rewriting: [rewriter] });
      };

      const checked = yield* messages.check(message("Lies [Plan](nodex://pages/1)"));
      expect(checked.mods).toEqual({ changes: [], rewriting: [rewriter] });
      expect(yield* rewrite(checked.text, "Read [Plan](nodex://pages/1)")).toEqual({
        text: "Read [Plan](nodex://pages/1)",
        notes: [],
        changes: [{ ...rewriter, kind: "rewrote" }],
      });
      const skipped = (reason: string) => ({
        text: checked.text,
        notes: [],
        changes: [{ ...rewriter, kind: "skipped", reason }],
      });
      expect(yield* rewrite(checked.text, "Read the plan")).toEqual(
        skipped("It lost a link or mention: nodex://pages/1"),
      );
      expect(yield* rewrite(checked.text, " ")).toEqual(skipped("It left no words."));
      expect(yield* rewrite("nothing to do")).toEqual({
        text: "nothing to do",
        notes: [],
        changes: [],
      });

      // Guards read what a rewrite wrote before the Agent does.
      const { text, notes, changes } = yield* rewrite("add a note");
      expect({ text, notes }).toEqual({
        text: "add a note",
        notes: [{ ...rewriter, text: "Ask [email hidden]" }],
      });
      expect(changes.map(({ name, kind }) => [name, kind])).toEqual([
        ["rewriter", "noted"],
        ["Keep Out", "hid"],
      ]);

      // The person does not have to wait for it.
      const asked = yield* Deferred.make<void>();
      const waiting = yield* Effect.gen(function* () {
        answer = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never));
        return yield* messages.rewrite({
          ...message(checked.text),
          messageId: "slow",
          rewriting: [rewriter],
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(asked);
      yield* messages.skipRewrite("slow");
      expect(yield* Fiber.join(waiting)).toEqual(skipped("You sent it without the change."));
      // Nor for one that has yet to begin, such as while the chat's worktree is made.
      yield* messages.skipRewrite("later");
      expect(
        yield* messages.rewrite({
          ...message(checked.text),
          messageId: "later",
          rewriting: [rewriter],
        }),
      ).toEqual(skipped("You sent it without the change."));
    }),
  ),
);

it.live("previews a message without keeping anything, in the Projects a Mod applies to", () =>
  nodex(
    Effect.gen(function* () {
      const counter = modId("counter");
      const { develop, storage, messages } = yield* openNodex({
        [counter]: { kind: "projects", projectIds: ["mine"] },
      });
      yield* develop(
        "counter",
        { guard: ["digit"], rewrite: true },
        `guard(part) { part.hide(/\\d/, "digit"); },
         rewrite({ text }, { stored }) {
           const seen = (stored.get("seen") ?? 0) + 1;
           stored.set("seen", seen);
           return { text: text + " (" + "I".repeat(seen) + ")" };
         },`,
      );
      const words = { projectId: "mine", text: "Room 7", withoutMods: [] };
      const ready = { status: "ready", text: "Room [digit hidden] (I)", notes: [] };
      expect(yield* messages.preview(words)).toMatchObject(ready);
      expect(yield* messages.preview(words)).toMatchObject(ready);
      expect((yield* storage.read({ modId: counter, spaceId })).values).toEqual({});
      expect(yield* messages.list("mine")).toEqual([
        { id: counter, name: "counter", hides: ["digit"], rewrites: true },
      ]);
      expect(yield* messages.list("another")).toEqual([]);
      expect(yield* messages.preview({ ...words, projectId: "another" })).toMatchObject({
        text: "Room 7",
        changes: [],
      });
    }),
  ),
);

it.live("tells a Mod what happened one thing at a time, and only while it watches", () =>
  nodex(
    Effect.gen(function* () {
      const doneToday = { modId: modId("done-today"), spaceId };
      const { developExample, registry, storage, services } = yield* openNodex();
      const happened = yield* PubSub.unbounded<ModWatchEvent>();
      const followed = yield* PubSub.unbounded<string>();
      const following = yield* PubSub.subscribe(followed);
      const say = (type: string) => PubSub.publish(followed, type);
      const chats = Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* PubSub.subscribe(happened);
          yield* Effect.acquireRelease(say("chats"), () => say("chats ended"));
          return Stream.fromSubscription(events);
        }),
      );
      yield* Layer.build(
        modWatchersLive.pipe(
          Layer.provide(
            Layer.succeed(ModWatchEvents, {
              events: (watch) => (watch === "chats" ? chats : Stream.fromEffect(say(watch))),
            } as ModWatchEvents["Service"]),
          ),
          Layer.provide(Layer.succeedContext(services)),
        ),
      );
      yield* developExample("done-today");
      expect(yield* PubSub.take(following)).toBe("chats");

      const kept = yield* storage.changes.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped({ startImmediately: true }),
      );
      const tell = (type: "started" | "finished" | "failed", id: string) =>
        PubSub.publish(happened, {
          watch: "chats",
          type,
          chat: { id, title: `Chat ${id}`, projectId: null },
          spaceId,
        });
      yield* tell("started", "a");
      yield* tell("finished", "a");
      yield* tell("failed", "b");
      yield* Fiber.join(kept);
      expect((yield* storage.read(doneToday)).values).toMatchObject({
        chats: [
          { id: "b", title: "Chat b", failed: true },
          { id: "a", failed: false },
        ],
      });

      yield* registry.setEnabled(doneToday.modId, false);
      expect(yield* PubSub.take(following)).toBe("chats ended");
    }),
  ),
);

it.live("tries a Developing Mod without sending or keeping anything", () =>
  nodex(
    Effect.gen(function* () {
      const { developExample, background, registry, storage, services } = yield* openNodex();
      for (const name of ["keep-out", "in-english", "done-today"]) yield* developExample(name);
      const asked: unknown[] = [];
      yield* background.connect({
        callNodex: ({ mod, cause }, _tool, args) =>
          Effect.sync(() => {
            asked.push([mod.name, cause, args]);
            return { text: "Fix [login.ts](/src/login.ts)" };
          }),
        callServer: () => Effect.die("No server in this test"),
      });
      const attempt = yield* makeModTrial.pipe(
        Effect.provide(services),
        Effect.provideService(ModAuthoring, {
          list: registry.list.pipe(
            Effect.map((records) =>
              records.map((record) => ({ record, package: null, diagnostics: null })),
            ),
          ),
        } as unknown as ModAuthoring["Service"]),
      );
      if (!attempt) throw new Error("Nothing to try with");

      expect(
        yield* attempt({
          id: modId("keep-out"),
          message: "Ask ana@example.com about Heron",
          stored: { emails: false, words: ["Heron"] },
        }),
      ).toMatchObject({
        result: { status: "ready", text: "Ask ana@example.com about [private word hidden]" },
        problems: [],
      });
      expect(
        yield* attempt({ id: modId("in-english"), message: "修复 [login.ts](/src/login.ts)" }),
      ).toMatchObject({
        result: {
          text: "Fix [login.ts](/src/login.ts)",
          changes: [{ name: "In English", kind: "rewrote" }],
        },
      });
      expect(asked).toMatchObject([["In English", "person", {}]]);

      const finished = yield* attempt({
        id: modId("done-today"),
        event: { watch: "chats", type: "finished", title: "Ship it" },
      });
      expect(finished.stored).toMatchObject({ chats: [{ title: "Ship it", failed: false }] });
      const command = { id: modId("done-today"), command: "write-up" };
      expect(yield* attempt({ ...command, stored: finished.stored })).toMatchObject({
        result: { open: "today" },
        stored: { writeUp: { text: "Fix [login.ts](/src/login.ts)" } },
      });
      expect(yield* attempt({ ...command, language: "zh-CN" })).toMatchObject({
        result: { text: "今天还没有完成的聊天。" },
      });
      expect((yield* storage.read({ modId: command.id, spaceId })).values).toEqual({});
      expect(
        (yield* attempt({ ...command, command: "other" }).pipe(Effect.flip)).message,
      ).toContain('does not declare a command "other"');
    }),
  ),
);
