import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { JSDOM } from "jsdom";
import { describe, expect, vi } from "vitest";
import {
  MOD_UI_METHODS,
  type ModUiEvent,
  type ModUiProblem,
  type ModUiRender,
  type ModUiStoredWrite,
} from "../../shared/mods/ui/protocol";
import { readModUiTree, type ModUiNode, type ModUiTree } from "../../shared/mods/ui/tree";
import { packageFilesNode } from "../agent-plugins/PackageFilesNode";
import { compileModUi, modUiDocument } from "./ModUiBundle";

const focus = fileURLToPath(new URL("../../../packages/mod-ui/examples/focus/", import.meta.url));

/** A package with these files, compiled from `source`. */
const compilePackage = (files: Readonly<Record<string, string>>, source: string) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-mod-ui-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    yield* Effect.promise(async () => {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }
    });
    return yield* compileModUi(yield* packageFilesNode.open(root), source);
  });

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** Runs a view's document the way its sandbox does, and answers it the way Nodex does. */
function runView(
  html: string,
  context: Readonly<Record<string, unknown>> = {},
  stored: Record<string, unknown> = {},
) {
  const problems: ModUiProblem[] = [];
  let revision = 0;
  /** Takes a value as Nodex does, which refuses anything called "No". */
  const store = ({ key, value }: ModUiStoredWrite) => {
    if (value === "No") return { error: { code: -32_000, message: "Nodex said no." } };
    stored[key] = value;
    return { result: { revision: ++revision } };
  };
  let tree: ModUiTree = [];
  let ack = 0;
  let seq = 0;
  const host = {
    postMessage(message: Message) {
      if (message.id === undefined || message.method === undefined) return;
      if (message.method === MOD_UI_METHODS.report)
        problems.push(message.params as unknown as ModUiProblem);
      if (message.method === MOD_UI_METHODS.render) {
        const sent = message.params as unknown as ModUiRender;
        const read = readModUiTree(sent.tree, tree);
        if (read.status === "rejected") throw new Error(read.message);
        expect(read.problems).toEqual([]);
        tree = read.tree;
        ack = sent.ack;
      }
      const answer =
        message.method === MOD_UI_METHODS.writeStored
          ? store(message.params as unknown as ModUiStoredWrite)
          : message.method === MOD_UI_METHODS.readStored
            ? { result: { values: { ...stored }, revision } }
            : { result: message.method === "ui/initialize" ? { hostContext: context } : {} };
      queueMicrotask(() => deliver({ id: message.id, ...answer }));
    },
  };
  const { window } = new JSDOM(html, {
    url: "https://mod-view.invalid/",
    runScripts: "dangerously",
    beforeParse: (view) => {
      Object.defineProperty(view, "parent", { value: host });
      // The test runner names a frame by its document. A browser names it by its source URL.
      const prepareStackTrace = (error: Error, frames: readonly NodeJS.CallSite[]) =>
        [error, ...frames.map((frame) => `    at ${String(frame)}`)].join("\n");
      Object.assign(Reflect.get(view, "Error"), { prepareStackTrace });
    },
  });
  function deliver(message: object) {
    const event = new window.MessageEvent("message", { data: { jsonrpc: "2.0", ...message } });
    Object.defineProperty(event, "source", { value: host });
    window.dispatchEvent(event);
  }
  const nodes = (among: ModUiTree = tree): ModUiNode[] =>
    among.flatMap((node) => (typeof node === "string" ? [] : [node, ...nodes(node.children)]));
  const find = (type: string, props: Readonly<Record<string, unknown>> = {}) => {
    const found = nodes().find(
      (node) =>
        node.type === type &&
        Object.entries(props).every(([key, value]) => node.props[key] === value),
    );
    if (!found) throw new Error(`No ${type} ${JSON.stringify(props)}`);
    return found;
  };
  const send = (node: ModUiNode, name: string, value?: string | boolean) => {
    const event: ModUiEvent = {
      seq: ++seq,
      node: node.id,
      name,
      ...(value !== undefined && { value }),
    };
    deliver({ method: MOD_UI_METHODS.event, params: event });
    return event.seq;
  };
  return {
    window,
    problems,
    stored,
    find,
    send,
    /** Another view of the Mod stored a value. */
    storeElsewhere: (key: string, value: unknown) => {
      store({ key, value });
      deliver({ method: MOD_UI_METHODS.storedChanged, params: { key, value, revision } });
    },
    /** Sends what a person did and waits for the tree that took it in. */
    act: async (...args: Parameters<typeof send>) => {
      const sent = send(...args);
      await vi.waitFor(() => expect(ack).toBe(sent));
    },
  };
}

describe("a Mod's native view", () => {
  it.live("runs the package's TypeScript and answers what a person does in it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const compiled = yield* compileModUi(yield* packageFilesNode.open(focus), "./ui/today.tsx");
        expect(compiled.problems).toEqual([]);
        const html = yield* modUiDocument(compiled, "rail", {});
        yield* Effect.promise(async () => {
          const view = runView(html, { locale: "zh-CN" });
          await vi.waitFor(() => view.find("Empty", { title: "还没有任务" }));
          await view.act(view.find("Input"), "onChange", "Write the report");
          await view.act(view.find("Input", { value: "Write the report" }), "onSubmit", "");
          const item = view.find("Item", { title: "Write the report" });
          expect(view.find("Input", { value: "" }).props.onChange).toBe(true);

          // A change elsewhere leaves the row as it was, so Nodex draws only the change.
          await view.act(view.find("Input"), "onChange", "x");
          expect(view.find("Item", { title: "Write the report" })).toBe(item);

          await view.act(view.find("Button", { icon: "play" }), "onClick");
          expect(view.find("Progress").props.max).toBe(25 * 60_000);
          expect(view.find("Item", { selected: true }).props.title).toBe("Write the report");

          expect(Object.keys(view.stored).sort()).toEqual(["tasks", "timer"]);
          expect(view.stored.tasks).toMatchObject([{ title: "Write the report" }]);
          expect(view.problems).toEqual([]);
          view.window.close();
        });
      }),
    ),
  );

  it.live("shares what it stores and gives way to what Nodex kept", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const compiled = yield* compilePackage(
          {
            "view.tsx": [
              'import { Input, Stack, Text, useStored } from "@nodex/mod-ui";',
              "export default function View() {",
              '  const [name, setName] = useStored<string | null>("name", "nobody");',
              '  const [city] = useStored<string | null>("city", "nowhere");',
              "  return (",
              "    <Stack>",
              '      <Input label="Name"',
              '        value={name ?? "nameless"}',
              "        onChange={(next) => setName(next || null)}",
              "      />",
              '      <Text>{city ?? "no city"}</Text>',
              "    </Stack>",
              "  );",
              "}",
            ].join("\n"),
          },
          "view.tsx",
        );
        expect(compiled.problems).toEqual([]);
        const html = yield* modUiDocument(compiled, "rail", {});
        yield* Effect.promise(async () => {
          const view = runView(html, {}, { city: null });
          await vi.waitFor(() => view.find("Input", { value: "nobody" }));
          // A stored null is a value of its own, unlike a key with nothing under it.
          expect(view.find("Text").children).toEqual(["no city"]);

          await view.act(view.find("Input"), "onChange", "Sam");
          await vi.waitFor(() => expect(view.stored.name).toBe("Sam"));
          view.storeElsewhere("name", "Ada");
          await vi.waitFor(() => view.find("Input", { value: "Ada" }));

          view.send(view.find("Input"), "onChange", "No");
          await vi.waitFor(() =>
            expect(view.problems).toEqual([{ message: "Nodex said no.", path: "view.tsx:9" }]),
          );
          await vi.waitFor(() => view.find("Input", { value: "Ada" }));
          expect(view.stored.name).toBe("Ada");
          view.window.close();
        });
      }),
    ),
  );

  it.live("names the author's file and line for each mistake", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const compiled = yield* compilePackage(
          {
            "ui/view.tsx": [
              'import { Text } from "@nodex/mod-ui";',
              'import lodash from "lodash";',
              'import { rows } from "./rows";',
              'import broken from "./broken";',
              "export default () => <Text>{lodash.join(rows, broken)}</Text>;",
            ].join("\n"),
            "ui/broken.ts": "export default 1;\nconst = 2;\n",
          },
          "./ui/view.tsx",
        );
        expect(compiled.problems.map(({ path }) => path)).toEqual([
          "ui/view.tsx:2",
          "ui/view.tsx:3",
          "ui/broken.ts:2",
        ]);
        expect((yield* compilePackage({ "a.txt": "" }, "./ui/view.tsx")).problems).toMatchObject([
          { path: "ui/view.tsx" },
        ]);

        const failing = yield* compilePackage(
          {
            "view.tsx": [
              'import { Button, Stack } from "@nodex/mod-ui";',
              'import { useState } from "react";',
              'import { fail } from "./fail";',
              "export default function View({ page }: { page: { title: string } }) {",
              "  const [broken, setBroken] = useState(false);",
              "  if (broken) fail();",
              "  return (",
              "    <Stack>",
              "      <Button onClick={() => fail()}>{page.title}</Button>",
              '      <Button icon="close" label="Break" onClick={() => setBroken(true)} />',
              "    </Stack>",
              "  );",
              "}",
            ].join("\n"),
            "fail.ts":
              'type Never = never;\n\nexport function fail(): Never {\n  throw new Error("No");\n}\n',
          },
          "view.tsx",
        );
        expect(failing.problems).toEqual([]);
        // Text from a Page cannot end the script it is carried in.
        const title = "</script><script>globalThis.injected = true</script>";
        const html = yield* modUiDocument(failing, "page", {
          page: { id: "page", title, markdown: "" },
        });
        yield* Effect.promise(async () => {
          const view = runView(html);
          await vi.waitFor(() => view.find("Button"));
          expect(view.find("Button").children).toEqual([title]);
          expect(Reflect.get(view.window, "injected")).toBeUndefined();
          await view.act(view.find("Button"), "onClick");
          expect(view.problems).toEqual([{ message: "No", path: "fail.ts:4" }]);
          view.send(view.find("Button", { label: "Break" }), "onClick");
          await vi.waitFor(() =>
            expect(view.problems.at(-1)).toEqual({ message: "No", path: "fail.ts:4", fatal: true }),
          );
          view.window.close();
        });
      }),
    ),
  );
});
