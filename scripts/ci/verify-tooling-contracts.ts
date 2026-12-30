import { vitePlusCommand } from "../vite-plus-command";
import {
  verifyLintWarningRatchet,
  verifyReactCompilerRatchet,
  verifySemanticTaskCache,
  verifyTypedSemanticPolicy,
  verifyWorktreeToolingIsolation,
} from "./verify-semantic-tooling";
import {
  verifySourceTypeOwnership,
  verifySourceTypeOwnershipFixtures,
} from "./verify-source-type-ownership";
import { measureToolingProbe, runToolingProbe } from "../tooling/probe";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

interface LintDiagnostic {
  readonly code?: string;
  readonly filename: string;
  readonly severity: "error" | "warning";
}

interface LintReport {
  readonly diagnostics: readonly LintDiagnostic[];
}

interface ExpectedDiagnostic {
  readonly code: string;
  readonly count?: number;
  readonly filename: string;
}

interface RunLintOptions {
  readonly quiet?: boolean;
}

const projectRoot = resolve(import.meta.dirname, "../..");
const vpInvocation = vitePlusCommand([]);
const directPnpmCommandPattern = /(?:^|[;&|()\s])pnpm(?:\.cmd)?(?:\s|$)/u;

interface PackageManifest {
  readonly scripts?: Readonly<Record<string, unknown>>;
}

function ownedPackageManifestPaths(): readonly string[] {
  const packagesDirectory = resolve(projectRoot, "packages");
  const workspaceManifests = readdirSync(packagesDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => resolve(packagesDirectory, entry.name, "package.json"))
    .filter(existsSync);
  return [resolve(projectRoot, "package.json"), ...workspaceManifests];
}

function verifyOwnedPackageScriptControlPlane(): void {
  const violations = ownedPackageManifestPaths().flatMap((manifestPath) => {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
    if (!manifest.scripts) return [];

    return Object.entries(manifest.scripts).flatMap(([scriptName, command]) => {
      if (typeof command !== "string" || !directPnpmCommandPattern.test(command)) return [];
      return [`${relative(projectRoot, manifestPath)}#${scriptName}`];
    });
  });
  if (violations.length === 0) return;

  throw new Error(
    `Owned package scripts must use the Vite+ control plane; replace direct pnpm commands in ${violations.join(", ")}`,
  );
}

async function runLint(
  paths: readonly string[],
  extraEnvironment: Readonly<Record<string, string>> = {},
  options: RunLintOptions = {},
): Promise<{ readonly report: LintReport; readonly status: number }> {
  const result = await runToolingProbe(`fixture lint: ${paths[0]} (${paths.length} files)`, {
    command: vpInvocation.command,
    args: [
      ...vpInvocation.args,
      "lint",
      ...(options.quiet === false ? [] : ["--quiet"]),
      "--format",
      "json",
      ...paths,
    ],
    cwd: projectRoot,
    env: {
      ...process.env,
      NODEX_TOOLING_FIXTURE_MODE: "1",
      ...extraEnvironment,
    },
  });

  const marker = '{ "diagnostics"';
  const reportOffset = result.stdout.indexOf(marker);
  if (reportOffset < 0) {
    throw new Error(
      ["Vite+ fixture lint did not return JSON.", result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  }

  return {
    report: JSON.parse(result.stdout.slice(reportOffset)) as LintReport,
    status: result.status ?? 1,
  };
}

async function verifyInvalidFixtures(
  expected: readonly ExpectedDiagnostic[],
  environment?: Readonly<Record<string, string>>,
): Promise<void> {
  const result = await runLint(
    expected.map(({ filename }) => filename),
    environment,
  );
  if (result.status === 0) {
    throw new Error("Invalid tooling fixtures unexpectedly passed Oxlint.");
  }

  const actual = result.report.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  for (const expectation of expected) {
    const actualCount = actual.filter(
      (diagnostic) =>
        diagnostic.code === expectation.code && diagnostic.filename === expectation.filename,
    ).length;
    const expectedCount = expectation.count ?? 1;
    if (actualCount !== expectedCount) {
      throw new Error(
        `Expected ${expectedCount} ${expectation.code} diagnostic(s) for ${expectation.filename}, received ${actualCount}: ${JSON.stringify(actual)}`,
      );
    }
  }

  const expectedCount = expected.reduce(
    (total, expectation) => total + (expectation.count ?? 1),
    0,
  );
  if (actual.length !== expectedCount) {
    throw new Error(`Unexpected tooling fixture diagnostics: ${JSON.stringify(actual)}`);
  }
}

async function verifyValidFixtures(
  paths: readonly string[],
  environment?: Readonly<Record<string, string>>,
): Promise<void> {
  const result = await runLint(paths, environment);
  if (result.status === 0 && result.report.diagnostics.length === 0) return;
  throw new Error(`Valid tooling fixtures failed Oxlint: ${JSON.stringify(result.report)}`);
}

async function verifyAdvisoryPolicy(): Promise<void> {
  const result = await runLint(
    ["scripts/fixtures/tooling/advisory-warning.tsx", "scripts/fixtures/tooling/unused-disable.ts"],
    {},
    { quiet: false },
  );
  if (result.status !== 0) {
    throw new Error(`Advisory tooling fixtures blocked Oxlint: ${JSON.stringify(result.report)}`);
  }

  const warnings = result.report.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "warning",
  );
  const hasCategoryWarning = warnings.some(
    (diagnostic) =>
      diagnostic.code === "react(no-object-type-as-default-prop)" &&
      diagnostic.filename === "scripts/fixtures/tooling/advisory-warning.tsx",
  );
  const hasUnusedDisableWarning = warnings.some(
    (diagnostic) => diagnostic.filename === "scripts/fixtures/tooling/unused-disable.ts",
  );
  if (hasCategoryWarning && hasUnusedDisableWarning && warnings.length === 2) return;

  throw new Error(`Unexpected advisory tooling diagnostics: ${JSON.stringify(warnings)}`);
}

async function verifyWorkspaceTaskGraph(): Promise<void> {
  const result = await runToolingProbe("workspace task graph", {
    command: vpInvocation.command,
    args: [...vpInvocation.args, "run", "--workspace-root", "fmt:check", "--help"],
    cwd: projectRoot,
    env: process.env,
  });
  if (result.status === 0) return;

  throw new Error(
    ["Vite+ could not construct the workspace task graph.", result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n"),
  );
}

async function main(): Promise<void> {
  await measureToolingProbe("package script control plane", verifyOwnedPackageScriptControlPlane);
  await measureToolingProbe("source type ownership", verifySourceTypeOwnership);
  await measureToolingProbe("source type ownership fixtures", verifySourceTypeOwnershipFixtures);

  await verifyInvalidFixtures([
    {
      code: "nodex(no-direct-webcontents-destruction-listener)",
      count: 8,
      filename: "scripts/fixtures/tooling/nodex/webcontents-lifetime-invalid.ts",
    },
    {
      code: "react(hooks)",
      filename: "scripts/fixtures/tooling/renderer/hooks-invalid.tsx",
    },
    {
      code: "react-hooks(rules-of-hooks)",
      filename: "scripts/fixtures/tooling/renderer/hooks-invalid.tsx",
    },
    {
      code: "eslint(no-restricted-imports)",
      filename: "scripts/fixtures/tooling/renderer/restricted-import-invalid.tsx",
    },
    {
      code: "@tanstack/query(exhaustive-deps)",
      filename: "scripts/fixtures/tooling/query-invalid.tsx",
    },
    {
      code: "eslint(no-restricted-imports)",
      filename: "scripts/fixtures/tooling/renderer-tests/barrel-import-invalid.ts",
    },
    {
      code: "react(only-export-components)",
      filename: "scripts/fixtures/tooling/workbench/refresh-invalid.tsx",
    },
    {
      code: "nodex(no-manual-effect-runtime-in-tests)",
      filename: "scripts/fixtures/tooling/nodex/manual-effect-runtime-invalid.test.ts",
    },
    {
      code: "nodex(no-manual-effect-runtime-in-tests)",
      filename: "scripts/fixtures/tooling/nodex/manual-effect-runtime-invalid.test-support.ts",
    },
    {
      code: "nodex(no-ambient-profile-authority)",
      count: 3,
      filename: "scripts/fixtures/tooling/nodex/profile-settings-ambient-invalid.ts",
    },
    {
      code: "nodex(no-bare-rename)",
      count: 5,
      filename: "scripts/fixtures/tooling/nodex/bare-rename-invalid.ts",
    },
    {
      code: "nodex(no-direct-file-panel)",
      count: 2,
      filename: "scripts/fixtures/tooling/nodex/file-panel-invalid.ts",
    },
    {
      code: "nodex(no-native-title-tooltip)",
      filename: "scripts/fixtures/tooling/nodex/native-title-invalid.tsx",
    },
    {
      code: "nodex(no-view-query-callbacks)",
      count: 3,
      filename: "scripts/fixtures/tooling/nodex/view-query-invalid.tsx",
    },
    {
      code: "nodex(no-testing-library-wait-in-act)",
      count: 17,
      filename: "scripts/fixtures/tooling/nodex/testing-library-wait-in-act-invalid.test.tsx",
    },
  ]);

  await verifyValidFixtures([
    "scripts/fixtures/tooling/nodex/webcontents-lifetime-valid.ts",
    "scripts/fixtures/tooling/renderer/hooks-valid.tsx",
    "scripts/fixtures/tooling/query-valid.tsx",
    "scripts/fixtures/tooling/nodex/view-query-valid.tsx",
    "src/renderer/components/ui/context-menu.tsx",
    "src/renderer/components/shared/icons/generic-icons.tsx",
    "scripts/fixtures/tooling/nodex/manual-effect-runtime-valid.test.ts",
    "scripts/fixtures/tooling/nodex/profile-settings-authority-valid.ts",
    "scripts/fixtures/tooling/nodex/native-title-valid.tsx",
    "scripts/fixtures/tooling/nodex/bare-rename-valid.ts",
    "scripts/fixtures/tooling/nodex/file-panel-valid.ts",
    "scripts/fixtures/tooling/nodex/testing-library-wait-in-act-valid.test.tsx",
  ]);

  await verifyAdvisoryPolicy();

  const tailwindEnvironment = { ESLINT_BETTER_TAILWIND: "1" };
  await verifyInvalidFixtures(
    [
      {
        code: "better-tailwindcss(no-unknown-classes)",
        filename: "scripts/fixtures/tooling/tailwind-invalid.tsx",
      },
    ],
    tailwindEnvironment,
  );
  await verifyValidFixtures(["scripts/fixtures/tooling/tailwind-valid.tsx"], tailwindEnvironment);

  await verifyWorkspaceTaskGraph();
  await measureToolingProbe("worktree tooling isolation", verifyWorktreeToolingIsolation);
  await measureToolingProbe("semantic task cache", verifySemanticTaskCache);
  await measureToolingProbe("lint warning ratchet", verifyLintWarningRatchet);
  await measureToolingProbe("React Compiler ratchet", verifyReactCompilerRatchet);
  await measureToolingProbe("typed semantic policy", verifyTypedSemanticPolicy);

  console.log(
    "Tooling contracts verified: package scripts, worktree isolation, typed diagnostic policy, lint and React Compiler ratchets, shared task cache, and the Vite+ workspace task graph.",
  );
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
