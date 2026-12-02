import path from "node:path";

import {
  isRecord,
  readWorkflow,
  relativeRepositoryPath,
  repositoryRoot,
  requireRecord,
  workflowFiles,
  type UnknownRecord,
} from "./github-workflow-files";
import { MAIN_CI_BASE_COMMAND, MAIN_CI_WORKFLOW_PATH } from "./main-ci-base";

const reusableInputs = (
  workflow: UnknownRecord,
  jobName: string,
  workflowName: string,
): UnknownRecord => {
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  const job = requireRecord(jobs[jobName], `${workflowName} ${jobName} job`);
  return requireRecord(job.with, `${workflowName} ${jobName} inputs`);
};

const requireExactEntries = (
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void => {
  if (
    actual.length === expected.length &&
    actual.every((entry, index) => entry === expected[index])
  ) {
    return;
  }
  throw new Error(
    `${label} must exactly match its canonical entries: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}.`,
  );
};

const FULL_PLAN_WORKFLOW = "./.github/workflows/_full-ci-plan.yml";
const STATIC_WORKFLOW = "./.github/workflows/_static-checks.yml";
const PLAN_OUTPUT = "${{ needs.plan.outputs.plan }}";
const SOURCE_INPUT = "${{ inputs.source_sha }}";

const requireFullGateCaller = (
  workflow: UnknownRecord,
  jobName: string,
  workflowName: string,
  reusableWorkflow: string,
  sourceSha?: string,
): UnknownRecord => {
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  const label = `${workflowName} ${jobName}`;
  const job = requireRecord(jobs[jobName], `${label} job`);
  const inputs = requireRecord(job.with, `${label} inputs`);
  if (
    job.uses !== reusableWorkflow ||
    job.if !== undefined ||
    !declaredNeeds(job.needs, label).has("plan") ||
    inputs.source_sha !== sourceSha
  ) {
    throw new Error(`${label} must run after planning against the same source.`);
  }
  return inputs;
};

const requireFullAppTestMatrix = (
  workflow: UnknownRecord,
  jobName: string,
  workflowName: string,
  sourceSha?: string,
): void => {
  const inputs = requireFullGateCaller(
    workflow,
    jobName,
    workflowName,
    "./.github/workflows/_app-tests.yml",
    sourceSha,
  );
  if (
    inputs.gate_plan_json !== PLAN_OUTPUT ||
    inputs.suites_json !== "${{ toJSON(fromJSON(needs.plan.outputs.plan).appTestSuites) }}" ||
    inputs.lanes_json !== undefined
  ) {
    throw new Error(
      `${workflowName} ${jobName} must run every uncached suite from the source plan.`,
    );
  }
};

export const verifyFullPlanWorkflow = (workflow: UnknownRecord): void => {
  const triggers = requireRecord(workflow.on, "Full plan triggers");
  const call = requireRecord(triggers.workflow_call, "Full plan workflow_call");
  const outputs = requireRecord(call.outputs, "Full plan workflow outputs");
  const planOutput = requireRecord(outputs.plan, "Full plan workflow plan output");
  const jobs = requireRecord(workflow.jobs, "Full plan workflow jobs");
  const job = requireRecord(jobs.plan, "Full plan job");
  const jobOutputs = requireRecord(job.outputs, "Full plan job outputs");
  const steps = Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
  const checkouts = steps.filter(
    (step) => typeof step.uses === "string" && step.uses.startsWith("actions/checkout@"),
  );
  const [checkout] = checkouts;
  const classify = steps.find((step) => step.id === "classify");
  const publish = steps.find((step) => step.id === "publish");
  if (
    checkouts.length !== 1 ||
    !isRecord(checkout?.with) ||
    checkout.with.ref !== SOURCE_INPUT ||
    !isRecord(classify?.env) ||
    classify.env.SOURCE_SHA !== SOURCE_INPUT ||
    typeof classify.run !== "string" ||
    !classify.run
      .split("\n")
      .includes(
        'node --no-warnings scripts/ci/classify-change.ts --full --head "${SOURCE_SHA}" --output "${RUNNER_TEMP}/classification.json"',
      ) ||
    steps.indexOf(checkout) >= steps.indexOf(classify)
  ) {
    throw new Error("The full plan must classify with --full from the exact source checkout.");
  }
  if (
    !publish ||
    steps.indexOf(classify) >= steps.indexOf(publish) ||
    [job, checkout, classify, publish].some(
      (entry) => entry.if !== undefined || entry["continue-on-error"] !== undefined,
    ) ||
    jobOutputs.plan !== "${{ steps.publish.outputs.plan }}" ||
    planOutput.value !== "${{ jobs.plan.outputs.plan }}"
  ) {
    throw new Error("The full plan workflow must require classification and publish its result.");
  }
};

export const verifyFullCiContracts = (
  workflow: UnknownRecord,
  workflowName: "Nightly CI" | "Release certification" = "Nightly CI",
): void => {
  const certification = workflowName === "Release certification";
  const source = certification ? SOURCE_INPUT : undefined;
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  const plan = requireRecord(jobs.plan, `${workflowName} plan job`);
  const planInputs = requireRecord(plan.with, `${workflowName} plan inputs`);
  if (
    plan.uses !== FULL_PLAN_WORKFLOW ||
    plan.if !== undefined ||
    planInputs.source_sha !== (source ?? "${{ github.sha }}") ||
    (certification && !declaredNeeds(plan.needs, workflowName).has("guard"))
  ) {
    throw new Error(`${workflowName} must derive its full plan from the source it checks.`);
  }

  const staticInputs = requireFullGateCaller(
    workflow,
    "static-contracts",
    workflowName,
    STATIC_WORKFLOW,
    source,
  );
  if (
    staticInputs.groups_json !== "${{ toJSON(fromJSON(needs.plan.outputs.plan).staticGroups) }}"
  ) {
    throw new Error(`${workflowName} must run every static group from the source plan.`);
  }
  if (Object.hasOwn(staticInputs, "base_sha")) {
    throw new Error(`${workflowName} must audit the complete dependency graph.`);
  }
  const rustInputs = requireFullGateCaller(
    workflow,
    "rust-checks",
    workflowName,
    "./.github/workflows/_rust-checks.yml",
    source,
  );
  if (
    rustInputs.full_workspace !== "${{ fromJSON(needs.plan.outputs.plan).rustFull }}" ||
    rustInputs.run_fast !== "${{ fromJSON(needs.plan.outputs.plan).rustFast }}" ||
    rustInputs.run_protocol !== "${{ fromJSON(needs.plan.outputs.plan).protocolContracts }}"
  ) {
    throw new Error(`${workflowName} must run the Rust gates from the source plan.`);
  }
  requireFullAppTestMatrix(workflow, "app-tests", workflowName, source);

  const aggregateId = certification ? "certify" : "complete";
  const aggregate = requireRecord(jobs[aggregateId], `${workflowName} ${aggregateId} job`);
  const needs = declaredNeeds(aggregate.needs, `${workflowName} ${aggregateId}`);
  if (
    ["plan", "static-contracts", "rust-checks", "app-tests"].some((name) => !needs.has(name)) ||
    (certification && aggregate.if !== undefined)
  ) {
    throw new Error(`${workflowName} must require the plan and its full gate results.`);
  }
};

export const verifyNightlyTierContract = (workflow: UnknownRecord, aggregateId: string): void => {
  const jobs = requireRecord(workflow.jobs, "Nightly tier workflow jobs");
  const nightly = requireRecord(jobs["app-nightly"], "Nightly application tier job");
  const steps = Array.isArray(nightly.steps) ? nightly.steps.filter(isRecord) : [];
  if (
    nightly["runs-on"] !== "ubuntu-latest" ||
    nightly.if !== undefined ||
    nightly["continue-on-error"] !== undefined ||
    !steps.some(
      (step) =>
        step.uses === "./.github/actions/run-nightly-tests" &&
        step.if === undefined &&
        step["continue-on-error"] === undefined,
    )
  ) {
    throw new Error("The nightly application tier must run on Linux and propagate failures.");
  }
  const aggregate = requireRecord(jobs[aggregateId], aggregateId + " job");
  if (!declaredNeeds(aggregate.needs, aggregateId).has("app-nightly")) {
    throw new Error(aggregateId + " must require the nightly application tier.");
  }
};

export const verifyAppTestMatrixContracts = (workflow: UnknownRecord): void => {
  const jobs = requireRecord(workflow.jobs, "Application test workflow jobs");
  const testJob = requireRecord(jobs.test, "Application test matrix job");
  const steps = Array.isArray(testJob.steps) ? testJob.steps.filter(isRecord) : [];
  const duplicatedBuildResources = steps.some(
    ({ run }) => typeof run === "string" && /\bbuild-resources:prepare\b/u.test(run),
  );
  if (duplicatedBuildResources) {
    throw new Error(
      "Application test cells must not regenerate build resources owned by the generated static contract.",
    );
  }
  const strategy = requireRecord(testJob.strategy, "Application test matrix strategy");
  const matrix = requireRecord(strategy.matrix, "Application test matrix axes");
  if (
    testJob["runs-on"] !== "${{ inputs.runner }}" ||
    strategy["max-parallel"] !== "${{ inputs.max_parallel }}"
  ) {
    throw new Error(
      "Application test jobs must respect the caller's runner and parallel job limit.",
    );
  }
  if (
    testJob.if !== undefined ||
    testJob["continue-on-error"] !== undefined ||
    strategy["fail-fast"] !== false ||
    Object.keys(matrix).length !== 1 ||
    matrix.lane !== "${{ fromJSON(inputs.lanes_json || inputs.suites_json) }}"
  ) {
    throw new Error("Application CI must run every matrix lane and propagate any lane failure.");
  }
  const primary = steps.find(({ id }) => id === "primary");
  const companion = steps.find(({ id }) => id === "companion");
  const verify = steps.find(({ id }) => id === "verify-shards");
  for (const [index, step] of [primary, companion].entries()) {
    const segment = `steps.suite.outputs.segment_${index + 1}`;
    const condition = index
      ? `!cancelled() && inputs.lanes_json != '' && ${segment} != '' && (steps.primary.outcome == 'success' || steps.primary.outcome == 'failure')`
      : "inputs.lanes_json != ''";
    if (
      step?.uses !== "./.github/actions/run-cached-app-test" ||
      step.if !== condition ||
      step["continue-on-error"] !== undefined ||
      !isRecord(step.with) ||
      step.with.segment !== `\${{ ${segment} }}`
    )
      throw new Error("Application CI must run every selected shard in its lane.");
  }
  if (
    verify?.if !== "always() && inputs.lanes_json != ''" ||
    verify["continue-on-error"] !== undefined
  ) {
    throw new Error("Application CI must require every selected shard outcome.");
  }
};

export const verifyCachedAppCaller = (workflow: UnknownRecord, workflowName: string): void => {
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  const classify = requireRecord(jobs.classify, `${workflowName} classify job`);
  const outputs = requireRecord(classify.outputs, `${workflowName} classify outputs`);
  const app = requireRecord(jobs["app-tests"], `${workflowName} app-tests job`);
  const inputs = reusableInputs(workflow, "app-tests", workflowName);
  if (
    outputs.app_lanes !== "${{ steps.outputs.outputs.app_lanes }}" ||
    inputs.lanes_json !== "${{ needs.classify.outputs.app_lanes }}" ||
    inputs.gate_plan_json !== "${{ needs.classify.outputs.plan }}" ||
    inputs.suites_json !== undefined ||
    app.needs !== "classify" ||
    app.if !== "${{ toJSON(fromJSON(needs.classify.outputs.plan).appTestSuites) != '[]' }}" ||
    app.uses !== "./.github/workflows/_app-tests.yml"
  ) {
    throw new Error(`${workflowName} must run the entire classified application matrix.`);
  }
};

const SELECTED_GATE_DEPENDENCIES = [
  "app-tests",
  "classify",
  "rust-checks",
  "static-contracts",
  "windows-checks",
] as const;

const verifySelectedWindowsGate = (jobs: UnknownRecord, workflowName: string): void => {
  const windows = requireRecord(jobs["windows-checks"], `${workflowName} Windows job`);
  if (
    windows.needs !== "classify" ||
    windows.if !== "${{ fromJSON(needs.classify.outputs.plan).windowsChecks }}" ||
    windows.uses !== "./.github/workflows/_windows-checks.yml"
  ) {
    throw new Error(`${workflowName} must run Windows checks exactly when the plan selects them.`);
  }
};

const verifyChangedStaticAudit = (
  jobs: UnknownRecord,
  classify: UnknownRecord,
  workflowName: string,
  baseOutput: string,
): void => {
  const label = `${workflowName} static contracts`;
  const job = requireRecord(jobs["static-contracts"], label);
  const inputs = requireRecord(job.with, `${label} inputs`);
  const outputs = requireRecord(classify.outputs, `${workflowName} classify outputs`);
  const changes = Array.isArray(classify.steps)
    ? classify.steps.filter(isRecord).find((step) => step.id === "changes")
    : undefined;
  const classifiedBase =
    /arguments\+=\(--base "\$\{BASE_SHA\}"\)\n\s+printf 'base_sha=%s\\n' "\$\{BASE_SHA\}" >> "\$\{GITHUB_OUTPUT\}"/u;
  if (
    job.uses !== STATIC_WORKFLOW ||
    !declaredNeeds(job.needs, label).has("classify") ||
    inputs.base_sha !== `\${{ needs.classify.outputs.${baseOutput} }}` ||
    outputs[baseOutput] !== "${{ steps.changes.outputs.base_sha }}" ||
    changes?.if !== undefined ||
    typeof changes?.run !== "string" ||
    !classifiedBase.test(changes.run)
  ) {
    throw new Error(`${label} must audit against the same base as change classification.`);
  }
};

export const verifyMainCiBaseContract = (workflow: UnknownRecord): void => {
  const concurrency = requireRecord(workflow.concurrency, "Main CI concurrency");
  if (
    concurrency.group !==
      "${{ github.event_name == 'push' && format('main-ci-{0}', github.ref) || format('main-ci-run-{0}', github.run_id) }}" ||
    concurrency["cancel-in-progress"] !== false
  ) {
    throw new Error("Main CI must let the active push finish and isolate manual runs.");
  }
  const jobs = requireRecord(workflow.jobs, "Main CI jobs");
  verifySelectedWindowsGate(jobs, "Main CI");
  const classify = requireRecord(jobs.classify, "Main CI classify job");
  const base = Array.isArray(classify.steps)
    ? classify.steps.filter(isRecord).find((step) => step.id === "base")
    : undefined;
  // The command also identifies successful runs eligible to certify a comparison base.
  if (base?.run !== MAIN_CI_BASE_COMMAND || base.if !== undefined) {
    throw new Error("Main CI classify must always run the last-green comparison base resolver.");
  }
  verifyChangedStaticAudit(jobs, classify, "Main CI", "audit_base_sha");

  const complete = requireRecord(jobs.complete, "Main CI complete job");
  requireExactEntries(
    [...declaredNeeds(complete.needs, "Main CI complete")].sort(),
    SELECTED_GATE_DEPENDENCIES,
    "Main CI complete dependencies",
  );
  const env = requireRecord(complete.env, "Main CI complete environment");
  const steps = Array.isArray(complete.steps) ? complete.steps.filter(isRecord) : [];
  const verify = steps.find((step) => step.id === "verify");
  if (
    complete.if !== "always()" ||
    complete["continue-on-error"] !== undefined ||
    env.CI_GATE_PLAN_JSON !== "${{ needs.classify.outputs.plan }}" ||
    env.CI_NEEDS_JSON !== "${{ toJSON(needs) }}" ||
    verify?.run !== "node --no-warnings scripts/ci/verify-required-gates.ts" ||
    verify.if !== undefined ||
    verify["continue-on-error"] !== undefined
  ) {
    throw new Error("Main CI complete must always enforce the selected gate results.");
  }

  const report = steps.find(
    (step) => step.run === "node --no-warnings scripts/ci/write-main-ci-verdict.ts",
  );
  const reportEnv = requireRecord(report?.env, "Main CI verdict environment");
  const upload = steps.find((step) => isRecord(step.with) && step.with.name === "main-ci-verdict");
  if (
    report?.if !== "always()" ||
    reportEnv.CI_GATE_OUTCOME !== "${{ steps.verify.outcome }}" ||
    reportEnv.CI_BASE_SHA !== "${{ needs.classify.outputs.base_sha }}" ||
    upload?.if !== "always()"
  ) {
    throw new Error("Main CI must publish the verdict even when verification fails.");
  }

  const issue = steps.find(
    (step) => step.run === "node --no-warnings scripts/ci/update-main-ci-issue.ts",
  );
  const issueEnv = requireRecord(issue?.env, "Main CI red-main issue environment");
  const permissions = requireRecord(complete.permissions, "Main CI complete permissions");
  const workflowPermissions = requireRecord(workflow.permissions, "Main CI workflow permissions");
  const otherIssueWriters = Object.entries(jobs).some(
    ([id, job]) =>
      id !== "complete" &&
      isRecord(job) &&
      (job.permissions === "write-all" ||
        (isRecord(job.permissions) && job.permissions.issues === "write")),
  );
  if (
    Object.keys(permissions).length !== 3 ||
    permissions.actions !== "read" ||
    permissions.contents !== "read" ||
    permissions.issues !== "write" ||
    workflowPermissions.issues !== undefined ||
    otherIssueWriters ||
    report?.id !== "verdict" ||
    issueEnv.GITHUB_TOKEN !== "${{ github.token }}" ||
    issueEnv.CI_GATE_OUTCOME !== "${{ steps.verify.outcome }}" ||
    issue?.if !==
      "${{ !cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.verdict.outcome == 'success' && (steps.verify.outcome == 'failure' || success()) }}"
  ) {
    throw new Error(
      "Only Main CI complete may update the red-main issue for a finished main push.",
    );
  }
};

const referencedNeeds = (value: unknown): ReadonlySet<string> => {
  const references = new Set<string>();
  const visit = (candidate: unknown): void => {
    if (typeof candidate === "string") {
      for (const match of candidate.matchAll(/\bneeds\.([A-Za-z_][A-Za-z0-9_-]*)\b/gu)) {
        const name = match[1];
        if (name) references.add(name);
      }
      return;
    }
    if (Array.isArray(candidate)) {
      for (const entry of candidate) visit(entry);
      return;
    }
    if (typeof candidate !== "object" || candidate === null) return;
    for (const entry of Object.values(candidate)) visit(entry);
  };
  visit(value);
  return references;
};

const declaredNeeds = (value: unknown, label: string): ReadonlySet<string> => {
  if (value === undefined) return new Set();
  if (typeof value === "string") return new Set([value]);
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
    return new Set(value);
  }
  throw new Error(`${label} needs must be a job id or array of job ids.`);
};

export const verifyPreMergeCiContract = (workflow: UnknownRecord): void => {
  const triggers = requireRecord(workflow.on, "Pre-merge CI triggers");
  const pullRequest = requireRecord(triggers.pull_request, "Pre-merge CI pull_request trigger");
  const activities = pullRequest.types;
  if (
    Object.keys(pullRequest).length !== 1 ||
    !Array.isArray(activities) ||
    !activities.every((activity): activity is string => typeof activity === "string")
  ) {
    throw new Error("Pre-merge CI must run on unfiltered pull requests.");
  }
  requireExactEntries(
    [...activities].sort(),
    ["labeled", "opened", "ready_for_review", "reopened", "synchronize"],
    "Pre-merge CI pull request activities",
  );
  const mergeGroup = requireRecord(triggers.merge_group, "Pre-merge CI merge_group trigger");
  if (
    Object.keys(mergeGroup).length !== 1 ||
    !Array.isArray(mergeGroup.types) ||
    mergeGroup.types.length !== 1 ||
    mergeGroup.types[0] !== "checks_requested"
  ) {
    throw new Error("Pre-merge CI must run for every merge-group check request.");
  }

  const concurrency = requireRecord(workflow.concurrency, "Pre-merge CI concurrency");
  if (
    concurrency.group !==
      "ci-${{ github.event_name }}-${{ github.event_name == 'merge_group' && github.run_id || github.event.pull_request.number || github.ref }}" ||
    concurrency["cancel-in-progress"] !== "${{ github.event_name != 'merge_group' }}"
  ) {
    throw new Error("Pre-merge CI must isolate merge-group runs and allow superseding PR runs.");
  }

  const jobs = requireRecord(workflow.jobs, "Pre-merge CI jobs");
  const classify = requireRecord(jobs.classify, "Pre-merge CI classify job");
  const changes = Array.isArray(classify.steps)
    ? classify.steps.filter(isRecord).find((step) => step.id === "changes")
    : undefined;
  const diff = requireRecord(changes?.env, "Pre-merge CI comparison range");
  if (
    classify.if !== undefined ||
    changes === undefined ||
    changes.if !== undefined ||
    diff.DRAFT_PLAN !==
      "${{ github.event_name == 'pull_request' && github.event.pull_request.draft && !contains(github.event.pull_request.labels.*.name, 'ci:full') }}" ||
    typeof changes.run !== "string" ||
    !changes.run.includes("arguments+=(--draft)") ||
    diff.BASE_SHA !==
      "${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha }}" ||
    diff.HEAD_SHA !==
      "${{ github.event_name != 'merge_group' && github.sha || github.event.merge_group.head_sha }}"
  ) {
    throw new Error("Pre-merge CI must classify the event range and honor the draft opt-in.");
  }

  verifySelectedWindowsGate(jobs, "Pre-merge CI");
  verifyChangedStaticAudit(jobs, classify, "Pre-merge CI", "base_sha");

  const required = requireRecord(jobs.required, "Pre-merge CI required job");
  requireExactEntries(
    [...declaredNeeds(required.needs, "Pre-merge CI required")].sort(),
    SELECTED_GATE_DEPENDENCIES,
    "Pre-merge CI required dependencies",
  );
  const verifier = Array.isArray(required.steps)
    ? required.steps.filter(isRecord).find((step) => step.id === "verify")
    : undefined;
  const env = requireRecord(verifier?.env, "Pre-merge CI required verifier environment");
  if (
    required.name !== "required" ||
    required.if !== "always()" ||
    required["continue-on-error"] !== undefined ||
    verifier?.if !== undefined ||
    verifier?.["continue-on-error"] !== undefined ||
    verifier?.run !== "node --no-warnings scripts/ci/verify-required-gates.ts" ||
    env.CI_GATE_PLAN_JSON !== "${{ needs.classify.outputs.plan }}" ||
    env.CI_NEEDS_JSON !== "${{ toJSON(needs) }}" ||
    env.CI_CLASSIFIER_RESULT !== undefined
  ) {
    throw new Error("Pre-merge CI required must always enforce the selected gate results.");
  }
};

export const verifyWindowsCiContracts = (full: UnknownRecord, slim: UnknownRecord): void => {
  const triggers = requireRecord(full.on, "Full Windows triggers");
  requireExactEntries(
    Object.keys(triggers).sort(),
    ["push", "schedule", "workflow_dispatch"],
    "Full Windows triggers",
  );
  const push = requireRecord(triggers.push, "Full Windows push trigger");
  requireExactEntries(
    Array.isArray(push.branches) ? push.branches : [],
    ["codex/windows-**"],
    "Full Windows push branches",
  );
  const dispatch = requireRecord(triggers.workflow_dispatch, "Full Windows dispatch");
  const inputs = requireRecord(dispatch.inputs, "Full Windows dispatch inputs");
  const reprobe = requireRecord(inputs.installer_run_id, "Full Windows installer re-probe");
  if (reprobe.type !== "string" || reprobe.default !== "") {
    throw new Error("Full Windows must allow an optional installer re-probe on dispatch.");
  }

  const slimTriggers = requireRecord(slim.on, "Slim Windows triggers");
  requireExactEntries(Object.keys(slimTriggers), ["workflow_call"], "Slim Windows triggers");
  const jobs = requireRecord(slim.jobs, "Slim Windows jobs");
  const native = requireRecord(jobs.native, "Slim Windows native job");
  if (
    Object.keys(jobs).length !== 1 ||
    native["runs-on"] !== "windows-latest" ||
    native.strategy !== undefined ||
    native.if !== undefined ||
    native["continue-on-error"] !== undefined
  ) {
    throw new Error("Slim Windows must require one native x64 job.");
  }
};

export const verifyNightlyMacApplicationContracts = (workflow: UnknownRecord): void => {
  const jobs = requireRecord(workflow.jobs, "Nightly CI jobs");
  const macJob = requireRecord(jobs["app-tests-macos"], "Nightly CI macOS application job");
  const inputs = requireRecord(macJob.with, "Nightly CI macOS application inputs");
  const linuxInputs = reusableInputs(workflow, "app-tests", "Nightly CI");
  if (
    inputs.runner !== "macos-26" ||
    typeof inputs.timing_prefix !== "string" ||
    inputs.timing_prefix === linuxInputs.timing_prefix
  ) {
    throw new Error(
      "Nightly CI must reuse the application workflow on macos-26 with distinct artifacts.",
    );
  }
  requireFullAppTestMatrix(workflow, "app-tests-macos", "Nightly CI");

  const otherMacJobs = Object.values(jobs).filter(
    (job) =>
      isRecord(job) && typeof job["runs-on"] === "string" && job["runs-on"].startsWith("macos-"),
  ).length;
  const parallel = inputs.max_parallel;
  if (
    typeof parallel !== "number" ||
    !Number.isInteger(parallel) ||
    parallel < 1 ||
    parallel + otherMacJobs > 5
  ) {
    throw new Error(
      "Nightly CI must fit its application matrix and other macOS jobs in five slots.",
    );
  }

  const complete = requireRecord(jobs.complete, "Nightly CI complete job");
  if (
    complete.if !== "always()" ||
    !declaredNeeds(complete.needs, "Nightly CI complete").has("app-tests-macos")
  ) {
    throw new Error("Nightly CI complete must always require the macOS application matrix.");
  }
};

/** Electron UI coverage belongs only to the curated Nightly job. */
export const verifyElectronE2eWorkflowContracts = (
  workflow: UnknownRecord,
  workflowName: string,
): void => {
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  const e2eJobs = Object.entries(jobs).filter(([, rawJob]) => {
    const job = requireRecord(rawJob, `${workflowName} job`);
    if (!Array.isArray(job.steps)) return false;
    return job.steps.some(
      (step) =>
        typeof step === "object" &&
        step !== null &&
        typeof step.run === "string" &&
        /\btest:e2e(?::[\w-]+)?\b/u.test(step.run),
    );
  });
  if (workflowName !== ".github/workflows/ci-nightly.yml") {
    if (e2eJobs.length > 0) {
      throw new Error(`${workflowName} must leave Electron E2E to Nightly CI.`);
    }
    return;
  }
  requireExactEntries(
    e2eJobs.map(([name]) => name),
    ["electron-e2e"],
    "Nightly CI Electron E2E jobs",
  );
  const job = requireRecord(jobs["electron-e2e"], "Nightly CI Electron E2E job");
  if (job["runs-on"] !== "macos-26") {
    throw new Error("Nightly CI Electron E2E must use the standard macos-26 runner.");
  }
  const steps = job.steps as readonly UnknownRecord[];
  const commands = steps.flatMap((step) =>
    typeof step.run === "string" && /\btest:e2e\b/u.test(step.run) ? [step.run] : [],
  );
  if (commands.length !== 1 || !/\bvp run test:e2e:nightly$/u.test(commands[0] ?? "")) {
    throw new Error("Nightly CI Electron E2E must run the shared test:e2e:nightly selection.");
  }
  const complete = requireRecord(jobs.complete, "Nightly CI complete job");
  if (
    complete.if !== "always()" ||
    !declaredNeeds(complete.needs, "Nightly CI complete").has("electron-e2e")
  ) {
    throw new Error("Nightly CI complete must always require Electron E2E.");
  }
};

const RUST_CACHE_VARIABLES = ["RUSTC_WRAPPER", "SCCACHE_GHA_ENABLED"] as const;
const RUST_CACHE_ASSIGNMENT = /\b(?:RUSTC_WRAPPER|SCCACHE_GHA_ENABLED)=/u;

/**
 * The compiler cache only makes builds faster. `.github/actions/setup-rust-ci` enables it once
 * sccache is installed, so a workflow that sets it itself would fail when the download does.
 */
export const verifyRustCacheOwnership = (workflow: UnknownRecord, workflowName: string): void => {
  const owners: string[] = [];
  const inspectEnvironment = (environment: unknown, label: string): void => {
    if (typeof environment !== "object" || environment === null) return;
    for (const name of RUST_CACHE_VARIABLES)
      if (Object.hasOwn(environment, name)) owners.push(`${label} sets ${name}`);
  };
  inspectEnvironment(workflow.env, workflowName);
  const jobs =
    workflow.jobs === undefined ? {} : requireRecord(workflow.jobs, `${workflowName} jobs`);
  for (const [jobName, rawJob] of Object.entries(jobs)) {
    const job = requireRecord(rawJob, `${workflowName} ${jobName} job`);
    inspectEnvironment(job.env, `${workflowName} ${jobName}`);
    if (!Array.isArray(job.steps)) continue;
    job.steps.forEach((candidate: unknown, index) => {
      if (typeof candidate !== "object" || candidate === null) return;
      const step = candidate as UnknownRecord;
      const label = `${workflowName} ${jobName} step ${index + 1}`;
      inspectEnvironment(step.env, label);
      if (typeof step.run === "string" && RUST_CACHE_ASSIGNMENT.test(step.run))
        owners.push(`${label} assigns a Rust cache variable`);
    });
  }
  if (owners.length > 0) {
    throw new Error(
      `Only .github/actions/setup-rust-ci enables the Rust compiler cache: ${owners.join("; ")}.`,
    );
  }
};

export const verifyDirectNeedsContracts = (workflow: UnknownRecord, workflowName: string): void => {
  const jobs = requireRecord(workflow.jobs, `${workflowName} jobs`);
  for (const [jobName, rawJob] of Object.entries(jobs)) {
    const job = requireRecord(rawJob, `${workflowName} ${jobName} job`);
    const available = declaredNeeds(job.needs, `${workflowName} ${jobName}`);
    const missing = [...referencedNeeds(job)].filter((name) => !available.has(name)).sort();
    if (missing.length > 0) {
      throw new Error(
        `${workflowName} ${jobName} references undeclared direct needs: ${missing.join(", ")}.`,
      );
    }
  }
};

const main = (): void => {
  verifyFullPlanWorkflow(
    readWorkflow(path.join(repositoryRoot, ".github/workflows/_full-ci-plan.yml")),
  );
  const nightly = readWorkflow(path.join(repositoryRoot, ".github/workflows/ci-nightly.yml"));
  verifyFullCiContracts(nightly);
  verifyNightlyMacApplicationContracts(nightly);
  verifyNightlyTierContract(nightly, "complete");
  const certification = readWorkflow(
    path.join(repositoryRoot, ".github/workflows/_certify-release-source.yml"),
  );
  verifyFullCiContracts(certification, "Release certification");
  verifyNightlyTierContract(certification, "certify");
  verifyAppTestMatrixContracts(
    readWorkflow(path.join(repositoryRoot, ".github/workflows/_app-tests.yml")),
  );
  const pr = readWorkflow(path.join(repositoryRoot, ".github/workflows/ci.yml"));
  const main = readWorkflow(path.join(repositoryRoot, MAIN_CI_WORKFLOW_PATH));
  verifyPreMergeCiContract(pr);
  verifyMainCiBaseContract(main);
  verifyCachedAppCaller(pr, "Pre-merge CI");
  verifyCachedAppCaller(main, "Main CI");
  verifyWindowsCiContracts(
    readWorkflow(path.join(repositoryRoot, ".github/workflows/windows.yml")),
    readWorkflow(path.join(repositoryRoot, ".github/workflows/_windows-checks.yml")),
  );
  for (const workflowPath of workflowFiles()) {
    const workflow = readWorkflow(workflowPath);
    const workflowName = relativeRepositoryPath(workflowPath);
    verifyElectronE2eWorkflowContracts(workflow, workflowName);
    verifyDirectNeedsContracts(workflow, workflowName);
    verifyRustCacheOwnership(workflow, workflowName);
  }
  process.stdout.write("Verified CI matrix coverage and prerequisite isolation.\n");
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main();
}
