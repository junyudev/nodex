import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { MOD_VIEW_METHODS } from "../../shared/mods/nodex-tools";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import type { ModStoredState, ModStoredValues } from "../../shared/mods/storage";
import { readModUiStep, type ModUiStep } from "../../shared/mods/ui/outline";
import {
  MOD_UI_METHODS,
  MOD_UI_NEEDS_ACTION,
  type ModUiEvent,
  type ModUiSurface,
} from "../../shared/mods/ui/protocol";
import { readModUiTree, type ModUiTree } from "../../shared/mods/ui/tree";

/**
 * Nodex's end of a preview: answers a native view that runs for its author instead of a person.
 * The view gets its Mod's own tools, and everything that would reach the person's computer, chats
 * or private data is written down instead of done.
 */

/** Long enough for a view to answer and load, and for a broken one not to hold its author up. */
const SETTLE_LIMIT_MS = 6_000;
const QUIET_MS = 200;
const POLL_MS = 40;

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface Refusal {
  readonly message: string;
}
const refuse = (message: string) => Effect.fail<Refusal>({ message });

const messageText = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
        .join("\n")
    : "";

/** Something the view asked Nodex to do, by the name its author calls it. */
export interface ModPreviewAsk {
  readonly name: string;
  readonly input: Json;
}

export interface ModPreviewRunOptions {
  readonly surface: ModUiSurface;
  readonly context: {
    readonly theme: "light" | "dark";
    readonly locale: string;
    readonly timeZone: string;
  };
  /** What `useStored` finds. The preview keeps its changes only for as long as it runs. */
  readonly stored?: ModStoredValues;
  /** The sample file the view is open for. */
  readonly file?: { readonly resourceUri: string; readonly text: string };
  readonly callTool?: (name: string, args: Json) => Effect.Effect<CallToolResult, Refusal>;
  /** Delivers a message to the view. */
  readonly send: (message: Json) => Effect.Effect<void>;
}

export const makeModPreviewRun = Effect.fnUntraced(function* ({
  surface,
  context,
  stored = {},
  file,
  callTool,
  send,
}: ModPreviewRunOptions) {
  const answers = yield* FiberSet.make();
  const fork = yield* FiberSet.runtime(answers)();
  const problems = new Map<string, ModDiagnosticMessage>();
  const asked: ModPreviewAsk[] = [];
  let tree: ModUiTree | null = null;
  let failed = false;
  let sent = 0;
  let acknowledged = 0;
  let pending = 0;
  let written = 0;
  let lastChange = yield* Clock.currentTimeMillis;

  const addProblem = (problem: ModDiagnosticMessage) =>
    problems.set(`${problem.path}\n${problem.message}`, problem);
  const ask = (name: string, input: Json, answer: Json = {}) =>
    Effect.sync(() => {
      asked.push({ name, input });
      return answer;
    });

  const answer = (method: string, params: Json): Effect.Effect<unknown, Refusal> => {
    switch (method) {
      case "ui/initialize":
        return Effect.succeed({ hostContext: context });
      case MOD_UI_METHODS.render:
        return Effect.sync(() => {
          const read = readModUiTree(params.tree, tree ?? []);
          if (read.status === "rejected") addProblem({ path: "", message: read.message });
          else {
            for (const message of read.problems) addProblem({ path: "", message });
            tree = read.tree;
          }
          if (typeof params.ack === "number") acknowledged = params.ack;
          return {};
        });
      case MOD_UI_METHODS.report:
        return Effect.sync(() => {
          const { message, path, fatal } = params;
          addProblem({
            path: typeof path === "string" ? path : "",
            message: String(message).slice(0, 4_000),
          });
          if (fatal === true) failed = true;
          return {};
        });
      case MOD_UI_METHODS.readStored:
        return Effect.succeed({ values: stored, revision: written } satisfies ModStoredState);
      case MOD_UI_METHODS.writeStored:
        // Nothing else shares these values, so the view's own copy is the only one.
        return Effect.sync(() => ({ revision: ++written }));
      case "tools/call":
        return callTool
          ? callTool(String(params.name), isRecord(params.arguments) ? params.arguments : {})
          : refuse("The view declares no server.");
      case MOD_VIEW_METHODS.callNodexTool:
        return refuse("A preview does not read the person’s Nodex data.");
      case MOD_VIEW_METHODS.setAccess:
        return ask("requestAccess", params, { access: "denied" });
      case MOD_VIEW_METHODS.showToast:
        return ask("toast", params);
      case MOD_VIEW_METHODS.writeClipboard:
        return ask("copyText", params);
      case MOD_VIEW_METHODS.saveFile:
        return ask("saveFile", params, { status: "saved" });
      case "ui/open-link":
        return sent > 0 ? ask("openLink", params) : refuse(MOD_UI_NEEDS_ACTION);
      case MOD_VIEW_METHODS.startChat:
        return sent > 0 ? ask("startChat", params) : refuse(MOD_UI_NEEDS_ACTION);
      case "ui/message":
        if (surface !== "chat") return refuse("sendMessage needs a view beside a chat.");
        return sent > 0
          ? ask("sendMessage", { text: messageText(params.content) })
          : refuse(MOD_UI_NEEDS_ACTION);
      case "resources/read":
        return file && params.uri === file.resourceUri
          ? Effect.succeed({ contents: [{ uri: file.resourceUri, text: file.text }] })
          : refuse("The view is open for no such file.");
      case "resources/subscribe":
      case "resources/unsubscribe":
        return Effect.succeed({});
      default:
        return refuse(`Nodex does not know "${method}".`);
    }
  };

  /** Takes what the view sent. Its code is not trusted, so anything else is ignored. */
  const receive = (message: unknown): void => {
    if (!isRecord(message) || typeof message.method !== "string") return;
    const { id, method } = message;
    if (typeof id !== "number") return;
    pending += 1;
    fork(
      answer(method, isRecord(message.params) ? message.params : {}).pipe(
        Effect.match({
          onSuccess: (result) => ({ id, result }),
          onFailure: ({ message: reason }) => ({ id, error: { code: -32_000, message: reason } }),
        }),
        Effect.flatMap(send),
        Effect.andThen(Clock.currentTimeMillis),
        Effect.tap((now) =>
          Effect.sync(() => {
            lastChange = now;
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            pending -= 1;
          }),
        ),
      ),
    );
  };

  /** Waits until the view took in every step and has nothing left to load. False when it never does. */
  const settle = Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    for (;;) {
      yield* Effect.sleep(POLL_MS);
      const now = yield* Clock.currentTimeMillis;
      if (failed) return true;
      const quiet = pending === 0 && now - lastChange >= QUIET_MS;
      if (tree !== null && acknowledged >= sent && quiet) return true;
      if (now - started >= SETTLE_LIMIT_MS) return false;
    }
  });

  /** Does what a person would. Returns why it could not be done. */
  const perform = Effect.fnUntraced(function* (step: ModUiStep) {
    const read = readModUiStep(tree ?? [], step);
    if (read.status === "impossible") return read.message;
    for (const { name, value } of read.events) {
      const event: ModUiEvent = {
        seq: ++sent,
        node: read.node.id,
        name,
        ...(value !== undefined && { value }),
      };
      lastChange = yield* Clock.currentTimeMillis;
      yield* send({ method: MOD_UI_METHODS.event, params: event });
      yield* settle;
    }
    return null;
  });

  return {
    receive,
    settle,
    perform,
    read: () => ({ tree: failed ? null : tree, problems: [...problems.values()], asked }),
  };
});
