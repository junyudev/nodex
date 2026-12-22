import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

// GitHub drops an unassigned job after 15 minutes, so this waits out about two hours of shortage.
const MAX_RUN_ATTEMPTS = 8;
// Each Nightly Release resolves the newest verified candidate, so a later run makes a retry moot.
const NIGHTLY_RELEASE_WORKFLOW = ".github/workflows/nightly-release.yml";
const HOSTED_RUNNER_NOT_ACQUIRED =
  "The job was not acquired by Runner of type hosted even after multiple attempts";

const aggregateGateSteps = new Map([
  ["main complete", "Require every selected main gate"],
  ["nightly complete", "Require every nightly gate"],
]);

export interface WorkflowJob {
  readonly id: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly runner_id: number | null;
  readonly runner_name: string | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly steps: readonly { readonly name: string; readonly conclusion: string | null }[];
}

function couldBeUnacquired(job: WorkflowJob): boolean {
  return (
    (job.conclusion === "failure" ||
      job.conclusion === "cancelled" ||
      job.conclusion === "timed_out") &&
    (job.runner_id === null || job.runner_id === 0) &&
    !job.runner_name &&
    job.steps.length === 0
  );
}

function isPassing(conclusion: string | null): boolean {
  return conclusion === "success" || conclusion === "skipped" || conclusion === "neutral";
}

function isDownstreamGateFailure(job: WorkflowJob, unacquired: readonly WorkflowJob[]): boolean {
  const gateStep = aggregateGateSteps.get(job.name);
  if (gateStep === undefined || job.conclusion !== "failure") return false;
  // Timing is necessary, but an unrelated test or diagnostic step can also fail later.
  const failedSteps = job.steps.filter((step) => !isPassing(step.conclusion));
  const startedAt = Date.parse(job.started_at ?? "");
  return (
    failedSteps.length === 1 &&
    failedSteps[0]?.name === gateStep &&
    failedSteps[0].conclusion === "failure" &&
    unacquired.some((missing) => Date.parse(missing.completed_at ?? "") <= startedAt)
  );
}

export function decideRunnerShortageRetry(
  attempt: number,
  jobs: readonly WorkflowJob[],
  hostedShortages: ReadonlySet<number>,
  superseded = false,
): {
  readonly retry: boolean;
  readonly reason: string;
  readonly unacquired: readonly WorkflowJob[];
} {
  const unacquired = jobs.filter((job) => couldBeUnacquired(job) && hostedShortages.has(job.id));
  if (attempt >= MAX_RUN_ATTEMPTS) {
    return { retry: false, reason: "attempt limit reached", unacquired };
  }
  if (superseded) {
    return {
      retry: false,
      reason: "a later Nightly Release resolves a newer candidate",
      unacquired,
    };
  }
  if (unacquired.length === 0) {
    return { retry: false, reason: "no confirmed hosted runner shortages", unacquired };
  }

  const independentFailure = jobs.find(
    (job) =>
      !isPassing(job.conclusion) &&
      !unacquired.includes(job) &&
      !isDownstreamGateFailure(job, unacquired),
  );
  if (independentFailure) {
    return {
      retry: false,
      reason: `unexplained failure in ${independentFailure.name}`,
      unacquired,
    };
  }
  return { retry: true, reason: "hosted runner shortages explain the failure", unacquired };
}

interface WorkflowRun {
  readonly path: string;
  readonly run_attempt: number;
  readonly run_number: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly workflow_id: number;
}

function githubApi(...args: string[]): string {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 30_000,
  });
}

function writeSummary(
  run: string,
  attempt: number,
  decision: string,
  jobs: readonly WorkflowJob[],
) {
  const names = jobs.map((job) => job.name).join(", ") || "none confirmed";
  const line =
    `Run ${run} attempt ${attempt}: ${decision}. Never-acquired jobs: ${names}.`.replace(
      /[\r\n]+/gu,
      " ",
    ) + "\n";
  process.stdout.write(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line);
}

function main(): void {
  const { GITHUB_REPOSITORY: repository, FAILED_RUN_ID: runId, FAILED_RUN_ATTEMPT } = process.env;
  const attempt = Number(FAILED_RUN_ATTEMPT);
  if (
    !repository ||
    !runId ||
    !/^\d+$/u.test(runId) ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  ) {
    throw new Error("The repository, failed run ID, and positive run attempt are required.");
  }

  const repositoryPath = `repos/${repository}`;
  const runPath = `${repositoryPath}/actions/runs/${runId}`;
  const readRun = () => JSON.parse(githubApi(runPath)) as WorkflowRun;
  const isCurrentFailure = (run = readRun()) =>
    run.run_attempt === attempt && run.status === "completed" && run.conclusion === "failure";
  const run = readRun();
  if (!isCurrentFailure(run)) {
    writeSummary(
      runId,
      attempt,
      "No retry because this is no longer the current failed attempt",
      [],
    );
    return;
  }

  const pages = JSON.parse(
    githubApi("--paginate", "--slurp", `${runPath}/attempts/${attempt}/jobs?per_page=100`),
  ) as { jobs: WorkflowJob[] }[];
  const jobs = pages.flatMap((page) => page.jobs);
  const hostedShortages = new Set(
    jobs
      .filter(couldBeUnacquired)
      .filter((job) => {
        const annotations = JSON.parse(
          githubApi(
            "--paginate",
            "--slurp",
            `${repositoryPath}/check-runs/${job.id}/annotations?per_page=100`,
          ),
        ) as { message: string }[][];
        return annotations
          .flat()
          .some(({ message }) => message.includes(HOSTED_RUNNER_NOT_ACQUIRED));
      })
      .map((job) => job.id),
  );

  const superseded =
    run.path === NIGHTLY_RELEASE_WORKFLOW &&
    (
      JSON.parse(
        githubApi(
          `${repositoryPath}/actions/workflows/${run.workflow_id}/runs?branch=main&per_page=1`,
        ),
      ) as { workflow_runs: WorkflowRun[] }
    ).workflow_runs.some((later) => later.run_number > run.run_number);
  const { retry, reason, unacquired } = decideRunnerShortageRetry(
    attempt,
    jobs,
    hostedShortages,
    superseded,
  );
  if (!retry) {
    writeSummary(runId, attempt, `No retry because ${reason}`, unacquired);
    return;
  }
  // Someone may have requested a rerun while we were reading the jobs and annotations.
  if (!isCurrentFailure()) {
    writeSummary(
      runId,
      attempt,
      "No retry because this is no longer the current failed attempt",
      unacquired,
    );
    return;
  }

  githubApi("--method", "POST", `${runPath}/rerun-failed-jobs`);
  writeSummary(runId, attempt, `Retry requested because ${reason}`, unacquired);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
