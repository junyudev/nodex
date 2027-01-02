// oxlint-disable-next-line typescript/triple-slash-reference -- Projects that only reach this file through an import must still see the virtual module.
/// <reference path="./mod-runtimes.d.ts" />
import { createEngine } from "@nodex/mod/engine";
import { loadEngineWasm } from "@nodex/mod/engine-wasm";
import type { ModEngineThread } from "./ModEngine";

/** The engine without its thread, for tests that are about what it runs. */
export const inProcessEngineThread = (): ModEngineThread => {
  const inbox: Parameters<ModEngineThread["send"]>[0][] = [];
  let engine: ReturnType<typeof createEngine> | undefined;
  let ended = false;
  return {
    send: (request) => {
      if (engine) void engine.handle(request);
      else inbox.push(request);
    },
    listen: ({ reply, stopped }) => {
      Promise.all([loadEngineWasm(), import("virtual:nodex-mod-runtime")]).then(
        ([wasm, { default: guest }]) => {
          // A thread answers in a later turn, never while it is being asked.
          const post = (message: Parameters<typeof reply>[0]) =>
            void setImmediate(() => {
              if (!ended) reply(structuredClone(message));
            });
          engine = createEngine({ wasm, guest, post });
          for (const request of inbox) void engine.handle(request);
        },
        (error: unknown) => stopped(String(error)),
      );
    },
    end: () => {
      ended = true;
    },
  };
};
