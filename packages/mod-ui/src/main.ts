import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import {
  MOD_UI_METHODS,
  MOD_UI_PROGRAM_ELEMENT,
  type ModUiProblem,
  type ModUiProgram,
  type ModUiRender,
} from "../../../src/shared/mods/ui/protocol";
import { connect, listen, onUiEvent, request } from "./connection";
import { seedStored } from "./hooks";
import * as modUi from "./index";
import { setLaunch, type ModUiLaunch } from "./launch";
import { createRoot } from "./renderer";

/**
 * Runs a Mod's native view inside its sandbox: loads the view's modules, renders its default
 * export, and keeps Nodex's copy of the tree up to date.
 */

type Exports = Record<string, unknown>;
type Factory = (
  require: (specifier: string) => unknown,
  module: { exports: Exports },
  exports: Exports,
) => void;

const MODULE_URL = "nodex-mod:///";
const moduleOf = (value: object): Exports => ({ __esModule: true, default: value, ...value });
const provided: Readonly<Record<string, unknown>> = {
  react: moduleOf(React),
  "react/jsx-runtime": moduleOf(jsxRuntime),
  "@nodex/mod-ui": moduleOf(modUi),
};

const program = JSON.parse(
  document.getElementById(MOD_UI_PROGRAM_ELEMENT)!.textContent ?? "",
) as ModUiProgram;

/** The package file and line an error comes from, when its stack names one. */
function errorPath(error: unknown): string | undefined {
  const stack = error instanceof Error ? error.stack : undefined;
  const frame = stack?.match(/nodex-mod:\/\/\/(.+?):(\d+)(?::\d+)?/u);
  return frame ? `${decodeURI(frame[1]!)}:${frame[2]}` : undefined;
}

let failed = false;
function report(error: unknown, fatal = false) {
  if (fatal) failed = true;
  const path = errorPath(error);
  const problem: ModUiProblem = {
    message: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
    ...(path && { path }),
    ...(fatal && { fatal }),
  };
  // Nodex may have closed the view already.
  void request(MOD_UI_METHODS.report, { ...problem }).catch(() => undefined);
}

const factories = new Map<string, Factory>();
const loaded = new Map<string, { exports: Exports }>();

function load(path: string): Exports {
  const existing = loaded.get(path);
  if (existing) return existing.exports;
  const factory = factories.get(path);
  if (!factory) throw new Error(`${path} could not be loaded.`);
  const module = { exports: {} as Exports };
  loaded.set(path, module);
  factory((specifier) => resolve(path, specifier), module, module.exports);
  return module.exports;
}

function resolve(from: string, specifier: string): unknown {
  if (Object.hasOwn(provided, specifier)) return provided[specifier];
  const path = program.imports[from]?.[specifier];
  if (path === undefined) throw new Error(`${from} imports "${specifier}", which was not found.`);
  return Object.hasOwn(program.assets, path)
    ? { __esModule: true, default: program.assets[path] }
    : load(path);
}

/** Runs each module's source as its own script, so an error names the author's file and line. */
function defineModules() {
  const scope = globalThis as unknown as { __nodexModDefine: (path: string, run: Factory) => void };
  scope.__nodexModDefine = (path, run) => factories.set(path, run);
  for (const [path, source] of Object.entries(program.modules)) {
    const script = document.createElement("script");
    script.textContent =
      `__nodexModDefine(${JSON.stringify(path)},function(require,module,exports){"use strict";` +
      `${source}\n});\n//# sourceURL=${MODULE_URL}${encodeURI(path)}`;
    document.head.append(script);
  }
}

let acknowledged = 0;
let sending = false;
let dirty = false;
const root = createRoot({
  committed: () => {
    if (!dirty) queueMicrotask(send);
    dirty = true;
  },
  failed: (error) => report(error, true),
  reported: (error) => report(error),
});

/** Sends the newest tree once Nodex took the one before, so a busy view cannot flood it. */
function send() {
  if (sending || !dirty || failed) return;
  dirty = false;
  sending = true;
  const message: ModUiRender = { tree: root.read(), ack: acknowledged };
  void request(MOD_UI_METHODS.render, { ...message })
    .catch(() => undefined)
    .then(() => {
      sending = false;
      send();
    });
}

window.addEventListener("error", (event) => {
  const error: unknown = event.error ?? event.message;
  if (errorPath(error) || !event.filename.startsWith(MODULE_URL)) return report(error);
  // A module that does not parse has no stack.
  const located = new Error(event.message);
  located.stack = `${event.filename}:${event.lineno}:${event.colno}`;
  report(located);
});
window.addEventListener("unhandledrejection", (event) => report(event.reason));

onUiEvent((event) => {
  if (failed) return;
  root.dispatch(event);
  acknowledged = event.seq;
  // A field must learn that its text was not taken, even when nothing was rendered.
  if (!dirty) queueMicrotask(send);
  dirty = true;
});

let received = JSON.stringify(program.launch);
let launch: ModUiLaunch = { ...program.launch, surface: program.surface };
setLaunch(launch);
if (program.stored) seedStored(program.stored);

async function start() {
  const connected = connect(() => root.render(null));
  try {
    defineModules();
    const View = load(program.entry).default as React.ComponentType<ModUiLaunch> | undefined;
    if (typeof View !== "function")
      throw new Error(`${program.entry} must export a component as default.`);
    await connected;
    const render = () => root.render(React.createElement(View, launch));
    listen("ui/notifications/tool-input", ({ arguments: next }) => {
      const sent = JSON.stringify(next);
      if (next === undefined || sent === received) return;
      received = sent;
      launch = { ...(next as object), surface: program.surface };
      setLaunch(launch);
      render();
    });
    render();
  } catch (error) {
    await connected;
    report(error, true);
  }
}

void start();
