import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { rolldown } from "vite/rolldown";

interface Runtime {
  readonly entry: string;
  /** The language level of where it runs. */
  readonly target: string;
  /** Runs inside a document, so its text must not end the script element around it. */
  readonly inline?: true;
}

/**
 * The code Nodex runs around a Mod's own, as one script in a string each. The Host puts it into
 * the sandbox that runs the Mod, which can load nothing by itself.
 */
const RUNTIMES: Readonly<Record<string, Runtime>> = {
  /** Around a native view, in its document. */
  "virtual:nodex-mod-ui-runtime": {
    entry: "../packages/mod-ui/src/main.ts",
    target: "es2024",
    inline: true,
  },
  /** Around a background module, in its engine. */
  "virtual:nodex-mod-runtime": { entry: "../packages/mod/src/guest.ts", target: "es2023" },
};

/** Inline script text ends at `</script`; inside strings and patterns `<\/` reads the same. */
const inlineSafe = (script: string) => script.replace(/<\/(script)/giu, "<\\/$1");

async function buildRuntime({ entry, target, inline }: Runtime) {
  const build = await rolldown({
    input: fileURLToPath(new URL(entry, import.meta.url)),
    platform: "browser",
    transform: {
      target,
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    },
  });
  try {
    const { output } = await build.generate({ format: "iife", codeSplitting: false, minify: true });
    const [chunk] = output;
    if (output.length !== 1 || chunk.type !== "chunk") throw new Error("Expected one bundle");
    const script = inline ? inlineSafe(chunk.code) : chunk.code;
    if (inline && script.includes("<!--"))
      throw new Error("The Mod view runtime is unsafe to inline");
    return { script, files: chunk.moduleIds.filter((id) => !id.startsWith("\0")) };
  } finally {
    await build.close();
  }
}

export function modRuntimesPlugin(): Plugin {
  return {
    name: "nodex:mod-runtimes",
    resolveId: (id) => (Object.hasOwn(RUNTIMES, id) ? `\0${id}` : undefined),
    async load(id) {
      const runtime = id.startsWith("\0") ? RUNTIMES[id.slice(1)] : undefined;
      if (!runtime) return;
      const { script, files } = await buildRuntime(runtime);
      for (const file of files) this.addWatchFile(file);
      return `export default ${JSON.stringify(script)};`;
    },
  };
}
