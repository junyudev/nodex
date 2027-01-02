import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { rolldown } from "vite/rolldown";

const MODULE = "virtual:nodex-mod-ui-runtime";
const RESOLVED = `\0${MODULE}`;
const ENTRY = fileURLToPath(new URL("../packages/mod-ui/src/main.ts", import.meta.url));

/** Inline script text ends at `</script`; inside strings and patterns `<\/` reads the same. */
const inlineSafe = (script: string) => script.replace(/<\/(script)/giu, "<\\/$1");

async function buildRuntime() {
  const build = await rolldown({
    input: ENTRY,
    platform: "browser",
    transform: {
      target: "es2024",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    },
  });
  try {
    const { output } = await build.generate({ format: "iife", codeSplitting: false, minify: true });
    const [chunk] = output;
    if (output.length !== 1 || chunk.type !== "chunk") throw new Error("Expected one bundle");
    const script = inlineSafe(chunk.code);
    if (script.includes("<!--")) throw new Error("The Mod view runtime is unsafe to inline");
    return { script, files: chunk.moduleIds.filter((id) => !id.startsWith("\0")) };
  } finally {
    await build.close();
  }
}

/**
 * Serves `packages/mod-ui`, the code Nodex runs around a Mod's native view, as one script in a
 * string. The Host puts it in the view's document, which can load nothing by itself.
 */
export function modUiRuntimePlugin(): Plugin {
  return {
    name: "nodex:mod-ui-runtime",
    resolveId: (id) => (id === MODULE ? RESOLVED : undefined),
    async load(id) {
      if (id !== RESOLVED) return;
      const { script, files } = await buildRuntime();
      for (const file of files) this.addWatchFile(file);
      return `export default ${JSON.stringify(script)};`;
    },
  };
}
