import { createRequire } from "node:module";

// Tests and tools read the package's own file. The app's build points this at its bundled copy.
export default createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
