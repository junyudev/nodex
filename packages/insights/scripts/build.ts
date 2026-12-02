import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { rolldown } from "vite/rolldown";

/**
 * Builds Insights once as one self-contained HTML document: the Mod view Nodex ships, and the
 * page nodex-card serves with its data in the `insights-data` script.
 */
const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);

async function bundleScript(): Promise<string> {
  const build = await rolldown({
    input: fileURLToPath(new URL("src/main.tsx", root)),
    platform: "browser",
    moduleTypes: { ".woff2": "dataurl" },
    transform: {
      target: "es2022",
      jsx: { runtime: "automatic" },
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    },
  });
  try {
    const { output } = await build.generate({ format: "iife", codeSplitting: false, minify: true });
    const [chunk] = output;
    if (output.length !== 1 || chunk?.type !== "chunk") throw new Error("Expected one bundle");
    return chunk.code;
  } finally {
    await build.close();
  }
}

/** Inline script text ends at `</script`; inside strings and patterns `<\/` reads the same. */
const inlineSafe = (script: string) => script.replace(/<\/(script)/gi, "<\\/$1");

const [script, css, template] = await Promise.all([
  bundleScript(),
  readFile(new URL("src/styles.css", root), "utf8"),
  readFile(new URL("src/template.html", root), "utf8"),
]);
const safeScript = inlineSafe(script);
if (/<!--/.test(safeScript) || /<\/style\b/i.test(css)) {
  throw new Error("Insights contains content unsafe to inline in HTML");
}
const html = template
  .replace("/* insights-styles */", () => css)
  .replace("/* insights-script */", () => safeScript);

const mod = new URL("mod/", dist);
await rm(dist, { recursive: true, force: true });
await mkdir(new URL("views/", mod), { recursive: true });
await cp(fileURLToPath(new URL("mod/", root)), fileURLToPath(mod), { recursive: true });
await Promise.all([
  writeFile(new URL("insights.html", dist), html),
  writeFile(new URL("views/insights.html", mod), html),
]);
console.log(`Insights: ${(html.length / 1024).toFixed(0)} KiB`);
