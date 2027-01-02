import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";

/** What a pull request Wait is waiting for. */
export type PullRequestUntil = "checks" | "review" | "merge";

/** One observation of a Wait's condition, in the shape Core records. */
export type WaitProbe =
  | { readonly kind: "pending" }
  | { readonly kind: "settled"; readonly key: string; readonly report: string }
  | { readonly kind: "failed"; readonly error: string };

export interface WaitReading {
  readonly probe: WaitProbe;
  /** One short line for people: how the condition stands right now. */
  readonly summary: string;
  /**
   * It settled badly: a check failed, the pull request conflicts with its base, a review asked for
   * changes, or it closed without merging.
   */
  readonly failed?: boolean;
  /** For checks, when the newest check finished; a settled result older than the settle window needs no Wait. */
  readonly settledAtMs?: number | null;
  /** GitHub is still working out part of this answer and usually has it within seconds. */
  readonly provisional?: boolean;
}

/**
 * One request reads everything a pull request Wait needs: lifecycle, whether it conflicts with its
 * base, the current head's check suites, check runs and statuses, and recent reviews. Repository
 * polling is never involved.
 */
export const pullRequestWaitQuery = `
  query NodexWaitPullRequest($owner: String!, $repo: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        number state isDraft headRefOid baseRefName mergeable
        reviews(last: 20) { nodes { id state submittedAt body author { login } } }
        commits(last: 1) {
          nodes {
            commit {
              oid
              checkSuites(first: 100) {
                pageInfo { hasNextPage }
                nodes {
                  id status conclusion
                  app { name }
                  checkRuns(first: 0) { totalCount }
                  workflowRun { url event runNumber workflow { id name } }
                }
              }
              statusCheckRollup {
                contexts(first: 100, after: $after) {
                  pageInfo { hasNextPage endCursor }
                  nodes {
                    __typename
                    ... on CheckRun { databaseId name status conclusion completedAt detailsUrl checkSuite { id } }
                    ... on StatusContext { context state targetUrl createdAt }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

const checkRun = z.object({
  __typename: z.literal("CheckRun"),
  databaseId: z.number().nullable(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  completedAt: z.string().nullable(),
  detailsUrl: z.string().nullable(),
  checkSuite: z.object({ id: z.string() }).nullable(),
});
const statusContext = z.object({
  __typename: z.literal("StatusContext"),
  context: z.string(),
  state: z.string(),
  targetUrl: z.string().nullable(),
  createdAt: z.string().nullable(),
});
const context = z.union([checkRun, statusContext]);
const checkSuite = z.object({
  id: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  app: z.object({ name: z.string() }).nullable(),
  checkRuns: z.object({ totalCount: z.number() }).nullable(),
  workflowRun: z
    .object({
      url: z.string(),
      event: z.string(),
      runNumber: z.number(),
      workflow: z.object({ id: z.string(), name: z.string() }),
    })
    .nullable(),
});
type CheckSuite = z.infer<typeof checkSuite>;

export const pullRequestWaitResponse = z.object({
  data: z.object({
    repository: z
      .object({
        pullRequest: z
          .object({
            number: z.number(),
            state: z.enum(["OPEN", "CLOSED", "MERGED"]),
            isDraft: z.boolean(),
            headRefOid: z.string(),
            baseRefName: z.string(),
            mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
            reviews: z
              .object({
                nodes: z.array(
                  z
                    .object({
                      id: z.string(),
                      state: z.string(),
                      submittedAt: z.string().nullable(),
                      body: z.string().nullable(),
                      author: z.object({ login: z.string() }).nullable(),
                    })
                    .nullable(),
                ),
              })
              .nullable(),
            commits: z.object({
              nodes: z.array(
                z
                  .object({
                    commit: z.object({
                      oid: z.string(),
                      checkSuites: z
                        .object({
                          pageInfo: z.object({ hasNextPage: z.boolean() }).optional(),
                          nodes: z.array(checkSuite.nullable()),
                        })
                        .nullable(),
                      statusCheckRollup: z
                        .object({
                          contexts: z.object({
                            pageInfo: z.object({
                              hasNextPage: z.boolean(),
                              endCursor: z.string().nullable(),
                            }),
                            nodes: z.array(z.union([context, z.object({}).loose()]).nullable()),
                          }),
                        })
                        .nullable(),
                    }),
                  })
                  .nullable(),
              ),
            }),
          })
          .nullable(),
      })
      .nullable(),
  }),
});
export type PullRequestWaitResponse = z.infer<typeof pullRequestWaitResponse>;

type CheckRun = z.infer<typeof checkRun>;
type StatusContext = z.infer<typeof statusContext>;

export interface Check {
  /** Changes whenever the check reports something new. */
  readonly key: string;
  readonly name: string;
  readonly outcome: "pending" | "passed" | "failed";
  readonly url: string | null;
  readonly finishedAt: string | null;
}

/** Whatever reports on a head under one name: a workflow, another app or a commit status. */
export interface CheckReporter {
  readonly kind: "workflow" | "app" | "status";
  readonly name: string;
  /** Unfinished, so it may still add checks to the ones it has reported. */
  readonly running: boolean;
  readonly checks: readonly Check[];
}

export interface PullRequestSnapshot {
  readonly number: number;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly isDraft: boolean;
  readonly head: string;
  readonly base: string;
  /** Unknown while GitHub works it out, which reading it starts. */
  readonly conflicts: boolean | "unknown";
  readonly reporters: readonly CheckReporter[];
  readonly reviews: readonly {
    readonly id: string;
    readonly state: string;
    readonly submittedAtMs: number;
    readonly author: string;
    readonly body: string;
  }[];
}

const failedConclusions = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);
const pendingStatuses = new Set(["PENDING", "EXPECTED"]);

function runCheck(run: CheckRun): Check {
  const id = run.databaseId ?? run.name;
  return {
    key: `${id}:${run.conclusion ?? ""}`,
    name: run.name,
    outcome:
      run.status !== "COMPLETED"
        ? "pending"
        : failedConclusions.has(run.conclusion ?? "")
          ? "failed"
          : "passed",
    url: run.detailsUrl,
    finishedAt: run.completedAt,
  };
}

function statusCheck(status: StatusContext): Check {
  return {
    key: `${status.context}:${status.state}`,
    name: status.context,
    outcome: pendingStatuses.has(status.state)
      ? "pending"
      : status.state === "FAILURE" || status.state === "ERROR"
        ? "failed"
        : "passed",
    url: status.targetUrl,
    finishedAt: status.createdAt,
  };
}

/**
 * Who reports on a head. A workflow counts from its newest run for each event, whether or not that
 * run has jobs yet: a run it replaced says nothing about the head any more. Any other app counts
 * once it has a check run; GitHub opens a suite for every installed app, and most never use it.
 */
function checkReporters(
  suites: readonly CheckSuite[],
  runs: readonly CheckRun[],
  statuses: readonly StatusContext[],
): CheckReporter[] {
  const known = new Map(suites.map((suite) => [suite.id, suite]));
  const newest = new Map<string, CheckSuite>();
  for (const suite of suites) {
    const run = suite.workflowRun;
    if (!run) continue;
    const key = `${run.workflow.id}:${run.event}`;
    if (run.runNumber > (newest.get(key)?.workflowRun?.runNumber ?? -1)) newest.set(key, suite);
  }
  const workflows = [...newest.values()].map((suite): CheckReporter => {
    const { url, workflow } = suite.workflowRun!;
    const checks = runs.filter((run) => run.checkSuite?.id === suite.id).map(runCheck);
    // A workflow can fail before it has any job, such as one GitHub cannot parse or one that
    // needs approval to run.
    const failedToStart = checks.length === 0 && failedConclusions.has(suite.conclusion ?? "");
    return {
      kind: "workflow",
      name: workflow.name,
      running: suite.status !== "COMPLETED",
      checks: failedToStart
        ? [
            {
              key: `${suite.id}:${suite.conclusion}`,
              name: workflow.name,
              outcome: "failed",
              url,
              finishedAt: null,
            },
          ]
        : checks,
    };
  });
  const apps = new Map<string, { running: boolean; checks: Check[] }>();
  const app = (suite: CheckSuite | undefined) => {
    const name = suite?.app?.name ?? "Another app";
    const reporter = apps.get(name) ?? { running: false, checks: [] };
    apps.set(name, reporter);
    return reporter;
  };
  for (const suite of suites)
    if (!suite.workflowRun && (suite.checkRuns?.totalCount ?? 0) > 0)
      app(suite).running ||= suite.status !== "COMPLETED";
  for (const run of runs) {
    // A run counts even when GitHub did not list its suite; dropping it could hide a failure.
    const suite = known.get(run.checkSuite?.id ?? "");
    if (!suite?.workflowRun) app(suite).checks.push(runCheck(run));
  }
  return [
    ...workflows,
    ...[...apps].map(([name, reporter]): CheckReporter => ({ kind: "app", name, ...reporter })),
    ...statuses.map((status): CheckReporter => ({
      kind: "status",
      name: status.context,
      running: false,
      checks: [statusCheck(status)],
    })),
  ];
}

/** Folds the first page and any further status pages into one snapshot. */
export function pullRequestSnapshot(
  pages: readonly PullRequestWaitResponse[],
): PullRequestSnapshot | null {
  const first = pages[0]?.data.repository?.pullRequest;
  if (!first) return null;
  const commit = first.commits.nodes.at(-1)?.commit;
  // A push between pages or a truncated check list cannot establish that all checks finished.
  if (
    pages.some((page) => {
      const pull = page.data.repository?.pullRequest;
      const head = pull?.commits.nodes.at(-1)?.commit;
      return (
        !pull ||
        pull.headRefOid !== first.headRefOid ||
        head?.oid !== first.headRefOid ||
        head.checkSuites?.pageInfo?.hasNextPage
      );
    }) ||
    pages.at(-1)?.data.repository?.pullRequest?.commits.nodes.at(-1)?.commit.statusCheckRollup
      ?.contexts.pageInfo.hasNextPage
  )
    return null;
  const contexts = pages.flatMap(
    (page) =>
      page.data.repository?.pullRequest?.commits.nodes.at(-1)?.commit.statusCheckRollup?.contexts
        .nodes ?? [],
  );
  const runs = new Map<string, CheckRun>();
  const statuses = new Map<string, StatusContext>();
  for (const node of contexts) {
    const parsed = context.safeParse(node);
    if (!parsed.success) return null;
    const value = parsed.data;
    if (value.__typename === "CheckRun") runs.set(String(value.databaseId ?? value.name), value);
    // The newest status for a context is the one that counts.
    else if (
      !statuses.has(value.context) ||
      (value.createdAt ?? "") > (statuses.get(value.context)?.createdAt ?? "")
    )
      statuses.set(value.context, value);
  }
  return {
    number: first.number,
    state: first.state,
    isDraft: first.isDraft,
    head: commit?.oid ?? first.headRefOid,
    base: first.baseRefName,
    conflicts: first.mergeable === "UNKNOWN" ? "unknown" : first.mergeable === "CONFLICTING",
    reporters: checkReporters(
      (commit?.checkSuites?.nodes ?? []).flatMap((suite) => suite ?? []),
      [...runs.values()],
      [...statuses.values()],
    ),
    reviews: (first.reviews?.nodes ?? []).flatMap((review) =>
      review?.submittedAt && review.state !== "PENDING"
        ? [
            {
              id: review.id,
              state: review.state,
              submittedAtMs: Date.parse(review.submittedAt),
              author: review.author?.login ?? "someone",
              body: review.body ?? "",
            },
          ]
        : [],
    ),
  };
}

const shortHead = (head: string) => head.slice(0, 7);
const oneLine = (text: string, max: number) =>
  Array.from(text.replace(/\s+/g, " ").trim()).slice(0, max).join("");

const listed = (items: readonly string[], shown: number, separator: string) =>
  [
    ...items.slice(0, shown),
    ...(items.length > shown ? [`${items.length - shown} more`] : []),
  ].join(separator);

/**
 * Reads how CI stands on the head. It has settled once everything reporting on the head finished,
 * or when a conflict keeps it from starting. The report says what ran, never only that nothing
 * failed: a head can look finished because its CI never started.
 */
function readChecks(snapshot: PullRequestSnapshot): WaitReading {
  const head = shortHead(snapshot.head);
  const pr = `PR #${snapshot.number} (${head})`;
  const base = oneLine(snapshot.base, 100);
  const conflicts = snapshot.conflicts === true;
  const checks = snapshot.reporters.flatMap((reporter) => reporter.checks);
  const total = checks.length;
  const running = snapshot.reporters.some((reporter) => reporter.running);
  const stands = (summary: string) => (conflicts ? `Conflicts with ${base} · ${summary}` : summary);
  const pending = checks.filter((check) => check.outcome === "pending");
  if (running || pending.length > 0) {
    // The last observation also travels with an overdue wake.
    const names = pending
      .slice(0, 3)
      .map((check) => oneLine(check.name, 100))
      .join(", ");
    const progress = `${total - pending.length} of ${total} checks finished on ${head}`;
    return {
      probe: { kind: "pending" },
      summary: stands(
        names ? `${progress} · pending: ${names}` : `${progress} · workflow still running`,
      ),
    };
  }
  const notStarted = `No checks have started on ${head}`;
  if (total === 0 && !conflicts)
    return { probe: { kind: "pending" }, summary: `${notStarted} yet` };
  const failed = checks
    .filter((check) => check.outcome === "failed")
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const verdict = failed.length ? "failed" : "passed";
  const count = failed.length ? `${failed.length} of ${total}` : `All ${total}`;
  const outcome = total === 1 ? `The only check ${verdict}` : `${count} checks ${verdict}`;
  const detail = failed.length
    ? listed(
        failed.map(
          (check) =>
            `${oneLine(check.name, 120)}${check.url && check.url.length < 1000 ? ` ${check.url}` : ""}`,
        ),
        3,
        "; ",
      )
    : listed(
        snapshot.reporters.flatMap(({ name, checks: own }) =>
          own.length > 0 ? `${oneLine(name, 100)}${own.length > 1 ? ` (${own.length})` : ""}` : [],
        ),
        5,
        ", ",
      );
  const report = [
    ...(conflicts
      ? [
          `${pr} conflicts with ${base}, so GitHub starts no pull_request workflows on it until the conflict is resolved.`,
        ]
      : []),
    ...(total > 0 ? [`${outcome}${conflicts ? "" : ` on ${pr}`}: ${detail}.`] : []),
    ...(snapshot.reporters.some((reporter) => reporter.kind === "workflow")
      ? []
      : ["No GitHub Actions workflow has run on this commit."]),
    ...(snapshot.conflicts === "unknown"
      ? [`GitHub has not worked out yet whether it conflicts with ${base}.`]
      : []),
  ].join(" ");
  const key = bytesToHex(
    sha256(
      new TextEncoder().encode(
        [
          snapshot.head,
          String(snapshot.conflicts),
          ...checks.map((check) => check.key).toSorted(),
        ].join("\n"),
      ),
    ),
  ).slice(0, 32);
  const finishedAt = checks.flatMap(({ finishedAt: at }) => (at ? [Date.parse(at)] : []));
  const provisional = snapshot.conflicts === "unknown";
  return {
    probe: { kind: "settled", key, report },
    summary: stands(total > 0 ? `${outcome} on ${head}` : notStarted),
    failed: failed.length > 0 || conflicts,
    settledAtMs: finishedAt.length && !provisional ? Math.max(...finishedAt) : null,
    ...(provisional ? { provisional } : {}),
  };
}

/** Reads a pull request snapshot against what the Wait waits for. Pure, so it is easy to trust. */
export function readPullRequestWait(
  until: PullRequestUntil,
  snapshot: PullRequestSnapshot,
  waitStartedAtMs: number,
): WaitReading {
  const pr = `PR #${snapshot.number}`;
  if (until === "merge" || snapshot.state !== "OPEN") {
    if (snapshot.state === "MERGED")
      return {
        probe: { kind: "settled", key: "merged", report: `${pr} was merged.` },
        summary: "Merged",
      };
    if (snapshot.state === "CLOSED")
      return {
        probe: { kind: "settled", key: "closed", report: `${pr} was closed without merging.` },
        summary: "Closed",
        failed: true,
      };
    return { probe: { kind: "pending" }, summary: snapshot.isDraft ? "Draft" : "Open" };
  }
  if (until === "review") {
    const review = snapshot.reviews
      .filter((r) => r.submittedAtMs > waitStartedAtMs)
      .toSorted((a, b) => a.submittedAtMs - b.submittedAtMs)[0];
    if (!review) return { probe: { kind: "pending" }, summary: "No new review yet" };
    const verb =
      review.state === "APPROVED"
        ? "approved"
        : review.state === "CHANGES_REQUESTED"
          ? "requested changes on"
          : review.state === "DISMISSED"
            ? "dismissed a review on"
            : "reviewed";
    const body = oneLine(review.body, 500);
    return {
      probe: {
        kind: "settled",
        key: review.id,
        report: `${review.author} ${verb} ${pr}.${body ? ` Review: ${body}` : ""}`,
      },
      summary: `${review.author} ${verb} it`,
      failed: review.state === "CHANGES_REQUESTED",
    };
  }
  return readChecks(snapshot);
}
