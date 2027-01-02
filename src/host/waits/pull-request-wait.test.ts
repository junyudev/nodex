import { describe, expect, it } from "vitest";
import {
  pullRequestSnapshot,
  readPullRequestWait,
  type PullRequestWaitResponse,
} from "./pull-request-wait";

type Node = NonNullable<
  NonNullable<
    NonNullable<PullRequestWaitResponse["data"]["repository"]>["pullRequest"]
  >["commits"]["nodes"][number]
>["commit"];

const run = (
  id: number,
  name: string,
  status: string,
  conclusion: string | null = null,
  suite = "ci",
) => ({
  __typename: "CheckRun" as const,
  databaseId: id,
  name,
  status,
  conclusion,
  completedAt: status === "COMPLETED" ? "2026-12-14T13:37:07Z" : null,
  detailsUrl: `https://github.com/o/r/runs/${id}`,
  checkSuite: { id: suite },
});

/** One run of the CI workflow; `runs` counts the check runs GitHub has for it so far. */
const workflow = (
  id: string,
  runs: number,
  status = "COMPLETED",
  conclusion: string | null = status === "COMPLETED" ? "SUCCESS" : null,
  runNumber = 1,
) => ({
  id,
  status,
  conclusion,
  app: { name: "GitHub Actions" },
  checkRuns: { totalCount: runs },
  workflowRun: {
    url: `https://github.com/o/r/actions/${id}`,
    event: "pull_request",
    runNumber,
    workflow: { id: "W1", name: "CI" },
  },
});
/** The suite GitHub opens for an installed app that never reports. */
const idle = {
  id: "idle",
  status: "QUEUED",
  conclusion: null,
  app: { name: "Idle app" },
  checkRuns: { totalCount: 0 },
  workflowRun: null,
};
const bot = (state: string, createdAt = "2026-12-14T13:30:00Z") => ({
  __typename: "StatusContext" as const,
  context: "review-bot",
  state,
  targetUrl: null,
  createdAt,
});

function response(
  commit: Partial<Node>,
  pull: {
    state?: "OPEN" | "CLOSED" | "MERGED";
    mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
    reviews?: unknown[];
  } = {},
): PullRequestWaitResponse {
  return {
    data: {
      repository: {
        pullRequest: {
          number: 374,
          state: pull.state ?? "OPEN",
          isDraft: false,
          headRefOid: "0fd08d1841aa",
          baseRefName: "main",
          mergeable: pull.mergeable ?? "MERGEABLE",
          reviews: { nodes: (pull.reviews ?? []) as never },
          commits: {
            nodes: [
              {
                commit: {
                  oid: "0fd08d1841aa",
                  checkSuites: { nodes: [] },
                  statusCheckRollup: null,
                  ...commit,
                },
              },
            ],
          },
        },
      },
    },
  };
}

const rollup = (nodes: unknown[]) => ({
  contexts: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: nodes as never },
});

const read = (value: PullRequestWaitResponse, until: "checks" | "review" | "merge" = "checks") =>
  readPullRequestWait(until, pullRequestSnapshot([value])!, Date.parse("2026-12-14T13:00:00Z"));

describe("pull request Waits", () => {
  it("keep waiting while a workflow is unfinished, even if every visible run completed", () => {
    // A workflow whose later jobs depend on earlier ones creates them only after those finish, and
    // one that waits for its turn has none at all.
    for (const runs of [1, 0]) {
      const reading = read(
        response({
          checkSuites: { nodes: [workflow("ci", runs, "IN_PROGRESS"), idle] },
          statusCheckRollup: rollup([
            ...(runs ? [run(1, "lint", "COMPLETED", "SUCCESS")] : []),
            bot("SUCCESS"),
          ]),
        }),
      );
      expect(reading.probe.kind).toBe("pending");
      expect(reading.summary).toContain("workflow still running");
    }
    const pending = read(
      response({ statusCheckRollup: rollup([run(1, "pending-job", "IN_PROGRESS")]) }),
    );
    expect(pending.summary).toContain("pending-job");
  });

  it("refuses a partial result or pages that straddle a push", () => {
    const first = response({ statusCheckRollup: rollup([run(1, "test", "COMPLETED", "SUCCESS")]) });
    const changed = response({ oid: "aabbed" });
    expect(pullRequestSnapshot([first, changed])).toBeNull();
    expect(
      pullRequestSnapshot([
        response({ statusCheckRollup: rollup([run(1, "test", "COMPLETED", "SUCCESS"), null]) }),
      ]),
    ).toBeNull();
  });

  it("wait for CI to start instead of calling an empty head finished", () => {
    expect(read(response({})).summary).toBe("No checks have started on 0fd08d1 yet");
  });

  it("settle on the newest status per context and name the failures", () => {
    const reading = read(
      response({
        checkSuites: { nodes: [workflow("ci", 2, "COMPLETED", "FAILURE")] },
        statusCheckRollup: rollup([
          run(1, "required", "COMPLETED", "SUCCESS"),
          run(2, "app unit x64", "COMPLETED", "FAILURE"),
          bot("PENDING", "2026-12-14T13:01:00Z"),
          bot("SUCCESS"),
        ]),
      }),
    );
    expect(reading.probe).toMatchObject({
      kind: "settled",
      report:
        "1 of 3 checks failed on PR #374 (0fd08d1): app unit x64 https://github.com/o/r/runs/2.",
    });
    expect(reading.failed).toBe(true);
    expect(reading.settledAtMs).toBe(Date.parse("2026-12-14T13:37:07Z"));
  });

  it("say what ran, so a head whose CI never started does not read as passed", () => {
    const commit = { checkSuites: { nodes: [idle] }, statusCheckRollup: rollup([bot("SUCCESS")]) };
    const none = "No GitHub Actions workflow has run on this commit.";
    expect(read(response(commit)).probe).toMatchObject({
      kind: "settled",
      report: `The only check passed on PR #374 (0fd08d1): review-bot. ${none}`,
    });
    const conflict =
      "PR #374 (0fd08d1) conflicts with main, so GitHub starts no pull_request workflows on it until the conflict is resolved.";
    const conflicting = { mergeable: "CONFLICTING" } as const;
    expect(read(response(commit, conflicting)).probe).toMatchObject({
      kind: "settled",
      report: `${conflict} The only check passed: review-bot. ${none}`,
    });
    // Nothing will start, so there is nothing to wait for.
    expect(read(response({}, conflicting)).probe).toMatchObject({
      kind: "settled",
      report: `${conflict} ${none}`,
    });
    // CI that ran before the conflict still counts, and CI still running is still awaited.
    const ran = (status: string) =>
      read(
        response(
          {
            checkSuites: { nodes: [workflow("ci", 2, status)] },
            statusCheckRollup: rollup([
              run(1, "lint", "COMPLETED", "SUCCESS"),
              run(2, "test", "COMPLETED", "SKIPPED"),
              bot("SUCCESS"),
            ]),
          },
          conflicting,
        ),
      );
    expect(ran("COMPLETED")).toMatchObject({
      probe: { report: `${conflict} All 3 checks passed: CI (2), review-bot.` },
      // The next push still cannot start CI.
      failed: true,
    });
    expect(read(response(commit)).failed).toBe(false);
    expect(ran("IN_PROGRESS")).toMatchObject({
      probe: { kind: "pending" },
      summary: "Conflicts with main · 3 of 3 checks finished on 0fd08d1 · workflow still running",
    });
  });

  it("stay provisional until GitHub works out whether the pull request conflicts", () => {
    const commit = { statusCheckRollup: rollup([bot("SUCCESS")]) };
    const unknown = read(response(commit, { mergeable: "UNKNOWN" }));
    expect(unknown).toMatchObject({ provisional: true, settledAtMs: null });
    const known = read(response(commit));
    expect(known.provisional).toBeUndefined();
    // The answer starts the settling minute over.
    expect(known.probe).not.toMatchObject({ key: (unknown.probe as { key: string }).key });
  });

  it("read a workflow by its newest run, even one that failed before it had a job", () => {
    const replaced = workflow("old", 1, "COMPLETED", "CANCELLED", 1);
    const nodes = [run(1, "test", "COMPLETED", "CANCELLED", "old")];
    expect(
      read(
        response({
          checkSuites: { nodes: [workflow("ci", 1, "COMPLETED", "SUCCESS", 2), replaced] },
          statusCheckRollup: rollup([...nodes, run(2, "test", "COMPLETED", "SUCCESS")]),
        }),
      ).probe,
    ).toMatchObject({ report: "The only check passed on PR #374 (0fd08d1): CI." });
    expect(
      read(
        response({
          checkSuites: { nodes: [workflow("ci", 0, "COMPLETED", "STARTUP_FAILURE", 2), replaced] },
          statusCheckRollup: rollup([...nodes, bot("SUCCESS")]),
        }),
      ).probe,
    ).toMatchObject({
      report: "1 of 2 checks failed on PR #374 (0fd08d1): CI https://github.com/o/r/actions/ci.",
    });
  });

  it("end a checks Wait when the pull request is merged or closed first", () => {
    const merged = read(response({}, { state: "MERGED" }));
    expect(merged.probe).toMatchObject({ kind: "settled", report: "PR #374 was merged." });
    expect(merged.failed).toBeUndefined();
    expect(read(response({}, { state: "CLOSED" })).failed).toBe(true);
  });

  it("count only reviews submitted after the Wait began", () => {
    const review = (id: string, submittedAt: string, state: string) => ({
      id,
      state,
      submittedAt,
      body: "Looks good",
      author: { login: "alice" },
    });
    expect(
      read(response({}, { reviews: [review("a", "2026-12-14T12:00:00Z", "APPROVED")] }), "review")
        .probe.kind,
    ).toBe("pending");
    const after = (state: string) =>
      read(response({}, { reviews: [review("b", "2026-12-14T14:00:00Z", state)] }), "review");
    expect(after("CHANGES_REQUESTED")).toMatchObject({
      probe: {
        kind: "settled",
        key: "b",
        report: "alice requested changes on PR #374. Review: Looks good",
      },
      failed: true,
    });
    expect(after("APPROVED").failed).toBe(false);
  });
});
