import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown, type OutputChunk } from "vite/rolldown";

import {
  readCombinedLegalFiles,
  readLegalDocuments,
  renderThirdPartyNotices,
  type ThirdPartyLegalEntry,
} from "../../../scripts/generate-third-party-notices";

const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);

async function bundleCli(): Promise<OutputChunk> {
  const build = await rolldown({
    input: fileURLToPath(new URL("src/cli.ts", root)),
    platform: "node",
    external: /^ccusage(?:\/|$)/,
    transform: {
      target: "node20",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    },
  });
  try {
    const { output } = await build.generate({ format: "es", codeSplitting: false, minify: true });
    const [chunk] = output;
    if (output.length !== 1 || chunk?.type !== "chunk") {
      throw new Error("Expected one CLI bundle");
    }
    return chunk;
  } finally {
    await build.close();
  }
}

function packageDirectories(chunk: OutputChunk): string[] {
  const directories = new Set<string>();
  for (const [id, module] of Object.entries(chunk.modules)) {
    if (module.renderedLength === 0) continue;
    // The last node_modules segment is the package root in both flat and pnpm installs.
    const path = id.replaceAll("\\", "/");
    const dependency = path.match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/.][^/]*)(?=\/)/);
    if (dependency?.[1]) directories.add(dependency[1]);
  }
  return [...directories];
}

async function npmNotice(directory: string): Promise<ThirdPartyLegalEntry> {
  const manifest = JSON.parse(await readFile(`${directory}/package.json`, "utf8")) as {
    name: string;
    version: string;
    homepage?: string;
    license?: string;
  };
  const identity = `${manifest.name}@${manifest.version}`;
  const legalText = await readLegalDocuments(directory);
  if (!legalText) throw new Error(`No license text found for ${identity}`);
  return {
    identity,
    license: manifest.license ?? "Not declared",
    homepage: manifest.homepage ?? null,
    legalText,
  };
}

async function notices(cli: OutputChunk): Promise<string> {
  const ccusage = dirname(fileURLToPath(import.meta.resolve("ccusage/package.json")));
  const geist = fileURLToPath(import.meta.resolve("@nodex/insights-cards/fonts/OFL.txt"));
  // The HTML also embeds React, React DOM with Scheduler, and the cards’ QR generator.
  const insightsRequire = createRequire(import.meta.resolve("@nodex/insights/page"));
  const react = insightsRequire.resolve("react/package.json");
  const reactDom = insightsRequire.resolve("react-dom/package.json");
  const scheduler = createRequire(reactDom).resolve("scheduler/package.json");
  const cardsRequire = createRequire(import.meta.resolve("@nodex/insights-cards"));
  const uqr = dirname(dirname(cardsRequire.resolve("uqr")));
  const browserPackages = [dirname(react), dirname(reactDom), dirname(scheduler), uqr];
  const packages = await Promise.all(
    [...packageDirectories(cli), ccusage, ...browserPackages].map((path) => realpath(path)),
  );
  const entries = await Promise.all([...new Set(packages)].map(npmNotice));
  const legalText = await readCombinedLegalFiles([geist]);
  if (!legalText) throw new Error("No license text found for Geist");
  return renderThirdPartyNotices([
    ...entries,
    {
      identity: "Geist Sans and Geist Mono",
      license: "OFL-1.1",
      homepage: "https://github.com/vercel/geist-font",
      legalText,
    },
  ]);
}

async function buildInsightsPage(): Promise<string> {
  // Build from the current workspace, including when publishing from a clean checkout.
  await import("../../insights/scripts/build");
  return fileURLToPath(import.meta.resolve("@nodex/insights/page.html"));
}

/**
 * `dist/` is the package as published: the bundle, its page and notices, and a manifest that keeps
 * only what an installer needs. Workspace links and build scripts stay behind.
 */
async function publishedManifest(): Promise<string> {
  const source = JSON.parse(await readFile(new URL("package.json", root), "utf8")) as Record<
    string,
    unknown
  >;
  const fields = [
    "name",
    "version",
    "description",
    "keywords",
    "homepage",
    "repository",
    "license",
    "type",
    "engines",
    "dependencies",
  ] as const;
  const manifest: Record<string, unknown> = Object.fromEntries(
    fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]),
  );
  manifest.bin = { "nodex-card": "./cli.js" };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const [cli, pagePath] = await Promise.all([bundleCli(), buildInsightsPage()]);
const legal = await notices(cli);
await rm(dist, { recursive: true, force: true });
await mkdir(dist);
await Promise.all([
  writeFile(new URL("cli.js", dist), `#!/usr/bin/env node\n${cli.code}`, { mode: 0o755 }),
  copyFile(pagePath, new URL("insights.html", dist)),
  writeFile(new URL("THIRD_PARTY_NOTICES.txt", dist), legal),
  publishedManifest().then((manifest) => writeFile(new URL("package.json", dist), manifest)),
  ...["LICENSE", "NOTICE", "README.md"].map((file) =>
    copyFile(new URL(file, root), new URL(file, dist)),
  ),
]);
