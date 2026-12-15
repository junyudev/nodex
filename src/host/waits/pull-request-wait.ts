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
  /** For checks, when the newest check finished; a settled result older than the settle window needs no Wait. */
  readonly settledAtMs?: number | null;
}

/**
 * One request reads everything a pull request Wait needs: lifecycle, the current head's check
 * suites, check runs and statuses, and recent reviews. Repository polling is never involved.
 */
export const pullRequestWaitQuery = `
  query NodexWaitPullRequest($owner: String!, $repo: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        number state isDraft headRefOid
        reviews(last: 20) { nodes { id state submittedAt body author { login } } }
        commits(last: 1) {
          nodes {
            commit {
              oid
              checkSuites(first: 100) {
                pageInfo { hasNextPage }
                nodes { status checkRuns(first: 0) { totalCount } }
              }
              statusCheckRollup {
                contexts(first: 100, after: $after) {
                  pageInfo { hasNextPage endCursor }
                  nodes {
                    __typename
                    ... on CheckRun { databaseId name status conclusion completedAt detailsUrl }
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
});
const statusContext = z.object({
  __typename: z.literal("StatusContext"),
  context: z.string(),
  state: z.string(),
  targetUrl: z.string().nullable(),
  createdAt: z.string().nullable(),
});
const context = z.union([checkRun, statusContext]);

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
                          nodes: z.array(
                            z
                              .object({
                                status: z.string(),
                                checkRuns: z.object({ totalCount: z.number() }).nullable(),
                              })
                              .nullable(),
                          ),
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

export type CheckRunState = z.infer<typeof checkRun>;
export type StatusState = z.infer<typeof statusContext>;

export interface PullRequestSnapshot {
  readonly number: number;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly isDraft: boolean;
  readonly head: string;
  /** Suites that have check runs; suites without runs can stay queued forever and say nothing. */
  readonly openSuites: number;
  readonly checkRuns: readonly CheckRunState[];
  readonly statuses: readonly StatusState[];
  readonly reviews: readonly {
    readonly id: string;
    readonly state: string;
    readonly submittedAtMs: number;
    readonly author: string;
    readonly body: string;
  }[];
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
  const runs = new Map<string, CheckRunState>();
  const statuses = new Map<string, StatusState>();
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
    openSuites:
      commit?.checkSuites?.nodes.filter(
        (suite) => suite && (suite.checkRuns?.totalCount ?? 0) > 0 && suite.status !== "COMPLETED",
      ).length ?? 0,
    checkRuns: [...runs.values()],
    statuses: [...statuses.values()],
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

const failedConclusions = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);
const pendingStatuses = new Set(["PENDING", "EXPECTED"]);
const shortHead = (head: string) => head.slice(0, 7);
const oneLine = (text: string, max: number) =>
  Array.from(text.replace(/\s+/g, " ").trim()).slice(0, max).join("");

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
    };
  }
  const runs = snapshot.checkRuns;
  const statuses = snapshot.statuses;
  const total = runs.length + statuses.length;
  const head = shortHead(snapshot.head);
  if (total === 0 && snapshot.openSuites === 0)
    return { probe: { kind: "pending" }, summary: `No checks have started on ${head} yet` };
  const finishedRuns = runs.filter((run) => run.status === "COMPLETED");
  const finishedStatuses = statuses.filter((status) => !pendingStatuses.has(status.state));
  const finished = finishedRuns.length + finishedStatuses.length;
  if (finished < total || snapshot.openSuites > 0) {
    const pending = [
      ...runs.filter((run) => run.status !== "COMPLETED").map((run) => run.name),
      ...statuses
        .filter((status) => pendingStatuses.has(status.state))
        .map((status) => status.context),
    ];
    // The last observation also travels with an overdue wake.
    const names = pending
      .slice(0, 3)
      .map((name) => oneLine(name, 100))
      .join(", ");
    const progress = `${finished} of ${total} checks finished on ${head}`;
    return {
      probe: { kind: "pending" },
      summary: names ? `${progress} · pending: ${names}` : `${progress} · workflow still running`,
    };
  }
  const failed = [
    ...finishedRuns
      .filter((run) => failedConclusions.has(run.conclusion ?? ""))
      .map((run) => ({ name: run.name, url: run.detailsUrl })),
    ...finishedStatuses
      .filter((status) => status.state === "FAILURE" || status.state === "ERROR")
      .map((status) => ({ name: status.context, url: status.targetUrl })),
  ].toSorted((a, b) => a.name.localeCompare(b.name));
  const passed = total - failed.length;
  const fingerprint = bytesToHex(
    sha256(
      new TextEncoder().encode(
        [
          snapshot.head,
          ...runs.map((run) => `${run.databaseId ?? run.name}:${run.conclusion ?? ""}`).toSorted(),
          ...statuses.map((status) => `${status.context}:${status.state}`).toSorted(),
        ].join("\n"),
      ),
    ),
  ).slice(0, 32);
  const named = failed
    .slice(0, 3)
    .map(
      (check) =>
        `${oneLine(check.name, 120)}${check.url && check.url.length < 1000 ? ` ${check.url}` : ""}`,
    );
  const more = failed.length > 3 ? `, ${failed.length - 3} more failed` : "";
  const report = failed.length
    ? `CI finished on ${pr} (${head}): failed: ${named.join("; ")}${more}; ${passed} passed.`
    : `CI passed on ${pr} (${head}): all ${total} checks passed.`;
  const completions = [
    ...finishedRuns.map((run) => run.completedAt),
    ...finishedStatuses.map((status) => status.createdAt),
  ].flatMap((value) => (value ? [Date.parse(value)] : []));
  return {
    probe: { kind: "settled", key: fingerprint, report },
    summary: failed.length
      ? `${failed.length} of ${total} checks failed on ${head}`
      : `All ${total} checks passed on ${head}`,
    settledAtMs: completions.length ? Math.max(...completions) : null,
  };
}
