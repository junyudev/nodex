import { readFile } from "node:fs/promises";
import asset from "#engine-wasm-asset";

/** The engine's own code, compiled once for every Mod in the thread. */
export const loadEngineWasm = async (): Promise<WebAssembly.Module> =>
  WebAssembly.compile(await readFile(asset));
