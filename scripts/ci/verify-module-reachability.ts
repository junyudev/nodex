import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sourceFileInventory } from "./verify-source-type-ownership";

const TEST = /\.(?:test|integration|spec|type-test)\.[cm]?tsx?$/u;
/** A path with one of these words, as in `testing/`, `x.test-support.ts` or `x-fixture.ts`. */
const TEST_SUPPORT = /(?:^|[/._-])(?:tests?|testing|testkit|fixtures?)(?=[/._-])/u;
const MODULE = /(?<!\.d)\.[cm]?tsx?$/u;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx"];

/** Build and test configuration names the modules it runs from the repository root, as `src/…`. */
const CONFIGURATION = /^(?:config\/|scripts\/prepared-electron-build\.ts$)/u;

/**
 * Follow every quoted relative path, so imports, re-exports, workers, `new URL` and HTML scripts
 * need no cases of their own. A path that no file has is simply not followed.
 */
function dependencies(
  file: string,
  source: string,
  files: ReadonlyMap<string, string>,
): readonly string[] {
  const found: string[] = [];
  const fromRoot = CONFIGURATION.test(file);
  for (const [, request] of source.matchAll(/["'`]((?:\.{1,2}|@|src)\/[^"'`\s?]+)/gu)) {
    const base =
      fromRoot && /^(?:\.\/)?src\//u.test(request!)
        ? path.posix.normalize(request!)
        : request!.startsWith("@/")
          ? `src/renderer/${request!.slice(2)}`
          : path.posix.join(path.posix.dirname(file), request!);
    const candidates = [
      ...EXTENSIONS.map((extension) => base + extension),
      base.replace(/\.([cm]?)js$/u, ".$1ts"),
      base.replace(/\.js$/u, ".tsx"),
    ];
    const target = candidates.find((candidate) => files.has(candidate));
    if (target) found.push(target);
  }
  return found;
}

export interface UnreachableModules {
  /** Only tests reach these, so they are not product code. */
  readonly testOnly: readonly string[];
  /** Nothing reaches these, not even a test. */
  readonly unused: readonly string[];
}

/** Find modules in `src/` that no entry point, script or package leads to. */
export function findUnreachableModules(files: ReadonlyMap<string, string>): UnreachableModules {
  const names = [...files.keys()];
  const isTest = (file: string) => TEST.test(file) || TEST_SUPPORT.test(file);
  const reach = (roots: readonly string[], follows: (file: string) => boolean) => {
    const reached = new Set<string>();
    const pending = [...roots];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (reached.has(file) || !follows(file)) continue;
      reached.add(file);
      pending.push(...dependencies(file, files.get(file) ?? "", files));
    }
    return reached;
  };
  const outside = names.filter((file) => !file.startsWith("src/"));
  const product = reach(outside, (file) => !isTest(file));
  const all = reach([...outside, ...names.filter((file) => TEST.test(file))], () => true);
  const modules = names.filter((file) => file.startsWith("src/") && MODULE.test(file)).sort();
  return {
    testOnly: modules.filter((file) => all.has(file) && !product.has(file) && !isTest(file)),
    unused: modules.filter((file) => !all.has(file)),
  };
}

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, "../..");
  const inventory = await sourceFileInventory(root);
  const files = new Map(
    inventory
      .filter(
        (file) => /\.(?:[cm]?[jt]sx?|html|css)$/u.test(file) && existsSync(path.join(root, file)),
      )
      .map((file) => [file, readFileSync(path.join(root, file), "utf8")]),
  );
  const { testOnly, unused } = findUnreachableModules(files);
  if (testOnly.length + unused.length === 0) {
    console.log("Every module in src/ is reachable.");
    return;
  }
  const list = (heading: string, modules: readonly string[]) =>
    modules.length > 0 ? [`${heading}\n${modules.map((file) => `  ${file}`).join("\n")}`] : [];
  throw new Error(
    [
      ...list(
        "Only tests use these modules. Delete them with their tests, or name them as test support, as in x.test-support.ts:",
        testOnly,
      ),
      ...list("Nothing uses these modules. Delete them:", unused),
    ].join("\n\n"),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
