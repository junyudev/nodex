import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { load } from "js-yaml";

import {
  isRecord,
  readWorkflow,
  relativeRepositoryPath,
  repositoryRoot,
  requireRecord,
  workflowFiles,
} from "./github-workflow-files";
import type { UnknownRecord } from "./github-workflow-files";

const sharedSetupAction = "./.github/actions/setup-vite-plus";
const pinnedSetupVpAction = /^voidzero-dev\/setup-vp@[0-9a-f]{40}$/u;
const forbiddenSetupActions = ["pnpm/action-setup@", "actions/setup-node@"] as const;
const pnpmCommandPattern = /\bpnpm(?:\.cmd)?\b/u;
const vpCommandPattern =
  /(?:^|[;&|()\s])vp(?:\.cmd|\.exe)?\s+(?:build|check|dev|exec|fmt|install|lint|pack|run|test)\b/u;
const canonicalCheckPattern = /(?:^|[;&|()\s])vp(?:\.cmd|\.exe)?\s+run\s+check(?:\s|$)/u;
const staticGroupPattern =
  /(?:^|[;&|()\s])vp(?:\.cmd|\.exe)?\s+exec\s+tsx\s+scripts\/ci\/verify-static\.ts\s+--group\b/u;
const staticCheckWorkflow = ".github/workflows/_static-checks.yml";

const actionsDirectory = path.join(repositoryRoot, ".github/actions");
const sharedSetupPath = path.join(actionsDirectory, "setup-vite-plus/action.yml");

const readAutomationFile = (filePath: string): UnknownRecord =>
  requireRecord(load(readFileSync(filePath, "utf8")), relativeRepositoryPath(filePath));

const actionFiles = (): readonly string[] =>
  readdirSync(actionsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      ["action.yml", "action.yaml"]
        .map((filename) => path.join(actionsDirectory, entry.name, filename))
        .filter((filePath) => {
          try {
            readFileSync(filePath);
            return true;
          } catch {
            return false;
          }
        }),
    )
    .sort();

const automationSteps = (owner: UnknownRecord, label: string): readonly UnknownRecord[] => {
  const runs = requireRecord(owner.runs, `${label}.runs`);
  if (!Array.isArray(runs.steps)) throw new Error(`${label}.runs.steps must be an array`);
  return runs.steps.map((step, index) => requireRecord(step, `${label}.runs.steps[${index}]`));
};

export const verifyCommandSteps = (
  label: string,
  steps: readonly UnknownRecord[],
  requireSetupBeforeVp: boolean,
): number => {
  let setupReady = false;
  let vpCommandCount = 0;

  for (const [index, step] of steps.entries()) {
    const stepLabel = `${label}.steps[${index}]`;
    const uses = typeof step.uses === "string" ? step.uses : "";
    if (forbiddenSetupActions.some((prefix) => uses.startsWith(prefix))) {
      throw new Error(`${stepLabel} bypasses the shared Vite+ setup action: ${uses}`);
    }
    if (uses.startsWith("voidzero-dev/setup-vp@")) {
      throw new Error(`${stepLabel} must use ${sharedSetupAction}, not ${uses}`);
    }
    if (uses === sharedSetupAction) setupReady = true;

    const run = typeof step.run === "string" ? step.run : "";
    if (pnpmCommandPattern.test(run)) {
      throw new Error(`${stepLabel} invokes pnpm directly; use vp install, vp run, or vp exec`);
    }
    if (!vpCommandPattern.test(run)) continue;
    vpCommandCount += 1;
    if (!requireSetupBeforeVp || setupReady) continue;
    throw new Error(`${stepLabel} invokes vp before ${sharedSetupAction}`);
  }

  return vpCommandCount;
};

export const verifyStaticCheckSteps = (label: string, steps: readonly UnknownRecord[]): void => {
  const checkIndex = steps.findIndex(
    (step) => typeof step.run === "string" && canonicalCheckPattern.test(step.run),
  );
  if (checkIndex < 0) throw new Error(`${label} must run the canonical vp run check task`);

  const groupedChecksIndex = steps.findIndex(
    (step) => typeof step.run === "string" && staticGroupPattern.test(step.run),
  );
  if (groupedChecksIndex < 0) {
    throw new Error(`${label} must route non-type groups through verify-static.ts`);
  }
  if (checkIndex <= groupedChecksIndex) return;

  throw new Error(`${label} must declare vp run check before grouped static contracts`);
};

export const verifyStaticAuditBase = (
  workflow: UnknownRecord,
  steps: readonly UnknownRecord[],
): void => {
  const triggers = requireRecord(workflow.on, "Static workflow triggers");
  const call = requireRecord(triggers.workflow_call, "Static workflow call");
  const inputs = requireRecord(call.inputs, "Static workflow inputs");
  const base = requireRecord(inputs.base_sha, "Static workflow base_sha input");
  if (base.type !== "string" || base.required !== false || base.default) {
    throw new Error("Static workflow must allow callers to omit the audit comparison base.");
  }

  const checkout = steps.find((step) => step.id === "audit-base");
  const options = requireRecord(checkout?.with, "Static workflow comparison checkout");
  if (
    typeof checkout?.uses !== "string" ||
    !/^actions\/checkout@[a-f0-9]{40}$/u.test(checkout.uses) ||
    checkout.if !==
      "matrix.group == 'quick-contracts' && contains(fromJSON(inputs.groups_json), 'dependency-security') && inputs.base_sha != ''" ||
    options.ref !== "${{ inputs.base_sha }}" ||
    options["persist-credentials"] !== false ||
    options["sparse-checkout"] !== "/pnpm-lock.yaml" ||
    options["sparse-checkout-cone-mode"] !== false
  ) {
    throw new Error("Static workflow must check out only the selected audit's base lockfile.");
  }

  const runner = steps.find(
    (step) => typeof step.run === "string" && staticGroupPattern.test(step.run),
  );
  if (
    typeof options.path !== "string" ||
    !isRecord(runner?.env) ||
    runner.env.AUDIT_BASE_LOCKFILE !==
      `\${{ inputs.base_sha != '' && '${options.path}/pnpm-lock.yaml' || '' }}` ||
    typeof runner.run !== "string" ||
    !runner.run.includes('audit_arguments+=(--base-lockfile "${AUDIT_BASE_LOCKFILE}")') ||
    !runner.run.includes('--group "${group}" "${audit_arguments[@]}"')
  ) {
    throw new Error("Static workflow must pass the base lockfile to the grouped audit command.");
  }
};

const verifySharedSetupAction = (): void => {
  const action = readAutomationFile(sharedSetupPath);
  const steps = automationSteps(action, relativeRepositoryPath(sharedSetupPath));
  if (steps.length !== 1) throw new Error(`${sharedSetupAction} must own one setup step`);

  const setup = steps[0];
  if (typeof setup?.uses !== "string" || !pinnedSetupVpAction.test(setup.uses)) {
    throw new Error(`${sharedSetupAction} must pin setup-vp to a full commit SHA`);
  }
  const inputs = requireRecord(setup.with, `${sharedSetupAction}.with`);
  if (inputs["version-file"] !== "pnpm-workspace.yaml" || Object.hasOwn(inputs, "version")) {
    throw new Error(`${sharedSetupAction} must resolve Vite+ from the workspace catalog`);
  }
  if (inputs["node-version-file"] !== ".node-version") {
    throw new Error(`${sharedSetupAction} must resolve Node.js from .node-version`);
  }
  if (inputs.cache !== true || inputs["cache-dependency-path"] !== "pnpm-lock.yaml") {
    throw new Error(`${sharedSetupAction} must own the pnpm dependency cache`);
  }
  if (inputs["run-install"] !== false) {
    throw new Error(`${sharedSetupAction} must preserve each job's dependency-install ordering`);
  }
};

export const verifyVitePlusVersion = (
  catalogVersion: unknown,
  workspaceVersion: unknown,
  launcherVersion?: string,
): void => {
  if (typeof catalogVersion !== "string" || !/^\d+\.\d+\.\d+$/u.test(catalogVersion)) {
    throw new Error("Pin an exact vite-plus release in the workspace catalog");
  }
  if (
    workspaceVersion !== catalogVersion ||
    (launcherVersion !== undefined && launcherVersion !== catalogVersion)
  ) {
    throw new Error(
      `Vite+ version mismatch: catalog ${catalogVersion}, workspace ${String(workspaceVersion)}` +
        (launcherVersion === undefined ? "" : `, CI launcher ${launcherVersion || "(unknown)"}`),
    );
  }
};

const verifyInstalledToolchain = (): void => {
  const workspace = readAutomationFile(path.join(repositoryRoot, "pnpm-workspace.yaml"));
  const catalog = requireRecord(workspace.catalog, "pnpm-workspace.yaml catalog");
  const require = createRequire(import.meta.url);
  const readManifest = (file: string): UnknownRecord =>
    requireRecord(JSON.parse(readFileSync(file, "utf8")), file);

  const cliPath = require.resolve("vite-plus/package.json");
  const cli = readManifest(cliPath);
  verifyVitePlusVersion(catalog["vite-plus"], cli.version, process.env.NODEX_CI_VITE_PLUS_VERSION);

  const bundled = requireRecord(cli.dependencies, "vite-plus dependencies");
  const vite = readManifest(require.resolve("vite/package.json"));
  const viteAlias = `npm:${String(vite.name)}@${String(vite.version)}`;
  if (viteAlias !== bundled.vite) {
    throw new Error(
      `Workspace Vite ${viteAlias} must match the Vite+ dependency ${String(bundled.vite)}`,
    );
  }

  const vitestPath = require.resolve("vitest/package.json");
  const browserPath = require.resolve("@vitest/browser-playwright/package.json");
  const vitest = readManifest(vitestPath);
  const browser = readManifest(browserPath);
  if (
    vitest.version !== bundled.vitest ||
    browser.version !== bundled.vitest ||
    createRequire(cliPath).resolve("vitest/package.json") !== vitestPath ||
    createRequire(browserPath).resolve("vitest/package.json") !== vitestPath
  ) {
    throw new Error(
      `Workspace Vitest (${String(vitest.version)}), Playwright provider (${String(browser.version)}), ` +
        `and Vite+ must use the same Vitest ${String(bundled.vitest)} installation`,
    );
  }
};

interface WorkflowJobSteps {
  readonly jobName: string;
  readonly steps: readonly UnknownRecord[];
}

const workflowSteps = (filePath: string, workflow: UnknownRecord): readonly WorkflowJobSteps[] => {
  const jobs = requireRecord(workflow.jobs, `${relativeRepositoryPath(filePath)}.jobs`);
  return Object.entries(jobs).flatMap(([jobName, rawJob]) => {
    const job = requireRecord(rawJob, `${relativeRepositoryPath(filePath)}:${jobName}`);
    if (!Array.isArray(job.steps)) return [];
    return [
      {
        jobName,
        steps: job.steps.map((step, index) =>
          requireRecord(step, `${relativeRepositoryPath(filePath)}:${jobName}.steps[${index}]`),
        ),
      },
    ];
  });
};

export const verifyVitePlusWorkflowContracts = (): number => {
  verifySharedSetupAction();
  let vpCommandCount = 0;

  for (const filePath of workflowFiles()) {
    const label = relativeRepositoryPath(filePath);
    const workflow = readWorkflow(filePath);
    for (const { jobName, steps } of workflowSteps(filePath, workflow)) {
      const jobLabel = `${label}:${jobName}`;
      vpCommandCount += verifyCommandSteps(jobLabel, steps, true);
      if (label === staticCheckWorkflow && jobName === "check") {
        verifyStaticCheckSteps(jobLabel, steps);
        verifyStaticAuditBase(workflow, steps);
      }
    }
  }

  for (const filePath of actionFiles()) {
    if (filePath === sharedSetupPath) continue;
    const label = relativeRepositoryPath(filePath);
    vpCommandCount += verifyCommandSteps(
      label,
      automationSteps(readAutomationFile(filePath), label),
      false,
    );
  }

  if (vpCommandCount === 0) throw new Error("No direct Vite+ commands were found in CI");
  return vpCommandCount;
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const count = verifyVitePlusWorkflowContracts();
  verifyInstalledToolchain();
  process.stdout.write(`Verified ${count} direct Vite+ CI commands and the installed toolchain.\n`);
}
