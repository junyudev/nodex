// oxlint-disable-next-line typescript/triple-slash-reference -- Projects that only reach this file through an import must still see the virtual module.
/// <reference path="../mods/mod-runtimes.d.ts" />
import { parentPort } from "node:worker_threads";
import { createEngine } from "@nodex/mod/engine";
import { loadEngineWasm } from "@nodex/mod/engine-wasm";
import type { EngineRequest } from "@nodex/mod/protocol";
import guest from "virtual:nodex-mod-runtime";

/** A thread that runs Mods' background modules. */
const port = parentPort;
if (!port) throw new Error("The Mod worker requires a parent message port");

const engine = loadEngineWasm().then((wasm) =>
  createEngine({ wasm, guest, post: (reply) => port.postMessage(reply) }),
);
port.on("message", (request: EngineRequest) => {
  // A failure here is a fault of the engine itself. The Host starts another thread.
  void engine.then(({ handle }) => handle(request));
});
