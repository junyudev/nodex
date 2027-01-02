import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { JSDOM } from "jsdom";
import { describe, expect } from "vitest";
import { packageFilesNode } from "../../host/agent-plugins/PackageFilesNode";
import { compileModUi, modUiDocument } from "../../host/mods/ModUiBundle";
import { outlineModUi } from "../../shared/mods/ui/outline";
import type { ModUiSurface } from "../../shared/mods/ui/protocol";
import { makeModPreviewRun } from "./ModPreviewRun";

const focus = fileURLToPath(new URL("../../../packages/mod-ui/examples/focus/", import.meta.url));

/** Runs a view's document as a preview does, with a page standing in for its hidden window. */
const preview = (
  root: string,
  source: string,
  surface: ModUiSurface,
  stored: Readonly<Record<string, unknown>> = {},
) =>
  Effect.gen(function* () {
    const compiled = yield* compileModUi(yield* packageFilesNode.open(root), source);
    expect(compiled.problems).toEqual([]);
    const html = yield* modUiDocument(compiled, surface, {});
    let receive: (message: unknown) => void = () => {};
    const host = { postMessage: (message: unknown) => receive(message) };
    let deliver: (message: object) => void = () => {};
    const run = yield* makeModPreviewRun({
      surface,
      context: { theme: "light", locale: "en-US", timeZone: "UTC" },
      stored,
      // The page runs its script before the constructor below returns it.
      send: (message) => Effect.sync(() => queueMicrotask(() => deliver(message))),
    });
    receive = run.receive;
    const { window } = new JSDOM(html, {
      url: "https://mod-view.invalid/",
      runScripts: "dangerously",
      beforeParse: (view) => void Object.defineProperty(view, "parent", { value: host }),
    });
    deliver = (message) => {
      const event = new window.MessageEvent("message", { data: { jsonrpc: "2.0", ...message } });
      Object.defineProperty(event, "source", { value: host });
      window.dispatchEvent(event);
    };
    yield* Effect.addFinalizer(() => Effect.sync(() => window.close()));
    expect(yield* run.settle).toBe(true);
    return { ...run, outline: () => outlineModUi(run.read().tree ?? []) };
  });

describe("a Mod preview", () => {
  it.live("takes the steps a person would and says what it cannot do", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const view = yield* preview(focus, "./ui/today.tsx", "rail");
        expect(view.outline()).toContain('title="Nothing to do yet"');
        // Typing comes before Enter, or the view would add the empty text it still holds.
        const add = { target: "add a task", event: "onSubmit", value: "Write the report" };
        expect(yield* view.perform(add)).toBeNull();
        expect(view.outline()).toContain('<Item title="Write the report"');

        const missing = yield* view.perform({ target: "Fly to the moon" });
        expect(missing).toContain('Nothing called "Fly to the moon"');
        expect(missing).toContain('Item "Write the report"');
        expect(view.read()).toMatchObject({ problems: [], asked: [] });
      }),
    ),
  );

  it.live("starts from sample values and writes down what would reach the person", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-mod-preview-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        yield* Effect.promise(async () => {
          await mkdir(join(root, "ui"));
          await writeFile(
            join(root, "ui/send.tsx"),
            `import { useState } from "react";
            import { Button, Stack, Text, callNodex, copyText, requestAccess, sendMessage, useStored } from "@nodex/mod-ui";
            export default function Send() {
              const [name] = useStored("name", "nobody");
              const [said, say] = useState("");
              const run = async () => {
                await sendMessage("Hello " + name);
                await copyText(name);
                const access = await requestAccess("agent-history");
                await callNodex("get_usage_history").catch((error) => say((access ? "granted " : "refused ") + error.message));
              };
              return <Stack><Button onClick={run}>Run</Button><Text>{said}</Text></Stack>;
            }`,
          );
        });
        const view = yield* preview(root, "./ui/send.tsx", "chat", { name: "Sam" });
        expect(yield* view.perform({ target: "Run" })).toBeNull();
        expect(view.read().asked).toEqual([
          { name: "sendMessage", input: { text: "Hello Sam" } },
          { name: "copyText", input: { text: "Sam" } },
          { name: "requestAccess", input: { access: "agent-history", granted: true } },
        ]);
        expect(view.outline()).toMatch(/refused .*does not read the person’s Nodex data/u);
      }),
    ),
  );
});
