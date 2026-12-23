import { readFileSync, readdirSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

import { createStartupShellCriticalCss } from "../../config/startup-shell-html";
import { cn } from "../../src/renderer/lib/utils";
import {
  createClassValidator,
  explicitCssClasses,
  extractClassCandidates,
} from "./class-utilities";

const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".cts"]);
const testSource = /\.test\.[cm]?tsx?$/;

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    return entry.isFile() ? [path] : [];
  });

async function main(): Promise<void> {
  const started = performance.now();
  const root = resolve(import.meta.dirname, "../..");
  const renderer = resolve(root, "src/renderer");
  const files = listFiles(renderer);
  const sources = files.filter(
    (path) => sourceExtensions.has(extname(path)) && !testSource.test(path),
  );
  const styles = files
    .filter((path) => extname(path) === ".css")
    .map((path) => ({ path, css: readFileSync(path, "utf8") }));
  styles.push({ path: "startup-shell.css", css: createStartupShellCriticalCss() });
  const validator = await createClassValidator(
    readFileSync(resolve(renderer, "globals.css"), "utf8"),
    renderer,
    explicitCssClasses(styles),
  );
  const usages = sources.flatMap((path) =>
    extractClassCandidates(relative(root, path).replaceAll("\\", "/"), readFileSync(path, "utf8")),
  );
  const missing = validator.missing(usages);
  for (const usage of missing) {
    console.error(
      `${usage.path}:${usage.line}:${usage.column} Class without a style: ${usage.candidate}`,
    );
  }
  const lostSizes = validator.fontSizesLostBy(cn);
  for (const size of lostSizes) {
    console.error(`src/renderer/lib/utils.ts cn() removes ${size} beside a text color.`);
  }
  if (missing.length > 0) {
    throw new Error(
      `${missing.length} class usages generate no style. Use an existing utility, or define the name as a theme value in theme-token-bridge.css. A plain CSS class accepts no variant or opacity, and a class nothing styles should go.`,
    );
  }
  if (lostSizes.length > 0) {
    throw new Error("Add each theme font size to the font size groups of cn().");
  }
  console.log(
    `Class utilities verified: ${usages.length} usages, ${new Set(usages.map(({ candidate }) => candidate)).size} classes, ${sources.length} files (${Math.round(performance.now() - started)} ms).`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
