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

const run = (id: number, name: string, status: string, conclusion: string | null = null) => ({
  __typename: "CheckRun" as const,
  databaseId: id,
  name,
  status,
  conclusion,
  completedAt: status === "COMPLETED" ? "2026-12-14T13:37:07Z" : null,
  detailsUrl: `https://github.com/o/r/runs/${id}`,
});

function response(
  commit: Partial<Node>,
  pull: { state?: "OPEN" | "CLOSED" | "MERGED"; reviews?: unknown[] } = {},
): PullRequestWaitResponse {
  return {
    data: {
      repository: {
        pullRequest: {
          number: 374,
          state: pull.state ?? "OPEN",
          isDraft: false,
          headRefOid: "0fd08d1841aa",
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
  it("keep waiting while a suite with runs is unfinished, even if every visible run completed", () => {
    // A workflow whose later jobs depend on earlier ones creates them only after those finish.
    const reading = read(
      response({
        checkSuites: {
          nodes: [
            { status: "IN_PROGRESS", checkRuns: { totalCount: 1 } },
            { status: "QUEUED", checkRuns: { totalCount: 0 } },
          ],
        },
        statusCheckRollup: rollup([run(1, "lint", "COMPLETED", "SUCCESS")]),
      }),
    );
    expect(reading.probe.kind).toBe("pending");
    expect(reading.summary).toContain("workflow still running");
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
        checkSuites: { nodes: [{ status: "COMPLETED", checkRuns: { totalCount: 2 } }] },
        statusCheckRollup: rollup([
          run(1, "required", "COMPLETED", "SUCCESS"),
          run(2, "app unit x64", "COMPLETED", "FAILURE"),
          {
            __typename: "StatusContext",
            context: "review-bot",
            state: "PENDING",
            targetUrl: null,
            createdAt: "2026-12-14T13:01:00Z",
          },
          {
            __typename: "StatusContext",
            context: "review-bot",
            state: "SUCCESS",
            targetUrl: null,
            createdAt: "2026-12-14T13:30:00Z",
          },
        ]),
      }),
    );
    expect(reading.probe).toMatchObject({
      kind: "settled",
      report:
        "CI finished on PR #374 (0fd08d1): failed: app unit x64 https://github.com/o/r/runs/2; 2 passed.",
    });
    expect(reading.settledAtMs).toBe(Date.parse("2026-12-14T13:37:07Z"));
  });

  it("end a checks Wait when the pull request is merged first", () => {
    expect(read(response({}, { state: "MERGED" })).probe).toMatchObject({
      kind: "settled",
      report: "PR #374 was merged.",
    });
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
    expect(
      read(
        response({}, { reviews: [review("b", "2026-12-14T14:00:00Z", "CHANGES_REQUESTED")] }),
        "review",
      ).probe,
    ).toMatchObject({
      kind: "settled",
      key: "b",
      report: "alice requested changes on PR #374. Review: Looks good",
    });
  });
});
